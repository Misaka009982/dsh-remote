import { privateAddress } from './network.js'

export class DirectConfigError extends Error {}

// 账号验证由同机反代完成。只信任实际的回环连接，不根据转发头判定来源。
export function proxyAccess() {
  return req => req.socket?.remoteAddress === '127.0.0.1' ? 'proxy' : undefined
}

// 只看直连套接字的来源，不采用浏览器或上游填写的转发头。
export function lanAccess(allowIps) {
  if (allowIps === undefined) return req => privateAddress(req.socket.remoteAddress)
  if (!Array.isArray(allowIps) || !allowIps.length || allowIps.some(ip => !privateAddress(ip))) {
    throw new DirectConfigError('lan.allowIps 需要明确列出允许直连的客户端私网或组网 IP')
  }
  const allowed = new Set(allowIps.map(privateAddress))
  return req => {
    const source = privateAddress(req.socket.remoteAddress)
    if (source && allowed.has(source)) return source
  }
}
