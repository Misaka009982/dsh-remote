import net from 'node:net'
import tls from 'node:tls'
import https from 'node:https'
import { createPrivateKey, X509Certificate } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { HEARTBEAT, READY, TAKE, PING, PONG, signal, tlsFiles, bindStreams, chooseNode } from './src/link.js'

function address({ host, port }) {
  if (!net.isIP(host) || !Number.isInteger(port) || port < 1 || port > 65535) throw new Error('监听地址或端口无效')
  return { host, port }
}

function checkRelayCertificate({ cert, key }, expectedServername) {
  const leaf = new X509Certificate(cert)
  const now = Date.now()
  if (!(leaf.validFromDate <= now && now < leaf.validToDate)) throw new Error('Relay 控制端证书不在有效期内')
  if (!leaf.checkPrivateKey(createPrivateKey(key))) throw new Error('Relay 控制端证书和私钥不匹配')
  if (expectedServername !== undefined && (typeof expectedServername !== 'string' || !expectedServername ||
      tls.checkServerIdentity(expectedServername, leaf.toLegacyObject()))) {
    throw new Error('Relay 控制端证书与 tls.expectedServername 不匹配')
  }
}

export function watchRelayCertificate(server, config, current) {
  const { reloadIntervalMs = 60_000, certFile, keyFile, expectedServername } = config
  if (reloadIntervalMs === 0) return () => {}
  if (!Number.isInteger(reloadIntervalMs) || reloadIntervalMs < 1000 || reloadIntervalMs > 2_147_483_647) {
    throw new Error('tls.reloadIntervalMs 必须为 0 或 1000 至 2147483647 之间的整数')
  }
  let stopped = false, reading = false, failed = false
  async function check() {
    if (stopped || reading) return
    reading = true
    try {
      // 重新按路径打开，兼容 Lucky 用重命名替换文件和 Docker 目录挂载。
      const [cert, key] = await Promise.all([readFile(certFile), readFile(keyFile)])
      if (stopped) return
      if (!cert.equals(current.cert) || !key.equals(current.key)) {
        // 只轮换服务端身份，沿用启动时加载的客户端 CA 和 TLS 版本限制。
        const next = { ...current, cert, key }
        checkRelayCertificate(next, expectedServername)
        tls.createSecureContext(next)
        server.setSecureContext(next)
        current = next
        console.info('Relay 控制端证书已热更新，新连接将使用新证书')
      } else if (failed) {
        console.info('Relay 控制端证书文件已恢复，继续使用当前证书')
      }
      failed = false
    } catch {
      if (!stopped && !failed) console.warn('Relay 控制端证书更新失败，保留原证书并定期重试。请检查文件权限、有效期、域名和私钥匹配情况')
      failed = true
    } finally { reading = false }
  }
  const timer = setInterval(check, reloadIntervalMs)
  timer.unref()
  return () => { stopped = true; clearInterval(timer) }
}

export function startRelay(config) {
  const idle = new Set(), connected = new Set()
  const bind = address(config.browser), control = address(config.control)
  if (!config.tls.caFile) throw new Error('需要主机专用 CA')
  const credentials = tlsFiles(config.tls)
  checkRelayCertificate(credentials, config.tls.expectedServername)
  const hosts = tls.createServer({ ...credentials, requestCert: true, rejectUnauthorized: true, handshakeTimeout: 10_000 }, socket => {
    if (!socket.authorized || connected.size >= 96) return socket.destroy()
    connected.add(socket)
    idle.add(socket)
    socket.once('close', () => { connected.delete(socket); idle.delete(socket) })
    socket.on('error', () => socket.destroy())
    socket.setNoDelay(true)
    let pending = false
    const beat = setInterval(() => {
      if (pending) return socket.destroy()
      pending = true
      idle.delete(socket)
      signal(socket, PING)
    }, HEARTBEAT + Math.random() * 3000)
    const answer = data => {
      if (!pending || data.length !== 1 || data[0] !== PONG) return socket.destroy()
      pending = false
      idle.add(socket)
    }
    socket.on('data', answer)
    const stop = () => { clearInterval(beat); socket.off('data', answer) }
    socket.once('close', stop)
    socket.once('assigned', stop)
    signal(socket, READY)
  })
  hosts.maxConnections = 128
  const browser = net.createServer({ pauseOnConnect: true }, socket => {
    socket.on('error', () => socket.destroy())
    const peer = idle.values().next().value
    if (!peer) return socket.destroy()
    idle.delete(peer)
    peer.emit('assigned')
    signal(peer, TAKE)
    bindStreams(socket, peer)
  })
  browser.maxConnections = 96
  const stopReload = watchRelayCertificate(hosts, config.tls, credentials)
  hosts.listen(control)
  browser.listen(bind)
  return () => {
    stopReload()
    hosts.close()
    browser.close()
    for (const socket of connected) socket.destroy()
  }
}

