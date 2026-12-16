import net from 'node:net'
import WebSocket from 'ws'
import { bridge, hostPath, maxPayload, message, transportProtocol } from '../relay/protocol.js'
import { HEARTBEAT, retryDelay } from './link.js'

// Lucky 接收的 Host 与 SNI 一致。连接目标可以使用不同的 DNS 名称或 IP。
export function uplinkAddress(node) {
  const browser = new URL(node.origin)
  const host = node.host ?? browser.hostname
  const port = node.port ?? Number(browser.port || 443)
  const servername = node.servername ?? host
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('中继端口无效')
  for (const name of [host, servername]) {
    if (typeof name !== 'string' || !/^[a-z0-9.-]+$/i.test(name) || new URL(`https://${name}`).hostname !== name.toLowerCase() ||
        name === '0.0.0.0') throw new Error('中继主机地址无效')
  }
  const origin = new URL(`https://${servername}:${port}`).origin
  const url = new URL(`wss://${host}:${port}${hostPath}`).href
  return { url, origin, host, port, servername }
}

export function uplinkPool(node, localPort) {
  const { url, origin, host, port, servername } = uplinkAddress(node)
  const state = { id: node.origin, name: host, port, origin, ready: 0, active: 0, failures: 0, incompatible: false }
  const sockets = new Set()
  let stopped = false, timer, attempt = 0
  function schedule(delay) {
    if (stopped || timer) return
    timer = setTimeout(() => { timer = undefined; fill() }, delay)
  }
  function fill() {
    if (stopped) return
    // 首条连接确认协议后再补足待命通道。
    const count = state.ready || state.active ? 6 : 1
    while (sockets.size < 72 && sockets.size - state.active < count) connect()
  }
  function connect() {
    const ws = new WebSocket(url, transportProtocol, {
      headers: { host: new URL(origin).host }, servername: net.isIP(servername) ? undefined : servername,
      rejectUnauthorized: true, handshakeTimeout: 10000, perMessageDeflate: false, maxPayload,
    })
    sockets.add(ws)
    let phase = 'connecting'
    const deadline = setTimeout(() => ws.terminate(), 15000)
    const heartbeat = setTimeout(() => ws.terminate(), 3 * HEARTBEAT)
    ws.on('ping', () => heartbeat.refresh())
    ws.on('unexpected-response', (request, response) => {
      if (response.statusCode === 426) state.incompatible = true
      response.destroy()
      ws.terminate()
    })
    ws.on('error', error => {
      if (/subprotocol/i.test(error.message)) state.incompatible = true
      ws.terminate()
    })
    ws.once('close', () => {
      clearTimeout(deadline)
      clearTimeout(heartbeat)
      sockets.delete(ws)
      if (phase === 'ready') state.ready--
      if (phase === 'active') state.active--
      if (stopped) return
      if (phase === 'active') return fill()
      state.failures++
      schedule(retryDelay(attempt++))
    })
    function control(data, binary) {
      const frame = message(data, binary)
      if (stopped) return ws.terminate()
      if (phase === 'connecting') {
        if (ws.protocol !== transportProtocol || frame?.type !== 'ready' || frame.origin !== origin) {
          state.incompatible = true
          return ws.terminate()
        }
        phase = 'ready'
        clearTimeout(deadline)
        attempt = 0
        state.incompatible = false
        state.ready++
        fill()
      } else if (phase === 'ready' && frame?.type === 'take') {
        phase = 'active'
        state.ready--
        state.active++
        ws.off('message', control)
        bridge(net.connect({ host: '127.0.0.1', port: localPort }), ws)
        fill()
      } else ws.terminate()
    }
    ws.on('message', control)
  }
  fill()
  return { state,
    close() {
      stopped = true
      clearTimeout(timer)
      for (const ws of sockets) ws.terminate()
    },
  }
}
