import { AsyncLocalStorage } from 'node:async_hooks'
import { isIP } from 'node:net'
import { dirname, isAbsolute, join } from 'node:path'
import { publicOrigin, startLocalGateway } from './gateway.js'
import { loopback, unbracket, upstreamUrl } from './network.js'
import { createRemote, reply } from './remote.js'

// 管理站点由原版 Web 认证。Cookie 不区分端口，管理域名不能兼作访问入口。
function managementSite({ adminOrigin, proxy, lan, relay }) {
  if (!adminOrigin) return
  try {
    const site = new URL(publicOrigin(adminOrigin))
    if (isIP(unbracket(site.hostname))) return
    const entries = [proxy?.origin, lan?.origin, relay?.origin, relay?.pagesOrigin, relay?.workerOrigin,
      ...(relay?.nodes ?? []).map(node => node.origin)]
    if (entries.some(value => value && new URL(value).hostname === site.hostname)) return
    return site
  } catch { return }
}

// 旧版宿主可能只提供配置文件路径。无法确认 profile 时不要在多个实例间共享设备记录。
function profileOptions(ctx, config) {
  let dir, settings
  try { dir = ctx.get?.('profileContext')?.dir } catch { /* 可选服务 */ }
  try { settings = ctx.get?.('settings') } catch { /* 可选服务 */ }
  const absolute = value => typeof value === 'string' && isAbsolute(value)
  if (!absolute(dir) && absolute(settings?.documentPath)) dir = dirname(settings.documentPath)
  if (config.deviceFile === undefined && absolute(dir)) {
    config = { ...config, deviceFile: join(dir, 'dsh-remote', 'devices.json') }
  }
  return { config, writable: settings?.writable !== false }
}

// 按公开能力挂载，缺少接口时仍尽可能提供已认证的管理页。
export function mount(ctx, config = {}) {
  if (typeof ctx.connection?.fetch?.register !== 'function' || typeof ctx.effect !== 'function') return
  const sockets = new AsyncLocalStorage()
  const admin = managementSite(config)
  const getUpstream = () => upstreamUrl(ctx.webServer.getOrigin())
  const profile = profileOptions(ctx, config)
  const remote = createRemote(profile.config, getUpstream, () => ctx.connection.createPeer({
    principal: { kind: 'owner' }, interactions: 'answer',
  }), { openLocal: startLocalGateway, writable: profile.writable })
  let supported = false, mounted = false, disposed = false
  function missing() {
    const names = []
    if (typeof ctx.webServer?.getOrigin !== 'function') names.push('webServer.getOrigin')
    if (!supported) names.push('connection.authentication.register')
    if (typeof ctx.connection.createPeer !== 'function') names.push('connection.createPeer')
    return names
  }

  function restore() {
    if (mounted && supported && !disposed) void remote.restore(missing())
  }

  function attach(sub) {
    if (disposed) return
    const authentication = sub['connection.authentication'] ?? sub.connection?.authentication
    if (typeof authentication?.register !== 'function') return
    sub.effect(() => {
      const remove = authentication.register({
        authenticate(request) { if (!disposed && supported) return remote.authenticate(request.headers) },
      })
      supported = true
      restore()
      return () => {
        supported = false
        remote.stop()
        if (typeof remove === 'function') return remove()
      }
    }, 'dsh-remote: 浏览器授权')
  }
  if (typeof ctx.inject === 'function') ctx.inject(['connection.authentication'], attach)
  else attach(ctx)

  // Fetch 桥接后请求不再带 Socket。非回环宿主必须从原始连接核实请求来自本机。
  if (typeof ctx.on === 'function') {
    ctx.on('connection/request', (request, response, next) => {
      if (request.url !== '/api/dsh-remote') return next()
      return sockets.run(request.socket, next)
    })
  }
  async function manage(request, peer) {
    if (disposed) return reply({}, 503)
    if (typeof ctx.webServer?.getOrigin !== 'function') return reply({ error: '宿主缺少 webServer.getOrigin，远程访问保持关闭。' }, 409)
    let upstream
    try { upstream = getUpstream() } catch {
      remote.stop()
      return reply({ error: '无法获取 DSH 本机 IP 和端口，请检查 Web 监听地址。' }, 409)
    }
    const socket = sockets.getStore()
    const host = request.headers.get('host') ?? new URL(request.url).host
    const origin = request.headers.get('origin')
    const site = request.headers.get('sec-fetch-site')
    const local = host === upstream.host && origin === upstream.origin && (loopback(upstream.hostname) ||
      (socket?.localAddress && socket.localAddress === socket.remoteAddress && socket.localAddress === unbracket(upstream.hostname))) &&
      !request.headers.has('forwarded') && !request.headers.has('x-forwarded-for')
    const cloud = admin && host === admin.host && origin === admin.origin
    // DSH 0.3 的精确路由已经检查 owner，仅传 request。若宿主另外传入 peer，也核对其有效性。
    if ((!local && !cloud) || (site !== null && site !== 'same-origin') || request.headers.has('x-dsh-remote-peer') ||
        (peer && (peer.principal?.kind !== 'owner' || peer.signal?.aborted)) ||
        request.headers.get('content-type')?.split(';')[0] !== 'application/json') {
      return reply({ error: '请从已登录的原版 DSH 本机页面或指定的 HTTPS 管理站点操作。' }, 403)
    }
    let body
    try { body = await request.json() } catch { return reply({ error: '无效请求' }, 400) }
    if (disposed) return reply({}, 503)
    return remote.manage(body, upstream, missing())
  }
  ctx.effect(() => {
    const remove = ctx.connection.fetch.register({ path: '/api/dsh-remote', methods: ['POST'], requestBody: 'buffered', fetch: manage })
    mounted = true
    restore()
    let ticks = 0
    const timer = setInterval(() => {
      remote.sweep()
      if (++ticks % 5 === 0) restore()
    }, 1000)
    timer.unref()
    return async () => {
      disposed = true
      clearInterval(timer)
      remote.stop()
      await Promise.allSettled([typeof remove === 'function' && remove(), remote.starting, remote.localStarting])
    }
  }, 'dsh-remote: 入口恢复、管理与授权生命周期')
}
