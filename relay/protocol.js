import { createHash, createPublicKey, verify } from 'node:crypto'
import { createWebSocketStream } from 'ws'

export const hostPath = '/.well-known/dsh-remote/host'
export const maxPayload = 256 * 1024
export const offerLifetime = 300_000

export function message(data, binary) {
  if (binary || data.length > 2048) return
  try { return JSON.parse(data.toString('utf8')) } catch { return }
}

export function challenge(origin, nonce, offer) {
  return Buffer.from(JSON.stringify(['dsh-remote-uplink-v2', origin, nonce, offer?.salt ?? null, offer?.expires ?? null]))
}

export function fingerprint(publicKey) {
  return createHash('sha256').update(Buffer.from(publicKey, 'base64url')).digest('hex').slice(0, 32).match(/.{4}/g).join('-')
}

// 一次性登记码绑定主机公钥、目标中继和有效期。只凭该码无法签署后续挑战。
export function offerDigest(origin, key, offer) {
  return createHash('sha256').update(JSON.stringify(['dsh-remote-enroll-v1', origin, key, offer.salt, offer.expires])).digest().subarray(0, 18)
}

export function verifyHost(proof, origin, nonce) {
  if (proof?.type !== 'proof' || typeof proof.key !== 'string' || typeof proof.signature !== 'string') return false
  try {
    const key = createPublicKey({ key: Buffer.from(proof.key, 'base64url'), format: 'der', type: 'spki' })
    if (key.asymmetricKeyType !== 'ed25519' || key.export({ format: 'der', type: 'spki' }).toString('base64url') !== proof.key) return false
    return verify(null, challenge(origin, nonce, proof.offer), key, Buffer.from(proof.signature, 'base64url'))
  } catch { return false }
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
