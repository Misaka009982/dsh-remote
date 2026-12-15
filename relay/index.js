import http from 'node:http'
import { isIP } from 'node:net'
import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { createWebSocketStream, WebSocketServer } from 'ws'
import { bridge, hostPath, maxPayload, message } from './protocol.js'
import { registry } from './pair.js'

export function relayOptions(config = {}, env = process.env) {
  const host = env.RELAY_HOST || config.listen?.host || '127.0.0.1'
  const port = Number(env.RELAY_PORT || config.listen?.port || 18731)
  if (!isIP(host) || !Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Relay 监听地址或端口无效')
  return { host, port, dataDir: env.RELAY_DATA_DIR || config.dataDir || './data' }
}

function forwardHttp(req, res, ws) {
  const headers = { ...req.headers, connection: 'close' }
  for (const name of ['upgrade', 'proxy-connection', 'keep-alive', 'transfer-encoding', 'expect', 'trailer', 'te']) delete headers[name]
  const channel = createWebSocketStream(ws)
  channel.on('error', () => res.destroy())
  // 使用已验证的单次连接，目标不会由浏览器的请求头决定。
  const out = http.request({ method: req.method, path: req.url, headers, createConnection: () => channel })
  res.once('close', () => { out.destroy(); channel.destroy() })
  out.once('error', () => {
    if (res.headersSent) res.destroy()
    else res.writeHead(502, { 'cache-control': 'no-store' }).end()
  })
  out.once('response', incoming => {
    const headers = { ...incoming.headers }
    for (const name of ['connection', 'keep-alive', 'transfer-encoding', 'upgrade']) delete headers[name]
    res.writeHead(incoming.statusCode, headers)
    incoming.on('error', () => res.destroy())
    incoming.pipe(res)
  })
  req.pipe(out)
}

function forwardUpgrade(req, socket, head, ws) {
  const lines = [`GET ${req.url} HTTP/1.1`, 'Connection: Upgrade', 'Upgrade: websocket']
  for (const name of ['host', 'origin', 'cookie', 'sec-fetch-site', 'sec-websocket-key', 'sec-websocket-version', 'sec-websocket-extensions', 'sec-websocket-protocol']) {
    if (req.headers[name]) lines.push(`${name}: ${req.headers[name]}`)
  }
  ws.send(Buffer.from(lines.join('\r\n') + '\r\n\r\n', 'latin1'))
  if (head.length) ws.send(head)
  bridge(socket, ws)
}

export function createRelay(dataDir) {
  const store = registry(dataDir)
  const idle = new Set(), waiting = new Set()
  const hosts = new WebSocketServer({ noServer: true, perMessageDeflate: false, maxPayload })
  let stopped = false
  function dispatch() {
    while (waiting.size && idle.size && !stopped) {
      const ws = idle.values().next().value
      idle.delete(ws)
      if (ws.readyState !== ws.OPEN) continue
      const job = waiting.values().next().value
      job.cancel()
      ws.off('message', unexpected)
      ws.send(JSON.stringify({ type: 'take' }))
      try { job.start(ws) } catch { ws.terminate(); job.reject() }
    }
  }
  function enqueue(target, start, reject) {
    if (stopped || waiting.size >= 64 || !hosts.clients.size) return reject()
    const timer = setTimeout(() => { cancel(); reject() }, 4500)
    function cancel() {
      clearTimeout(timer)
      waiting.delete(job)
      target.off('close', cancel)
    }
    const job = { cancel, start, reject }
    waiting.add(job)
    target.once('close', cancel)
    dispatch()
  }
  function unexpected() { this.terminate() }
  function admit(ws, origin) {
    const nonce = randomBytes(32).toString('base64url')
    const deadline = setTimeout(() => ws.terminate(), 10000)
    ws.on('error', () => ws.terminate())
    ws.once('close', () => { clearTimeout(deadline); idle.delete(ws) })
    ws.once('message', (data, binary) => {
      clearTimeout(deadline)
      const proof = message(data, binary)
      try {
        if (stopped || !store.accept(proof, origin, nonce)) return ws.close(4001, 'pairing required')
      } catch { return ws.close(1011) }
      ws.on('message', unexpected)
      ws.alive = true
      ws.on('pong', () => { ws.alive = true })
      ws.send(JSON.stringify({ type: 'ready' }))
      idle.add(ws)
      dispatch()
    })
    ws.send(JSON.stringify({ type: 'challenge', nonce }))
  }
  const server = http.createServer({ headersTimeout: 15000 }, (req, res) => {
    if (!['GET', 'POST', 'HEAD'].includes(req.method) || !req.url.startsWith('/') || req.url.startsWith('//') || req.url === hostPath) {
      return res.writeHead(400).end()
    }
    enqueue(res, ws => forwardHttp(req, res, ws), () => res.writeHead(503, { 'cache-control': 'no-store' }).end())
  })
  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => socket.destroy())
    if (stopped || req.method !== 'GET' || req.headers.upgrade?.toLowerCase() !== 'websocket') return socket.destroy()
    if (req.url === hostPath) {
      if (req.headers.origin !== undefined || !req.headers.host || hosts.clients.size >= 128) return socket.destroy()
      const origin = `https://${req.headers.host}`
      try { if (new URL(origin).origin !== origin) return socket.destroy() } catch { return socket.destroy() }
      return hosts.handleUpgrade(req, socket, head, ws => admit(ws, origin))
    }
    if (req.url.split('?')[0] !== '/api/remote.mux') return socket.destroy()
    socket.pause()
    enqueue(socket, ws => forwardUpgrade(req, socket, head, ws), () => socket.destroy())
  })
  server.maxConnections = 256
  const heartbeat = setInterval(() => {
    for (const ws of hosts.clients) {
      if (ws.alive === undefined || ws.readyState !== ws.OPEN) continue
      if (!ws.alive) { ws.terminate(); continue }
      ws.alive = false
      ws.ping()
    }
  }, 25000)
  heartbeat.unref()
  return { server, close() {
    stopped = true
    clearInterval(heartbeat)
    for (const job of waiting) { job.cancel(); job.reject() }
    for (const ws of hosts.clients) ws.terminate()
    hosts.close()
    server.close()
    server.closeAllConnections()
  } }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const config = process.argv[2] ? JSON.parse(readFileSync(process.argv[2], 'utf8')) : {}
  const { host, port, dataDir } = relayOptions(config)
  const relay = createRelay(dataDir)
  relay.server.listen(port, host, () => console.info(`Relay 正在监听 ${host}:${port}`))
  process.once('SIGTERM', relay.close)
  process.once('SIGINT', relay.close)
}
