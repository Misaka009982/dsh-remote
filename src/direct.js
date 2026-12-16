import { entryAddress, lanAddress, privateAddress, wildcardPort } from './network.js'

export class DirectConfigError extends Error {}

// 账号验证由同机反代完成。只信任实际的回环连接，不根据转发头判定来源。
export function proxyAccess() {
  return req => req.socket?.remoteAddress === '127.0.0.1' ? 'proxy' : undefined
}

// 只看直连套接字的来源，不采用浏览器或上游填写的转发头。
export function lanAccess(allowIps, forwarded = false) {
  const normalize = forwarded ? lanAddress : privateAddress
  const readSource = req => normalize(req.socket.remoteAddress?.replace(/^::ffff:/, ''))
  if (allowIps === undefined) return readSource
  if (!Array.isArray(allowIps) || !allowIps.length || allowIps.some(ip => !normalize(ip))) {
    throw new DirectConfigError('lan.allowIps 需要明确列出允许直连的客户端私网或组网 IP')
  }
  const allowed = new Set(allowIps.map(normalize))
  return req => {
    const source = readSource(req)
    if (source && allowed.has(source)) return source
  }
}

export function entryIps(value) {
  const ips = typeof value === 'string' && value.length <= 4096 ? value.split(/[,，、\s]+/).filter(Boolean) : value
  if (!Array.isArray(ips) || !ips.length || ips.length > 256 || ips.some(ip => !entryAddress(ip))) {
    throw new DirectConfigError('请填写具体的入口 IPv4 地址，不带协议、端口或网段。')
  }
  return [...new Set(ips)]
}

// 真实网卡按内核目标判断。只有本机到自身的转发才使用保留下来的虚拟站点。
export function lanTarget(req, port) {
  const host = req.headers.host
  if (typeof host !== 'string') return
  const ip = host.split(':', 1)[0]
  if (!entryAddress(ip) || ip === '127.0.0.1' || host !== (port === 80 ? ip : `${ip}:${port}`)) return
  const local = entryAddress(req.socket.localAddress?.replace(/^::ffff:/, ''))
  if (!local || (req.socket.localPort && req.socket.localPort !== port)) return
  if (Object.keys(req.headers).some(key => key === 'forwarded' || key.startsWith('x-forwarded-') || key === 'x-dsh-remote-peer')) return
  if (local !== ip && (lanAddress(req.socket.remoteAddress) !== local ||
      (local !== '127.0.0.1' && !/^198\.(18|19)\./.test(local)))) return
  return { ip, origin: `http://${host}`, publicLogin: !lanAddress(ip) || !lanAddress(req.socket.remoteAddress) }
}

// 同一监听器承载多个站点。连接建立后固定其入口，按 IP 回收被移除的站点。
export function wildcardRoute(lan, devices, manage) {
  const port = wildcardPort(lan)
  const direct = lanAccess(lan.allowIps, !lan.legacySources)
  const sockets = new Map()
  let allowed = lan.entryIps === undefined ? undefined : new Set(entryIps(lan.entryIps))
  let closed = false
  function accepts(ip) { return !closed && (!allowed || allowed.has(ip)) }
  function route(req) {
    const target = lanTarget(req, port)
    if (!target || !accepts(target.ip) || (lan.origin && target.origin !== lan.origin)) return
    if ((lan.allowIps !== undefined || lan.legacySources) && !direct(req)) return
    const previous = sockets.get(req.socket)
    if (previous && previous !== target.ip) return
    if (!previous) {
      sockets.set(req.socket, target.ip)
      req.socket.once('close', () => sockets.delete(req.socket))
    }
    if (target.publicLogin) return { ...target, native: true }
    return { ...target, devices, direct, manage, accepts }
  }
  function update(values, response) {
    allowed = values === undefined ? undefined : new Set(values)
    const retained = response?.socket
    for (const [socket, ip] of sockets) {
      if (accepts(ip)) continue
      if (socket === retained) response.once('finish', () => socket.end())
      else socket.destroy()
    }
    devices.restrictEntries(accepts, retained)
  }
  return { port, route, update, accepts, close() { closed = true; update([]) } }
}
