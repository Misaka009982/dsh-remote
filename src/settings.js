import { dirname, join } from 'node:path'
import { DirectConfigError, entryIps, lanAccess } from './direct.js'
import { validateNodes } from './entry.js'
import { publicOrigin } from './gateway.js'
import { privateAddress, wildcardPort } from './network.js'
import { uplinkAddress } from './uplink.js'

const fields = ['proxyOrigin', 'relayOrigins', 'pagesOrigin', 'allowIps', 'lanOrigin', 'manualIps']
const splitList = text => text.split(/[,，\s]+/).filter(Boolean)

function prepareBindings(input, settings) {
  const rows = input.lanBindings ?? []
  if (!Array.isArray(rows) || rows.length > 256 || rows.some(row => !privateAddress(row?.host) ||
      typeof row.name !== 'string' || !row.name || row.name.length > 256)) throw new DirectConfigError('请选择有效的本机内网 IP。')
  const scanned = rows.map(({ host, name }) => ({ host: privateAddress(host), name }))
  const manual = splitList(settings.manualIps ?? '').map(privateAddress)
  if (manual.some(host => !host) || (settings.manualIps && !manual.length)) {
    throw new DirectConfigError('请填写本机的内网 IP，不带协议、端口或网段。')
  }
  const bindings = [...scanned, ...manual.map(host => ({ host, name: '手动填写', manual: true }))]
  if (new Set(bindings.map(row => row.host)).size !== bindings.length) throw new DirectConfigError('本机 IP 重复，请检查勾选和手填地址。')
  if (bindings.length) settings.lanBindings = scanned
  if (manual.length) settings.manualIps = manual.join(', ')
  return bindings
}

// 数据目录、证书路径和管理域名由宿主决定。
export function prepareEntries(base, input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new DirectConfigError('入口配置格式无效。')
  for (const [key, value] of Object.entries(input)) {
    if (key === 'lanBindings' && Array.isArray(value)) continue
    if (key === 'lanHttps' && typeof value === 'boolean') continue
    if (!fields.includes(key) || typeof value !== 'string' || value.length > 4096) {
      throw new DirectConfigError('入口配置包含无效字段。')
    }
  }
  const settings = {}
  for (const key of fields) {
    const value = input[key]?.trim()
    if (value) settings[key] = value
  }
  const { proxyOrigin, relayOrigins, pagesOrigin, allowIps, lanOrigin } = settings
  const config = { ...base }
  const used = new Set()
  function checkOrigin(value) {
    let origin
    try { origin = publicOrigin(value) } catch {
      throw new DirectConfigError('请填写完整的 HTTPS 源，例如 https://web.example.org，不带路径、查询参数或尾斜杠。')
    }
    if (base.adminOrigin && new URL(origin).hostname === new URL(base.adminOrigin).hostname) {
      throw new DirectConfigError('访问入口和管理站点必须使用不同域名。')
    }
    if (used.has(origin)) throw new DirectConfigError('各个入口和 Relay 节点的地址不能重复。')
    used.add(origin)
    return origin
  }
  if (proxyOrigin) config.proxy = { origin: checkOrigin(proxyOrigin) }
  if (relayOrigins || pagesOrigin) {
    const text = relayOrigins ?? ''
    let values
    try {
      values = validateNodes(text.startsWith('[') ? JSON.parse(text) : splitList(text))
    } catch {
      throw new DirectConfigError('请填写 1～12 个 Relay 的 HTTPS 源，可用逗号、换行或 JSON 数组。')
    }
    settings.relayOrigins = values.join('\n')
    if (values.length > 1 && !pagesOrigin) throw new DirectConfigError('多个 Relay 节点需要填写 Pages 入口。')
    const nodes = values.map(value => {
      const node = { origin: checkOrigin(value) }
      try { uplinkAddress(node) } catch { throw new DirectConfigError('请检查 Relay 主机名和端口。') }
      return node
    })
    config.relay = pagesOrigin ? { pagesOrigin: checkOrigin(pagesOrigin), nodes } : nodes[0]
  }
  const bindings = prepareBindings(input, settings)
  // 旧版表单只保存来源名单，默认使用证书。读取时保留原配置和启动摘要。
  const legacy = input.lanBindings === undefined && !bindings.length && allowIps
  if (bindings.length || legacy) {
    config.lan = {}
    if (bindings.length) config.lan.bindings = bindings
    if (allowIps) {
      const ips = splitList(allowIps)
      lanAccess(ips)
      config.lan.allowIps = ips
    }
    if (lanOrigin) config.lan.origin = checkOrigin(lanOrigin)
    if (!base.tls && (legacy || input.lanHttps || lanOrigin)) {
      const dir = dirname(base.deviceFile)
      config.tls = { certFile: join(dir, 'certs', 'web-chain.pem'), keyFile: join(dir, 'certs', 'web-key.pem') }
      settings.lanHttps = true
    }
  } else if (allowIps || lanOrigin || input.lanHttps) {
    throw new DirectConfigError('请勾选或补填本机内网 IP，或清空内网高级设置。')
  }
  if (!config.proxy && !config.relay && !config.lan) {
    if (!input.lanBindings) throw new DirectConfigError('请至少配置一种远程入口。')
    // 用户明确取消了全部地址，重新打开设置页时仍应保持空选。
    settings.lanBindings = []
  }
  return { settings, config }
}

