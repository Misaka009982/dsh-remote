import http from 'node:http'
import https from 'node:https'
import { entryPage, validateNodes } from './entry.js'
import { hostIdentity } from './host-identity.js'
import { uplinkPool } from './uplink.js'
import { lanOptions, localInterfaces, loopback, selectBindings, unbracket, upstreamUrl } from './network.js'
import { cookieName, directCookie, readCookie } from './devices.js'
import { DirectConfigError, lanAccess, proxyAccess } from './direct.js'
import { bindStreams, tlsFiles, hostPool } from './link.js'

const relayPath = '/.well-known/dsh-remote'
const mux = '/api/remote.mux'
const localAdmin = new URL('http://127.0.0.1:3180')
export const LOCAL_ADMIN_ORIGIN = localAdmin.origin
const safeMethods = new Set(['GET', 'HEAD', 'POST'])

export function allowedRequest(req, origin, native = false) {
  const { url, headers, method } = req
  if (!safeMethods.has(method) || headers.host !== new URL(origin).host) return false
  if (headers.origin !== undefined && headers.origin !== origin) return false
  if ((method === 'POST' || headers.upgrade) && headers.origin !== origin) return false
  if (headers['sec-fetch-site'] === 'cross-site') return false
  if (!url.startsWith('/') || url.startsWith('//') || /[\\#\s]/.test(url)) return false
  try {
    const target = new URL(url, origin)
    const path = decodeURIComponent(target.pathname)
    return target.origin === origin && (native ||
      (path !== '/connect' && !path.startsWith('/api/dsh-remote') && !target.searchParams.has('token')))
  } catch { return false }
}

function page(res, status, body, refresh = false, next = `${relayPath}/wait`) {
  res.writeHead(status, {
    'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'same-origin',
    'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
  })
  res.end(`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  ${refresh ? `<meta http-equiv="refresh" content="${next === '/' ? 0 : 3};url=${next}">` : ''}
  <title>DSH Remote</title><style>body{font:17px/1.65 system-ui;max-width:26rem;margin:12vh auto;padding:20px;color-scheme:light dark}button{font:inherit;padding:.5em 1em;border-radius:10px}strong{font-size:2em;letter-spacing:.15em}</style>
  <main><h1>DSH Remote</h1>${body}</main></html>`)
}

// 仅这两个端点接受入口页发出的跨源请求。挑战不依赖第三方 Cookie。
async function admission(req, res, devices, entry, origin) {
  if (req.method !== 'POST' || req.headers.host !== new URL(origin).host || req.headers.origin !== entry || req.headers.upgrade) {
    return res.writeHead(403).end()
  }
  if (req.url === `${relayPath}/challenge`) {
    const nonce = devices.challenge(entry, origin)
    res.writeHead(nonce ? 200 : 429, { 'access-control-allow-origin': entry, vary: 'Origin',
      'cache-control': 'no-store', 'content-type': 'application/json' })
    return res.end(JSON.stringify({ nonce }))
  }
  if (req.headers['content-type']?.split(';')[0] !== 'application/x-www-form-urlencoded') return res.writeHead(415).end()
  const chunks = []
  let length = 0
  for await (const chunk of req) {
    length += chunk.length
    if (length > 2048) return res.writeHead(413).end()
    chunks.push(chunk)
  }
  const fields = new URLSearchParams(Buffer.concat(chunks).toString('utf8'))
  const result = devices.enter(entry, origin, Object.fromEntries(fields))
  if (!result) return page(res, 403, `<p>尚未授权或邀请已过期。请在 DSH 主机生成新的二维码或配对链接。</p><a href="${entry}/">已授权设备重新连接</a>`)
  res.setHeader('set-cookie', `${cookieName}=${result.cookie}; Path=/; Secure; HttpOnly; SameSite=Strict`)
  // 在目标域完成顶层导航，再从同源页访问 Web，允许浏览器携带严格同站 Cookie。
  if (result.approved) return page(res, 200, '<p>正在进入 DSH Web…</p><a href="/">继续</a>', true, '/')
  return page(res, 200, `<p>请在原版 DSH 的「远程访问」中核对数字并批准</p><strong>${result.code}</strong>`, true)
}

function pair(req, res, devices, origin, entry, cookie) {
  if (req.method === 'GET' && req.url === `${relayPath}/wait`) {
    const code = devices.pending(cookie, origin)
    if (code) return page(res, 200, `<p>请在原版 DSH 的「远程访问」中核对数字并批准</p><strong>${code}</strong><p>正在等待批准…</p>`, true)
    return page(res, 403, '<p>申请已过期或被拒绝。</p><a href="/">返回配对</a>')
  }
  if (req.method === 'GET' && req.url === '/') {
    if (entry !== origin) return res.writeHead(303, { location: `${entry}/`, 'cache-control': 'no-store' }).end()
    const { body, headers } = entryPage([origin], origin)
    return res.writeHead(200, headers).end(body)
  }
  res.writeHead(403).end()
}

// 本机隧道先校验浏览器来源，再转给原版 DSH 登录；远程入口不传递原版登录凭据。
function forward(req, grant, upstream) {
  const site = grant?.site ?? upstream
  const headers = { host: site.host }
  if (grant) headers['x-dsh-remote-peer'] = grant.bridge
  for (const key of ['origin', 'sec-fetch-site', 'sec-fetch-mode', 'content-type', 'content-length', 'accept', 'accept-encoding',
    'accept-language', 'range', 'if-range', 'if-none-match', 'if-modified-since', 'user-agent', 'cache-control']) {
    if (req.headers[key] !== undefined) headers[key] = key === 'origin' ? site.origin : req.headers[key]
  }
  if (!grant) {
    for (const key of ['cookie', 'authorization']) if (req.headers[key] !== undefined) headers[key] = req.headers[key]
  }
  if (req.headers.upgrade) {
    headers.connection = 'Upgrade'
    headers.upgrade = 'websocket'
    for (const key of ['sec-websocket-key', 'sec-websocket-version', 'sec-websocket-protocol', 'sec-websocket-extensions']) {
      if (req.headers[key]) headers[key] = req.headers[key]
    }
  }
  const transport = upstream.protocol === 'https:' ? https : http
  const localAddress = unbracket(upstream.hostname)
  return transport.request(upstream, { method: req.method, path: req.url, headers, localAddress, agent: false })
}

function track(grant, socket) {
  if (grant.sockets.has(socket)) return
  grant.sockets.add(socket)
  socket.once('close', () => grant.sockets.delete(socket))
}

// HTTP 内网入口只用临时标识区分浏览器。反代即使以 HTTP 回源，浏览器一侧仍使用安全 Cookie。
const directCookieName = origin => origin.startsWith('http:') ? 'dshRemoteLan' : directCookie
function directSessionCookie(grant) {
  const name = directCookieName(grant.origin)
  return `${name}=${grant.cookie}; Path=/;${name === directCookie ? ' Secure;' : ''} HttpOnly; SameSite=Strict`
}

function nativeAccess(req) {
  return req.socket?.remoteAddress === '127.0.0.1' && !Object.keys(req.headers).some(name =>
    name === 'forwarded' || name.startsWith('x-forwarded-') || name === 'x-dsh-remote-peer')
}

export function serverFor(origin, credentials, devices, upstream, { entry, direct, native = false }) {
  if (native ? (origin !== localAdmin.origin || credentials !== null || entry || direct)
    : direct ? (typeof direct !== 'function' || entry !== undefined) : !entry) throw new Error('需要指定唯一的入口验证方式')
  const sockets = new Set()
  const baseRoute = { origin, devices, direct, native }
  let proxyRoute
  const routeFor = req => native && req.headers.host !== localAdmin.host ? proxyRoute : baseRoute
  function addProxyOrigin(value, store) {
    if (proxyRoute) throw new Error('同机反代入口已启用')
    const route = { origin: publicOrigin(value), devices: store, direct: proxyAccess() }
    proxyRoute = route
    return () => { if (proxyRoute === route) proxyRoute = undefined }
  }
  // HTTP 和 WebSocket 每次都检查来源，直连不使用 Relay 的长期设备记录。
  function authorize(req, res, { origin, devices, direct }) {
    if (!direct) {
      const cookie = readCookie(req.headers.cookie)
      const grant = devices.authorized(cookie, origin)
      if (!grant && res) pair(req, res, devices, origin, entry, cookie)
      return grant
    }
    const source = direct(req)
    if (!source) {
      res?.writeHead(403).end()
      return
    }
    const cookie = readCookie(req.headers.cookie, directCookieName(origin))
    // 纯 IP 的 HTTP 入口按 DSH 实际站点回源，浏览器侧仍逐次核对原始 Host、Origin 和来源 IP。
    const site = origin.startsWith('http:') ? upstream : undefined
    let grant
    try { grant = devices.direct(origin, source, cookie, site) } catch { /* 宿主可能正处于卸载阶段 */ }
    if (!grant) {
      res?.writeHead(503).end()
      return
    }
    if (res && grant.cookie !== cookie) res.setHeader('set-cookie', directSessionCookie(grant))
    return grant
  }
  const server = credentials === null
    ? http.createServer({ headersTimeout: 15_000 })
    : https.createServer({ ...credentials, handshakeTimeout: 10_000, headersTimeout: 15_000 })
  server.on('request', (req, res) => {
    const route = routeFor(req)
    if (!route || (route.native && !nativeAccess(req))) return res.writeHead(403).end()
    if (req.url.startsWith(relayPath)) {
      if (route.native || route.direct) return res.writeHead(403).end()
      if (req.url === `${relayPath}/challenge` || req.url === `${relayPath}/enter`) {
        return void admission(req, res, devices, entry, origin).catch(() => {
          if (!res.headersSent) res.writeHead(503).end()
          else res.destroy()
        })
      }
    }
    // 独立 Relay 通过外部邀请打开时，仅提供配对页。
    if (entry === origin && req.method === 'GET' && req.url === '/' && req.headers.host === new URL(origin).host &&
        req.headers['sec-fetch-site'] === 'cross-site' && req.headers['sec-fetch-mode'] === 'navigate' && !req.headers.upgrade) {
      return pair(req, res, devices, origin, entry)
    }
    if (!allowedRequest(req, route.origin, route.native) || req.headers.upgrade) return res.writeHead(403).end()
    if (req.url === `${relayPath}/health` && req.method === 'GET') return res.writeHead(204, { 'cache-control': 'no-store' }).end()
    const grant = route.native ? undefined : authorize(req, res, route)
    if (!route.native && !grant) return
    if (req.url.startsWith(relayPath)) return res.writeHead(303, { location: '/', 'cache-control': 'no-store' }).end()
    if (grant) track(grant, req.socket)
    const out = forward(req, grant, upstream)
    res.once('close', () => out.destroy())
    out.once('error', () => res.headersSent ? res.destroy() : res.writeHead(502).end())
    out.once('response', incoming => {
      const headers = { ...incoming.headers }
      for (const name of ['connection', 'keep-alive', 'transfer-encoding', 'upgrade', 'alt-svc']) delete headers[name]
      if (!route.native) delete headers['set-cookie']
      if (headers.location && (route.native || grant.site === upstream)) {
        try {
          const next = new URL(headers.location, upstream)
          // 同站跳转留在当前入口，外部登录站点保持原地址。
          if (next.origin === upstream.origin) headers.location = `${route.origin}${next.pathname}${next.search}${next.hash}`
        } catch { /* 原样交给浏览器处理 */ }
      }
      headers['cache-control'] = 'private, no-store'
      res.writeHead(incoming.statusCode, headers)
      incoming.once('error', () => res.destroy())
      res.once('close', () => incoming.destroy())
      incoming.pipe(res)
    })
    req.pipe(out)
  })
  server.maxConnections = 128
  server.on('connection', socket => {
    sockets.add(socket)
    socket.once('close', () => sockets.delete(socket))
  })
  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => socket.destroy())
    const route = routeFor(req)
    if (!route || (route.native && !nativeAccess(req)) || req.method !== 'GET' || req.headers.upgrade?.toLowerCase() !== 'websocket' ||
        !allowedRequest(req, route.origin, route.native) || req.url.split('?')[0] !== mux) return socket.destroy()
    const grant = route.native ? undefined : authorize(req, undefined, route)
    if (!route.native && !grant) return socket.destroy()
    if (grant) track(grant, socket)
    const out = forward(req, grant, upstream)
    out.setTimeout(15_000, () => out.destroy())
    out.once('error', () => socket.destroy())
    socket.once('close', () => out.destroy())
    out.once('response', incoming => { incoming.destroy(); socket.destroy() })
    out.once('upgrade', (res, remote, rest) => {
      if (socket.destroyed || res.statusCode !== 101) { remote.destroy(); socket.destroy(); return }
      const lines = ['HTTP/1.1 101 Switching Protocols', 'Connection: Upgrade', 'Upgrade: websocket']
      for (const name of ['sec-websocket-accept', 'sec-websocket-protocol', 'sec-websocket-extensions']) {
        if (res.headers[name]) lines.push(`${name}: ${res.headers[name]}`)
      }
      if (route.native) {
        for (const cookie of res.headers['set-cookie'] ?? []) lines.push(`Set-Cookie: ${cookie}`)
      } else if (route.direct && grant.cookie !== readCookie(req.headers.cookie, directCookieName(route.origin))) {
        lines.push(`Set-Cookie: ${directSessionCookie(grant)}`)
      }
      socket.write(lines.join('\r\n') + '\r\n\r\n')
      if (rest.length) socket.write(rest)
      if (head.length) remote.write(head)
      bindStreams(socket, remote)
    })
    out.end()
  })
  return { server, ...(native ? { addProxyOrigin } : {}), close() {
    proxyRoute = undefined
    for (const s of sockets) s.destroy()
    server.close()
  } }
}