export function probe(node, origin, ca) {
  return new Promise(resolve => {
    const start = performance.now()
    const request = https.get({ host: node.host, port: node.port, servername: origin.hostname,
      path: '/.well-known/dsh-remote/health', headers: { host: origin.host }, agent: false,
      ca, rejectUnauthorized: true, signal: AbortSignal.timeout(4000) }, response => {
      response.resume()
      resolve(response.statusCode === 204 ? performance.now() - start : undefined)
    })
    request.on('error', () => resolve(undefined))
  })
}

export function startEdge(config) {
  const origin = new URL(config.origin)
  if (origin.protocol !== 'https:' || config.origin !== origin.origin || net.isIP(origin.hostname)) throw new Error('需要统一的 HTTPS 域名')
  const nodes = config.nodes.map(({ host, port }) => ({ ...address({ host, port }), healthy: false }))
  if (!nodes.length || nodes.length > 12) throw new Error('需要 1 至 12 个节点')
  const ca = config.caFile ? readFileSync(config.caFile) : undefined
  const clients = new Set()
  let current, stopped = false, timer
  async function update() {
    await Promise.all(nodes.map(async node => {
      const latency = await probe(node, origin, ca)
      if (stopped) return
      if (latency === undefined) { node.healthy = false; node.latency = undefined; return }
      node.latency = node.latency === undefined ? latency : node.latency * 0.65 + latency * 0.35
      node.healthy = true
    }))
    if (stopped) return
    const next = chooseNode(nodes, current)
    if (next !== current) console.info('入口首选线路', next ? `${next.host}:${next.port}` : '无可用节点')
    current = next
    timer = setTimeout(update, 5000)
  }
  const edge = net.createServer({ pauseOnConnect: true }, client => {
    clients.add(client)
    client.once('close', () => clients.delete(client))
    client.on('error', () => client.destroy())
    const attempted = new Set()
    function connect() {
      if (client.destroyed || stopped) return client.destroy()
      const node = chooseNode(nodes.filter(n => !attempted.has(n)), current)
      if (!node) return client.destroy()
      attempted.add(node)
      const target = net.connect({ host: node.host, port: node.port })
      const timeout = setTimeout(() => target.destroy(new Error('连接超时')), 3000)
      const failed = () => {
        clearTimeout(timeout)
        node.healthy = false
        node.latency = undefined
        connect()
      }
      target.once('error', failed)
      target.once('connect', () => {
        clearTimeout(timeout)
        target.off('error', failed)
        if (client.destroyed || stopped) return target.destroy()
        bindStreams(client, target)
      })
    }
    connect()
  })
  edge.maxConnections = 512
  edge.listen(address(config.listen))
  void update()
  return () => {
    stopped = true
    clearTimeout(timer)
    edge.close()
    for (const client of clients) client.destroy()
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const file = process.argv[2]
  if (!file) throw new Error('需要指定 relay 或 edge 的 JSON 配置路径')
  const config = JSON.parse(readFileSync(file, 'utf8'))
  if (!['relay', 'edge'].includes(config.mode)) throw new Error('无效模式')
  const close = config.mode === 'relay' ? startRelay(config) : startEdge(config)
  process.once('SIGTERM', close)
  process.once('SIGINT', close)
}
