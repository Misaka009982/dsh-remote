import { createWebSocketStream } from 'ws'

export const hostPath = '/.well-known/dsh-remote/host'
export const transportProtocol = 'dsh-remote-v3'
export const maxPayload = 256 * 1024

export function message(data, binary) {
  if (binary || data.length > 2048) return
  try { return JSON.parse(data.toString('utf8')) } catch { return }
}

// 每条 WebSocket 只承载一个浏览器连接。流的背压传递到两端，断线不重放。
export function bridge(socket, ws) {
  const stream = createWebSocketStream(ws)
  const close = () => { socket.destroy(); stream.destroy(); ws.terminate() }
  socket.once('error', close)
  stream.once('error', close)
  socket.once('close', () => { if (!stream.writableEnded) close() })
  stream.once('close', () => socket.destroy())
  socket.setNoDelay(true)
  socket.setTimeout(180000, close)
  socket.pipe(stream).pipe(socket)
}
