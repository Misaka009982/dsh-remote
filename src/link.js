// 改写自 DS-Bot link/src/host.ts 的退避循环及 link/server/gateway.ts 的心跳与背压策略。
// 每个浏览器连接独占一条双向 TLS 通道，载荷可以是原始 TLS 流或反代回源的 HTTP。
import net from 'node:net'
import tls from 'node:tls'
import { readFileSync } from 'node:fs'

export const HEARTBEAT = 25_000
export const READY = 1, TAKE = 2, PING = 3, PONG = 4
export const signal = (socket, kind) => socket.write(Buffer.from([kind]))

export function retryDelay(attempt, random = Math.random()) {
  return Math.round(Math.min(60_000, 1000 * 2 ** attempt) * (0.8 + random * 0.4))
}

export function chooseNode(nodes, current) {
  const best = nodes.filter(n => n.healthy && Number.isFinite(n.latency)).sort((a, b) => a.latency - b.latency)[0]
  if (best && current?.healthy && nodes.includes(current) && current.latency <= best.latency * 1.25 + 10) return current
  return best
}

export function tlsFiles(config) {
  const files = {
    cert: readFileSync(config.certFile), key: readFileSync(config.keyFile), minVersion: 'TLSv1.2',
    ...(config.caFile ? { ca: readFileSync(config.caFile) } : {}),
  }
  tls.createSecureContext(files)
  return files
}

export function bindStreams(a, b) {
  const close = () => { a.destroy(); b.destroy() }
  for (const socket of [a, b]) {
    socket.once('error', close)
    socket.once('close', close)
    socket.setTimeout(180_000, close)
    socket.setNoDelay(true)
  }
  // pipe 负责反压。发生故障时丢弃通道，严禁重放已经发出的浏览器请求。
  a.pipe(b).pipe(a)
}

export function hostPool(node, credentials, localPort) {
  const sockets = new Set(), timers = new Set()
  const state = { name: node.host, port: node.port, ready: 0, active: 0, failures: 0 }
  let stopped = false
  function dial(attempt = 0) {
    if (stopped || sockets.size >= 72 || sockets.size - state.active + timers.size >= 8) return
    let phase = 'connecting'
    const socket = tls.connect({ ...credentials, host: node.host, port: node.port,
      servername: node.servername || (net.isIP(node.host) ? undefined : node.host), rejectUnauthorized: true })
    sockets.add(socket)
    socket.setTimeout(12_000, () => socket.destroy())
    socket.on('error', () => socket.destroy())
    socket.once('close', () => {
      sockets.delete(socket)
      if (phase === 'active') {
        state.active--
        dial()
        return
      }
      if (phase === 'ready') state.ready--
      if (stopped) return
      state.failures++
      const timer = setTimeout(() => { timers.delete(timer); dial(attempt + 1) }, retryDelay(attempt))
      timers.add(timer)
    })
    function control(data) {
      for (let i = 0; i < data.length; i++) {
        const kind = data[i]
        if (kind === READY && phase === 'connecting') {
          phase = 'ready'
          state.ready++
          attempt = 0
          socket.setTimeout(3 * HEARTBEAT)
        } else if (kind === PING && phase === 'ready') {
          signal(socket, PONG)
        } else if (kind === TAKE && phase === 'ready') {
          phase = 'active'
          state.ready--
          state.active++
          socket.pause()
          socket.off('data', control)
          if (i + 1 < data.length) socket.unshift(data.subarray(i + 1))
          dial()
          const local = net.connect({ host: '127.0.0.1', port: localPort })
          bindStreams(socket, local)
          return
        } else return socket.destroy()
      }
    }
    socket.on('data', control)
  }
  for (let i = 0; i < 8; i++) dial()
  return { state, close() {
    stopped = true
    for (const timer of timers) clearTimeout(timer)
    for (const socket of sockets) socket.destroy()
  } }
}
