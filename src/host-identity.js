import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

export function hostPublicKey(privateKey) {
  return createPublicKey(privateKey).export({ format: 'der', type: 'spki' }).toString('base64url')
}

// 完整公钥摘要由可信管理页面交给浏览器。挑战同时绑定两端随机数、入口和候选线路。
export function hostSigner(privateKey) {
  const key = hostPublicKey(privateKey)
  const fingerprint = createHash('sha256').update(Buffer.from(key, 'base64url')).digest('hex')
  return { fingerprint, prove(entry, origin, client, nonce, expires) {
    const payload = JSON.stringify(['dsh-remote-host-v3', entry, origin, client, nonce, expires])
    return { key, nonce, expires, signature: sign(null, Buffer.from(payload), privateKey).toString('base64url') }
  } }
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
