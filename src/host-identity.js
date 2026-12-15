import { createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, sign } from 'node:crypto'
import { challenge, offerDigest, offerLifetime } from '../relay/protocol.js'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

export function hostPublicKey(privateKey) {
  return createPublicKey(privateKey).export({ format: 'der', type: 'spki' }).toString('base64url')
}

export function createHostOffer(privateKey, origin, now = Date.now()) {
  const offer = { salt: randomBytes(18).toString('base64url'), expires: now + offerLifetime }
  const value = offerDigest(origin, hostPublicKey(privateKey), offer).toString('base64url')
  return { offer, code: `H1.${offer.expires.toString(36)}.${value}` }
}

export function proveHost(privateKey, origin, nonce, offer) {
  const signature = sign(null, challenge(origin, nonce, offer), privateKey).toString('base64url')
  return { type: 'proof', key: hostPublicKey(privateKey), signature, offer }
}

// 私钥仅供本机签名。首次接入前持久化，网络中断后仍能使用同一身份。
export function hostIdentity(deviceFile) {
  const file = `${deviceFile}.host.pem`
  try {
    const key = createPrivateKey(readFileSync(file))
    if (key.asymmetricKeyType !== 'ed25519') throw new Error('主机身份类型无效')
    return key
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
  const { privateKey } = generateKeyPairSync('ed25519')
  writeFileSync(file, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600, flag: 'wx', flush: true })
  return privateKey
}