function listen(server, host, port) {
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, host, () => { server.off('error', reject); resolve(server.address().port) })
  })
}

export function publicOrigin(value) {
  validateNodes([value])
  const { hostname } = new URL(value)
  if (hostname === 'localhost' || loopback(hostname)) throw new Error('无效的 HTTPS 地址')
  return value
}

export async function startLocalGateway(upstream) {
  const target = upstreamUrl(upstream)
  if (target.host === localAdmin.host) throw Object.assign(new Error('本机管理入口与 DSH Web 端口重复'), { code: 'EADDRINUSE' })
  const gateway = serverFor(localAdmin.origin, null, undefined, target, { native: true })
  try { await listen(gateway.server, localAdmin.hostname, Number(localAdmin.port)) } catch (error) { gateway.close(); throw error }
  return { ...gateway, upstream: target.origin }
}

export function requiresWebTls({ lan, relay, tls }) {
  return Boolean((lan && (tls !== undefined || lan.origin !== undefined)) ||
    relay?.tlsTermination === 'plugin' || (relay?.client && relay.tlsTermination !== 'proxy'))
}

export async function startGateway(config, upstream, devices, { requested, restoring = false, localGateway } = {}) {
  const target = upstreamUrl(upstream)
  const { relay } = config
  const termination = relay?.tlsTermination ?? (relay?.client ? 'plugin' : 'proxy')
  if (termination !== 'proxy' && !(termination === 'plugin' && relay?.client)) throw new Error('无效的 relay.tlsTermination')
  let credentials = null
  if (requiresWebTls(config)) {
    try { credentials = tlsFiles(config.tls) } catch {
      throw new DirectConfigError('无法加载 HTTPS 证书或私钥，请检查证书路径、权限和文件内容。')
    }
  }
  const resources = new Set(), bindings = new Map(), pools = new Map(), nodes = []
  let closed = false, entry, proxy, lanVerifier, selected = []
  const close = () => {
    closed = true
    for (const resource of [...resources].reverse()) resource.close()
    resources.clear()
    bindings.clear()
    pools.clear()
  }
  const pendingBindings = () => selected.filter(row => !bindings.has(row))
  // 手填地址可能无法枚举，由系统在 listen 时核实。自动发现的网卡必须同时匹配名称和地址。
  const online = (binding, addresses) => binding.manual === true ||
    addresses.some(row => row.host === binding.host && row.name === binding.name)

  async function openDirect({ origin, host, port }, tls, direct) {
    if (host === unbracket(target.hostname) && port === Number(target.port || (target.protocol === 'https:' ? 443 : 80))) {
      throw Object.assign(new Error('入口与 DSH Web 地址重复'), { code: 'EADDRINUSE' })
    }
    if (origin === config.adminOrigin || origin === target.origin) throw new Error('入口与管理地址重复')
    const gateway = serverFor(origin, tls, devices, target, { direct })
    try { await listen(gateway.server, host, port) } catch (error) { gateway.close(); throw error }
    if (closed) { gateway.close(); return }
    resources.add(gateway)
    return gateway
  }

  // 手动启动要求选择的地址全部成功。重启时组网软件可能尚未就绪，只补回上次确认过的网卡。
  async function openBindings(recovering) {
    const addresses = localInterfaces()
    for (const binding of pendingBindings()) {
      if (closed) return
      if (!online(binding, addresses)) {
        if (recovering) continue
        throw new DirectConfigError(`未检测到网卡 ${binding.name} 上的 ${binding.host}，请重新选择本机 IP。`)
      }
      try {
        const gateway = await openDirect(binding, credentials, lanVerifier)
        if (!closed) bindings.set(binding, gateway)
      } catch (error) {
        if (recovering && ['EADDRINUSE', 'EADDRNOTAVAIL'].includes(error.code)) continue
        if (error.code === 'EADDRNOTAVAIL') {
          throw new DirectConfigError(`无法绑定 ${binding.host}，请确认该 IP 属于 DSH 所在的主机或容器。`)
        }
        throw error
      }
    }
  }

  try {
    if (config.lan) {
      lanVerifier = lanAccess(config.lan.allowIps)
      if (restoring && !requested?.length) throw new Error('缺少上次选择的网卡')
      if (config.lan.origin !== undefined) publicOrigin(config.lan.origin)
      const plan = lanOptions(config.lan, restoring ? requested : undefined, Boolean(credentials))
      selected = selectBindings(plan, requested?.map(row => row.host), requested?.map(row => row.name))
      await openBindings(restoring)
    }
    if (config.proxy) {
      const { origin, port = 3180, host = '127.0.0.1' } = config.proxy
      if (host !== '127.0.0.1' || !Number.isInteger(port) || port < 1 || port > 65535) throw new Error('无效的回环反代地址')
      if (selected.some(row => row.origin === origin)) throw new Error('入口地址重复')
      proxy = { origin: publicOrigin(origin), host, port }
      if (localGateway && port === Number(localAdmin.port)) {
        if (origin === config.adminOrigin || origin === target.origin) throw new Error('入口与管理地址重复')
        const remove = localGateway.addProxyOrigin(origin, devices)
        resources.add({ close: remove })
      } else await openDirect(proxy, null, proxyAccess())
    }
    if (relay) {
      const pages = relay.pagesOrigin ?? relay.workerOrigin
      // 单台 Relay 可直接使用顶层连接参数。显式配置选线页或旧版 mTLS 时保留节点列表。
      const standalone = !pages && !relay.client
      const endpoints = standalone && relay.nodes === undefined ? [relay] : relay.nodes
      if (!Array.isArray(endpoints) || !endpoints.length || endpoints.length > 12 ||
          endpoints.some(node => !node || typeof node !== 'object' || Array.isArray(node))) throw new Error('中继节点列表无效')
      if (standalone && endpoints.length > 1) throw new Error('多个中继节点需要配置 relay.pagesOrigin')
      const singleOrigin = endpoints.length === 1 ? endpoints[0].origin : undefined
      entry = publicOrigin(pages ?? relay.origin ?? singleOrigin)
      if (standalone && singleOrigin !== undefined && singleOrigin !== entry) {
        throw new Error('relay.origin 与单个节点的 origin 不一致')
      }
      const reserved = new Set([target.origin, config.adminOrigin, proxy?.origin, ...selected.map(row => row.origin)])
      const auth = relay.client ? tlsFiles(relay.client) : hostIdentity(config.deviceFile)
      const gateways = new Map()
      for (const node of endpoints) {
        const origin = pages ? publicOrigin(node.origin) : entry
        if (pages && entry === origin) throw new Error('选线页与中继需要不同的地址')
        if (reserved.has(entry) || reserved.has(origin)) throw new Error('入口地址重复')
        if (!gateways.has(origin)) {
          const gateway = serverFor(origin, termination === 'proxy' ? null : credentials, devices, target, { entry })
          resources.add(gateway)
          gateways.set(origin, await listen(gateway.server, '127.0.0.1', 0))
        }
        const port = gateways.get(origin)
        let pool
        if (relay.client) {
          if (!node.host || typeof node.host !== 'string' || !Number.isInteger(node.port) || node.port < 1 || node.port > 65535 ||
              (node.servername !== undefined && typeof node.servername !== 'string')) throw new Error('无效节点')
          pool = hostPool(node, auth, port)
        } else {
          if (pools.has(origin)) throw new Error('中继地址重复')
          pool = uplinkPool({ ...node, origin }, auth, port)
          pools.set(origin, pool)
        }
        resources.add(pool)
        nodes.push(pool.state)
      }
    }
    return {
      nodes, close, upstream: target.origin, relayEntry: entry, proxy,
      get bindings() { return [...bindings.keys()] },
      get pendingBindings() { return pendingBindings() },
      restoreBindings() { return openBindings(true) },
      get origins() {
        const origins = new Set(this.bindings.map(row => row.origin))
        if (proxy) origins.add(proxy.origin)
        if (entry) origins.add(entry)
        return [...origins]
      },
      enroll(id) { return pools.get(id)?.enroll() },
      checkBindings(addresses) {
        const lost = []
        for (const [binding, gateway] of bindings) {
          if (online(binding, addresses)) continue
          gateway.close()
          resources.delete(gateway)
          bindings.delete(binding)
          lost.push(binding)
        }
        // 多个 IP 可共用同一域名，最后一个监听关闭时再释放该站点的设备连接。
        for (const origin of new Set(lost.map(row => row.origin))) {
          if (!this.origins.includes(origin)) devices.disconnectEntry(origin)
        }
        return lost
      },
    }
  } catch (error) { close(); throw error }
}