const relayFields = ['relayOrigins', 'pagesOrigin']
const lanFields = ['mode', 'entryIps', 'legacySources', 'lanBindings', 'manualIps', 'allowIps', 'lanOrigin', 'lanHttps', 'proxyOrigin']

export function groupFields(group, settings) {
  const keys = group === 'lan' ? lanFields : relayFields
  return Object.fromEntries(Object.entries(settings).filter(([key]) => keys.includes(key)))
}

// 每组只加载自己的宿主配置。旧版联合表单仍用 prepareEntries 原样还原摘要。
export function prepareGroup(base, group, input) {
  const { deviceFile, adminOrigin, tls } = base
  const config = { deviceFile, adminOrigin, tls }
  const fixed = group === 'lan' ? Boolean(base.lan || base.proxy) : Boolean(base.relay)
  if (fixed) {
    if (group === 'lan') Object.assign(config, { lan: base.lan, proxy: base.proxy })
    else config.relay = base.relay
    return { config, settings: {}, fixed }
  }
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(groupFields(group, input)).length !== Object.keys(input).length) {
    throw new DirectConfigError('请只提交当前功能组的配置。')
  }
  if (!Object.keys(input).length) return { config, settings: {}, fixed }
  if (group === 'relay') return { ...prepareEntries(config, input), fixed }
  const { mode, entryIps: targets, ...fields } = input
  if (mode !== 'all') {
    if (targets !== undefined || (mode !== undefined && mode !== 'selected')) throw new DirectConfigError('请核对监听方式。')
    const prepared = prepareEntries(config, fields)
    if (mode === 'selected') prepared.settings.mode = mode
    return { ...prepared, fixed }
  }
  if (fields.lanHttps || fields.manualIps || fields.lanBindings?.length) throw new DirectConfigError('通配监听与指定网卡或 HTTPS 不能同时启用。')
  const { allowIps, lanOrigin, proxyOrigin, legacySources } = fields
  const settings = { mode }
  const lan = { mode }
  if (legacySources !== undefined && typeof legacySources !== 'boolean') throw new DirectConfigError('来源范围格式错误。')
  if (legacySources) settings.legacySources = lan.legacySources = true
  for (const text of [allowIps, lanOrigin, proxyOrigin]) {
    if (text !== undefined && (typeof text !== 'string' || text.length > 4096)) throw new DirectConfigError('入口配置格式无效。')
  }
  if (allowIps?.trim()) {
    lan.allowIps = splitList(allowIps.trim())
    lanAccess(lan.allowIps, !legacySources)
    settings.allowIps = lan.allowIps.join(', ')
  }
  if (targets !== undefined) settings.entryIps = lan.entryIps = entryIps(targets)
  if (lanOrigin?.trim()) settings.lanOrigin = lan.origin = lanOrigin.trim()
  try { wildcardPort(lan) } catch { throw new DirectConfigError('通配监听请使用内网或公网 IPv4 的 HTTP 地址。') }
  if (proxyOrigin?.trim()) {
    const prepared = prepareEntries(config, { proxyOrigin })
    config.proxy = prepared.config.proxy
    settings.proxyOrigin = config.proxy.origin
  }
  config.lan = lan
  return { config, settings, fixed }
}
