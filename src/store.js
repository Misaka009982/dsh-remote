import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { privateAddress } from './network.js'

// 每个 DSH 实例使用独立文件。先完成写入再替换旧文件，读取出错时保留原件。
export function recordStore(file) {
  if (!isAbsolute(file)) throw new Error('设备文件需要绝对路径')
  let previous
  function read() {
    try { return readFileSync(file, 'utf8') } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
  }
  return {
    load() {
      previous = read()
      return previous === undefined ? undefined : JSON.parse(previous)
    },
    save(record) {
      const data = JSON.stringify(record)
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
      if (read() !== previous) throw new Error('记录已被其他实例修改，请重新加载插件')
      const temp = `${file}.${randomUUID()}.tmp`
      try {
        writeFileSync(temp, data, { mode: 0o600, flag: 'wx', flush: true })
        renameSync(temp, file)
        previous = data
      } finally { rmSync(temp, { force: true }) }
    },
  }
}

export function groupStore(deviceFile, group) {
  const store = recordStore(`${deviceFile}.${group}.settings.json`)
  function signature(config, record) {
    const { lan, proxy, relay, tls, adminOrigin } = config
    return createHash('sha256').update(JSON.stringify([group, lan, proxy, relay, lan || relay?.client ? tls : null,
      adminOrigin, record.settings, record.enabled, record.proxyEnabled, record.selection])).digest('hex')
  }
  return {
    load() {
      const record = store.load()
      if (record === undefined) return
      if (record?.version !== 2 || typeof record.revision !== 'string' || !record.revision || !record.settings ||
          typeof record.enabled !== 'boolean' || typeof record.proxyEnabled !== 'boolean' || !Array.isArray(record.selection) ||
          record.selection.some(row => !privateAddress(row?.host) || typeof row.name !== 'string' || !row.name)) {
        throw new Error('功能组记录格式无效')
      }
      return record
    },
    matches(config, record) { return record.signature === signature(config, record) },
    save(config, { settings, enabled, proxyEnabled, selection }) {
      const record = { version: 2, revision: randomUUID(), settings, enabled, proxyEnabled, selection }
      record.signature = signature(config, record)
      store.save(record)
      return record
    },
  }
}

// 缺少某一组的记录不能视为初次安装，尤其不能恢复到更宽的监听范围。
export function hasProfileData(deviceFile) {
  return ['', '.host.pem', '.settings.json', '.state.json', '.lan.settings.json', '.relay.settings.json']
    .some(suffix => statSync(deviceFile + suffix, { throwIfNoEntry: false }) !== undefined)
}

export function deviceStore(file) {
  const store = recordStore(file)
  return {
    load() {
      const data = store.load()
      if (data === undefined) return []
      if (data?.version !== 1 || !Array.isArray(data.devices)) throw new Error('设备记录格式错误')
      return data.devices
    },
    save(devices) { store.save({ version: 1, devices }) },
  }
}

// 只记录明确开启过的入口。回源在下次启动时重新查询，配置变化后需要重新确认。
export function startupStore(config, revision) {
  const store = recordStore(`${config.deviceFile}.state.json`)
  // 保留 YAML 的旧摘要。表单每次保存都需要重新确认开启，即使改回相同地址。
  const signature = createHash('sha256').update(JSON.stringify([
    config.lan, config.proxy, config.relay, config.tls, config.adminOrigin, ...(revision ? [revision] : []),
  ])).digest('hex')
  // 关闭时保留上次确认的网卡供页面回显，只有启用记录可以触发恢复。
  let selection
  return {
    get selection() { return selection },
    load() {
      const data = store.load()
      if (data === undefined) return
      selection = []
      if (data?.enabled === false && data.signature !== signature) return
      if (data?.version !== 1 || typeof data.enabled !== 'boolean' || data.signature !== signature ||
          !Array.isArray(data.bindings) || Boolean(data.bindings.length) !== Boolean(config.lan) ||
          data.bindings.some(row => !privateAddress(row?.host) || typeof row.name !== 'string' || !row.name)) {
        throw new Error('入口记录无效或配置已变更')
      }
      selection = data.bindings.map(({ host, name }) => ({ host, name }))
      if (data.enabled) return selection
    },
    save(bindings) {
      const next = bindings?.map(({ host, name }) => ({ host, name })) ?? selection
      store.save(bindings || next?.length ? { version: 1, enabled: Boolean(bindings), signature, bindings: next }
        : { version: 1, enabled: false })
      selection = next
    },
  }
}
