import { dirname, join } from 'node:path'
import { DirectConfigError, lanAccess } from './direct.js'
import { validateNodes } from './entry.js'
import { publicOrigin } from './gateway.js'
import { uplinkAddress } from './uplink.js'

const fields = ['proxyOrigin', 'relayOrigins', 'pagesOrigin', 'allowIps', 'lanOrigin']
const splitList = text => text.split(/[,，\s]+/).filter(Boolean)

// 只接受表单的公开地址和来源 IP。数据目录、证书路径和管理域名由宿主决定。
export function prepareEntries(base, input) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key =>
    !fields.includes(key) || typeof input[key] !== 'string' || input[key].length > 4096)) {
    throw new DirectConfigError('入口配置包含无效字段。')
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
  if (allowIps || lanOrigin) {
    const ips = splitList(allowIps ?? '')
    lanAccess(ips)
    config.lan = { allowIps: ips }
    if (lanOrigin) config.lan.origin = checkOrigin(lanOrigin)
    const dir = dirname(base.deviceFile)
    config.tls ??= { certFile: join(dir, 'certs', 'web-chain.pem'), keyFile: join(dir, 'certs', 'web-key.pem') }
  }
  if (!config.proxy && !config.relay && !config.lan) throw new DirectConfigError('请至少配置一种远程入口。')
  return { settings, config }
}
