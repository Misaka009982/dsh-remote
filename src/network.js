import { isIPv4, isIPv6 } from 'node:net'
import os from 'node:os'

const privateV4 = /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/
const urlHost = address => isIPv6(address) ? `[${address}]` : address
export const unbracket = hostname => hostname.startsWith('[') ? hostname.slice(1, -1) : hostname

export function loopback(hostname) {
  return hostname === '[::1]' || (isIPv4(hostname) && hostname.startsWith('127.'))
}

export function privateAddress(address) {
  if (typeof address !== 'string') return
  if (isIPv4(address) && privateV4.test(address)) return address
  if (isIPv6(address) && /^f[cd][a-f0-9]{2}:/i.test(address) && !address.includes('%')) {
    return unbracket(new URL(`https://[${address}]`).hostname)
  }
}

// 转发地址只用于 LAN，不能放宽宿主回源的本机地址校验。
export function lanAddress(value) {
  if (typeof value !== 'string') return
  const ip = value.startsWith('::ffff:') ? value.slice(7) : value
  if (isIPv4(ip) && (ip === '127.0.0.1' || /^198\.(18|19)\./.test(ip))) return ip
  return privateAddress(ip)
}

export function entryAddress(ip) {
  if (typeof ip !== 'string' || !isIPv4(ip)) return
  const first = Number(ip.split('.')[0])
  if (first > 0 && first < 224 && (first !== 127 || ip === '127.0.0.1')) return ip
}

export function wildcardLan(lan) {
  return Boolean(lan && (lan.mode === 'all' || lan.host === '0.0.0.0' ||
    (lan.mode === undefined && lan.host === undefined && lan.hosts === undefined && lan.bindings === undefined &&
      (lan.entryIps !== undefined || lan.origin?.startsWith('http:')))))
}

export function wildcardPort(lan) {
  if ((lan.host !== undefined && lan.host !== '0.0.0.0') || lan.hosts !== undefined || lan.bindings !== undefined ||
      (lan.mode !== undefined && lan.mode !== 'all')) throw new Error('全部 IPv4 接口不能与指定网卡同时配置')
  const target = lan.origin === undefined ? undefined : new URL(lan.origin)
  const port = lan.port ?? (target ? Number(target.port || 80) : 3180)
  if (!Number.isInteger(port) || port < 1 || port > 65535 || (target && (target.origin !== lan.origin ||
      target.protocol !== 'http:' || !entryAddress(target.hostname) ||
      loopback(target.hostname) || Number(target.port || 80) !== port))) throw new Error('请核对内网 HTTP 地址和端口')
  return port
}

function interfacesFor(normalize, interfaces, includeLoopback = false) {
  // 容器可能不允许枚举网卡，虚拟入口仍可手填。
  try { interfaces ??= os.networkInterfaces() } catch { return [] }
  const rows = new Map()
  for (const [name, records] of Object.entries(interfaces)) {
    for (const { address, internal } of records ?? []) {
      if (internal && !includeLoopback) continue
      const host = normalize(address)
      if (host && !rows.has(host)) rows.set(host, { name, host })
    }
  }
  return [...rows.values()]
}

// 区分可绑定的内网网卡和通配监听覆盖的 IPv4 入口，避免放宽回源检查。
export const localInterfaces = interfaces => interfacesFor(privateAddress, interfaces)
export const entryInterfaces = interfaces => interfacesFor(entryAddress, interfaces, true)

// 宿主决定回源 IP、协议和实际端口，网卡选择只影响插件自己的监听。
export function upstreamUrl(value, addresses) {
  const url = new URL(value)
  if (!['http:', 'https:'].includes(url.protocol) || url.port === '0' || url.username || url.password ||
      url.pathname !== '/' || url.search || url.hash || (!loopback(url.hostname) &&
      !(addresses ?? localInterfaces()).some(row => row.host === unbracket(url.hostname)))) {
    throw new Error('DSH Web 必须使用本机的具体 IP 和有效端口')
  }
  return url
}

export function lanOptions(lan, addresses = localInterfaces(), tls = false) {
  if (lan.host !== undefined && lan.hosts !== undefined) throw new Error('请只设置 lan.host 或 lan.hosts')
  const hosts = lan.host !== undefined ? [lan.host] : lan.hosts
  const fixed = hosts !== undefined || lan.bindings !== undefined
  if (hosts !== undefined && (!Array.isArray(hosts) || !hosts.length || new Set(hosts).size !== hosts.length ||
      hosts.some(host => !addresses.some(row => row.host === host)))) throw new Error('指定的局域网 IP 未分配给本机，请检查网卡和组网连接')
  // 表单已确认的网卡不能随扫描结果变化。恢复时允许个别网卡暂时离线。
  if (lan.bindings !== undefined) {
    if (hosts !== undefined || !Array.isArray(lan.bindings) || !lan.bindings.length ||
        lan.bindings.some(row => !privateAddress(row?.host) || !row.name || typeof row.name !== 'string') ||
        new Set(lan.bindings.map(row => row.host)).size !== lan.bindings.length) throw new Error('本机 IP 配置无效')
    addresses = lan.bindings
  }
  const target = lan.origin === undefined ? undefined : new URL(lan.origin)
  if (target && (target.protocol !== 'https:' || target.origin !== lan.origin)) {
    throw new Error('lan.origin 需要完整的 HTTPS 源')
  }
  const port = lan.port ?? (target ? Number(target.port || 443) : 3180)
  if (!Number.isInteger(port) || port < 1 || port > 65535 || (target && Number(target.port || 443) !== port)) {
    throw new Error('局域网端口无效或与 lan.origin 不一致')
  }
  const protocol = tls ? 'https' : 'http'
  const choices = addresses.filter(row => !hosts || hosts.includes(row.host)).map(row => ({
    ...row, port, origin: target?.origin ?? new URL(`${protocol}://${urlHost(row.host)}:${port}`).origin,
  }))
  if (target && (isIPv4(target.hostname) || target.hostname.startsWith('['))) {
    const matched = choices.find(row => row.host === unbracket(target.hostname))
    if (!matched || (fixed && choices.length > 1)) throw new Error('lan.origin 的 IP 必须与唯一的绑定地址一致')
    return { fixed: true, choices: [matched] }
  }
  return { fixed, choices }
}

export function selectBindings(plan, requested, interfaces) {
  const { choices, fixed } = plan
  if (!choices.length) throw new Error('没有可用的局域网或组网地址')
  if (requested === undefined && (fixed || choices.length === 1)) return choices
  if (!Array.isArray(requested) || !requested.length) throw new Error('请选择要开放的本机 IP')
  const selected = choices.filter(row => requested.includes(row.host))
  if (selected.length !== requested.length || (fixed && selected.length !== choices.length)) {
    throw new Error('所选地址与当前网卡或固定配置不符，请重新选择')
  }
  if (interfaces !== undefined && (!Array.isArray(interfaces) || requested.length !== interfaces.length ||
      selected.some(row => interfaces[requested.indexOf(row.host)] !== row.name))) {
    throw new Error('网卡已变更，请核对并重新选择')
  }
  return selected
}
