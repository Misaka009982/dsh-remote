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

// 只使用系统实际分配的私有地址、组网共享地址和 IPv6 ULA，不根据网卡名称猜用途。
export function localInterfaces(interfaces) {
  // 部分容器不允许枚举网卡；此时仍可由系统验证手填 IP 能否绑定。
  try { interfaces ??= os.networkInterfaces() } catch { return [] }
  const rows = new Map()
  for (const [name, records] of Object.entries(interfaces)) {
    for (const { address, internal } of records ?? []) {
      if (internal) continue
      const host = privateAddress(address)
      if (host && !rows.has(host)) rows.set(host, { name, host })
    }
  }
  return [...rows.values()]
}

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
