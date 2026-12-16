import { randomUUID } from 'node:crypto'
import { groupStore, hasProfileData, recordStore, startupStore } from './store.js'
import { groupFields, prepareEntries, prepareGroup } from './settings.js'
import { DirectConfigError, entryIps, lanAccess } from './direct.js'
import { wildcardLan, wildcardPort } from './network.js'

// 只读取旧联合配置。必须先用原来的字段和顺序验证启动摘要，再按功能组拆分。
function legacySnapshot(base) {
  const fixed = Boolean(base.lan || base.proxy || base.relay)
  const old = fixed ? undefined : recordStore(`${base.deviceFile}.settings.json`).load()
  if (old !== undefined && (old?.version !== 1 || typeof old.revision !== 'string' || !old.revision)) {
    throw new Error('旧版入口配置格式错误')
  }
  const { config, settings } = old ? prepareEntries(base, old.settings) : { config: base, settings: {} }
  const startup = startupStore(config, old?.revision)
  let enabled = false, notice = ''
  try { enabled = Boolean(startup.load()) } catch {
    notice = '启动记录不可用或入口配置已变化，请检查配置后重新开启。'
  }
  return { enabled, settings, selection: startup.selection ?? [], notice,
    fresh: !fixed && !base.tls && !base.adminOrigin && !hasProfileData(base.deviceFile) }
}

function validateGroup(group, config) {
  const { lan, relay } = config
  if (group === 'lan' && lan) {
    if (wildcardLan(lan)) {
      wildcardPort(lan)
      if (lan.entryIps !== undefined) entryIps(lan.entryIps)
      lanAccess(lan.allowIps, !lan.legacySources)
    } else if (lan.entryIps !== undefined) {
      throw new DirectConfigError('入口 IP 名单需要使用全部 IPv4 接口。')
    }
  }
  if (relay && relay.nodes !== undefined && !Array.isArray(relay.nodes)) throw new DirectConfigError('中继节点列表无效。')
}

export function checkSites(lanConfig, relayConfig) {
  const { lan, proxy } = lanConfig
  const { relay } = relayConfig
  const sites = [lan?.origin, proxy?.origin].filter(Boolean)
  const nodes = [relay?.origin, relay?.pagesOrigin, relay?.workerOrigin, ...(relay?.nodes ?? []).map(node => node?.origin)]
  if (sites.some(value => nodes.includes(value))) throw new DirectConfigError('中继与直连入口不能共用同一站点。')
}

export function loadGroups(base, writable) {
  let snapshot
  function load(group) {
    const state = { group, config: {}, settings: {}, revision: randomUUID(), enabled: false, proxyEnabled: false,
      selection: [], notice: '', editable: false, stopFailed: false }
    try {
      if (!base.deviceFile) throw new Error('缺少 profile 目录')
      const store = groupStore(base.deviceFile, group)
      const record = store.load()
      if (!record) snapshot ??= legacySnapshot(base)
      const initial = !record && group === 'lan' && snapshot.fresh && writable
      const fields = record ? record.settings : initial ? { mode: 'all' } : groupFields(group, snapshot.settings)
      const prepared = prepareGroup(base, group, fields)
      validateGroup(group, prepared.config)
      const { config, fixed } = prepared
      const enabled = record ? record.enabled : initial || snapshot.enabled
      const valid = !record || store.matches(config, record)
      const selected = valid ? record?.selection ?? snapshot?.selection ?? [] : []
      const wantsLan = group === 'lan' && Boolean(config.lan)
      Object.assign(state, prepared, {
        store, editable: !fixed && writable, selection: wantsLan && !wildcardLan(config.lan) ? selected : [],
        enabled: valid && enabled && (wantsLan || Boolean(config.relay)),
        proxyEnabled: valid && Boolean(config.proxy) && (record?.proxyEnabled ?? enabled),
        notice: !valid ? '本组配置已变化，请核对后重新开启。' : record ? '' : snapshot.notice,
      })
      if (record) state.revision = record.revision
      else if (writable) state.revision = store.save(config, state).revision
    } catch {
      state.enabled = state.proxyEnabled = state.editable = false
      state.storageError = !base.deviceFile ? '无法确定 profile 目录，请配置 deviceFile 绝对路径。' :
        '无法读取或保存本组配置。请检查配置格式和目录权限后重新加载。'
    }
    return state
  }
  const lan = load('lan'), relay = load('relay')
  try { checkSites(lan.config, relay.config) } catch (error) {
    relay.enabled = false
    relay.notice = error.message
  }
  return { lan, relay }
}

// 先保存再提交内存状态，避免写入失败后仅本次运行放宽限制。
export function saveGroup(state, changes) {
  const next = { ...state, ...changes }
  validateGroup(state.group, next.config)
  const record = state.store.save(next.config, next)
  Object.assign(state, changes, { revision: record.revision, stopFailed: false, notice: '' })
}
