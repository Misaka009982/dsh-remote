import net from 'node:net'
import WebSocket from 'ws'
import { bridge, fingerprint, hostPath, maxPayload, message } from '../relay/protocol.js'
import { createHostOffer, hostPublicKey, proveHost } from './host-identity.js'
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

export function uplinkPool(node, privateKey, localPort) {
  const { url, origin, host, port, servername } = uplinkAddress(node)
  const state = { id: node.origin, name: host, port, origin, ready: 0, active: 0, failures: 0,
    fingerprint: fingerprint(hostPublicKey(privateKey)), needsPairing: false, expires: 0 }
  const sockets = new Set()
  let stopped = false, offer, timer, attempt = 0
  function schedule(delay) {
    if (stopped || timer) return
    timer = setTimeout(() => { timer = undefined; fill() }, delay)
  }
  function fill() {
    if (stopped) return
    if (offer && offer.expires <= Date.now()) { offer = undefined; state.expires = 0 }
    // 首次登记仅使用一条连接。正常工作时补充待命通道，不重放已交给网关的请求。
    const count = state.ready || state.active ? 6 : 1
    while (sockets.size < 72 && sockets.size - state.active < count) connect()
  }
  function connect() {
    const ws = new WebSocket(url, {
      headers: { host: new URL(origin).host }, servername: net.isIP(servername) ? undefined : servername,
      rejectUnauthorized: true, handshakeTimeout: 10000, perMessageDeflate: false, maxPayload,
    })
    sockets.add(ws)
    let phase = 'challenge'
    const deadline = setTimeout(() => ws.terminate(), 15000)
    const heartbeat = setTimeout(() => ws.terminate(), 3 * HEARTBEAT)
    ws.on('ping', () => heartbeat.refresh())
    ws.on('error', () => ws.terminate())
    ws.once('close', code => {
      clearTimeout(deadline)
      clearTimeout(heartbeat)
      sockets.delete(ws)
      if (phase === 'ready') state.ready--
      if (phase === 'active') state.active--
      if (stopped) return
      if (phase === 'active') return fill()
      if (code === 4001) {
        state.needsPairing = !state.ready && !state.active
        schedule(offer ? 2500 : 30000)
      } else {
        state.failures++
        schedule(retryDelay(attempt++))
      }
    })
    function control(data, binary) {
      const frame = message(data, binary)
      if (phase === 'challenge' && frame?.type === 'challenge' && typeof frame.nonce === 'string' && /^[\w-]{43}$/.test(frame.nonce)) {
        phase = 'proof'
        const current = offer && offer.expires > Date.now() ? offer : undefined
        ws.send(JSON.stringify(proveHost(privateKey, origin, frame.nonce, current)))
      } else if (phase === 'proof' && frame?.type === 'ready') {
        phase = 'ready'
        clearTimeout(deadline)
        attempt = 0
        offer = undefined
        state.expires = 0
        state.needsPairing = false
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
    enroll() {
      if (stopped || state.ready || state.active) throw new Error('该节点无需登记')
      const issued = createHostOffer(privateKey, origin)
      offer = issued.offer
      state.expires = offer.expires
      clearTimeout(timer)
      timer = undefined
      fill()
      return { id: state.id, code: issued.code, expires: offer.expires }
    },
    close() {
      stopped = true
      offer = undefined
      clearTimeout(timer)
      for (const ws of sockets) ws.terminate()
    },
  }
}
