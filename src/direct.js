import { entryAddress, lanAddress, privateAddress, wildcardPort } from './network.js'

export class DirectConfigError extends Error {}

// 账号验证由同机反代完成。只信任实际的回环连接，不根据转发头判定来源。
export function proxyAccess() {
  return req => req.socket?.remoteAddress === '127.0.0.1' ? 'proxy' : undefined
}

// 请求、已建立的连接和直连身份共用同一套真实来源判定。
function sourceRule(allowIps, forwarded) {
  const normalize = forwarded ? lanAddress : privateAddress
  const readSource = address => normalize(address?.replace(/^::ffff:/, ''))
  if (allowIps === undefined) return readSource
  if (!Array.isArray(allowIps) || !allowIps.length || allowIps.some(ip => !normalize(ip))) {
    if (!forwarded && Array.isArray(allowIps)) {
      const local = allowIps.find(ip => !privateAddress(ip) && lanAddress(ip))
      if (local) throw new DirectConfigError(`当前来源规则不接受 ${lanAddress(local)} 作为客户端来源 IP（lan.allowIps）。服务器地址只填在「允许访问的入口 IP」。使用 EasyTier no-tun 时，请在全部 IPv4 接口模式选择「允许 EasyTier 本机转发」。`)
    }
    throw new DirectConfigError('客户端来源 IP（lan.allowIps）只接受具体的客户端私网或组网地址。无需限制客户端时，表单留空，配置文件省略此项。')
  }
  const allowed = new Set(allowIps.map(normalize))
  return address => {
    const source = readSource(address)
    if (source && allowed.has(source)) return source
  }
}

export function lanAccess(allowIps, forwarded = false) {
  const source = sourceRule(allowIps, forwarded)
  return req => source(req.socket.remoteAddress)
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

function wildcardRules({ entryIps: targets, allowIps, legacySources }) {
  const allowed = targets === undefined ? undefined : new Set(entryIps(targets))
  const enabled = !legacySources
  const source = sourceRule(allowIps, enabled)
  const loopback = Boolean(source('127.0.0.1'))
  // 旧规则下有效的名单只能包含私网地址，因此开启转发也不会自动放行回环。
  const blockedByList = allowIps !== undefined && !loopback
  const canDisable = allowIps === undefined || allowIps.every(privateAddress)
  // 没有限定来源时，公网请求仍由原版 DSH 登录处理。
  const restricted = !enabled || allowIps !== undefined
  return {
    forwarding: { enabled, loopback, blockedByList, canDisable },
    accepts(ip, address) { return (!allowed || allowed.has(ip)) && (!restricted || Boolean(source(address))) },
    direct(req) { return source(req.socket.remoteAddress) },
  }
}

// 入口和来源可以在线更新，监听地址与站点在本次运行期间保持不变。
export function wildcardRoute(lan, devices, manage) {
  const port = wildcardPort(lan)
  const sockets = new Map()
  let rules = wildcardRules(lan)
  function accepts(ip, address) { return rules?.accepts(ip, address) ?? false }
  function route(req) {
    const target = lanTarget(req, port)
    if (!target || !accepts(target.ip, req.socket.remoteAddress) || (lan.origin && target.origin !== lan.origin)) return
    const previous = sockets.get(req.socket)
    if (previous && previous !== target.ip) return
    if (!previous) {
      sockets.set(req.socket, target.ip)
      req.socket.once('close', () => sockets.delete(req.socket))
    }
    if (target.publicLogin) return { ...target, native: true }
    return { ...target, devices, direct: rules.direct, manage, accepts }
  }
  function prune(response) {
    const retained = response?.socket
    for (const [socket, ip] of sockets) {
      if (accepts(ip, socket.remoteAddress)) continue
      if (socket === retained) response.once('finish', () => socket.end())
      else socket.destroy()
    }
    devices.restrictEntries(accepts, retained)
  }
  return { port, route, accepts,
    get forwarding() { return rules?.forwarding },
    update(config, response) {
      if (!rules) return
      rules = wildcardRules(config)
      prune(response)
    },
    close() { rules = undefined; prune() },
  }
}
