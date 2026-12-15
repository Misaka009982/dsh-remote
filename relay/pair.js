import { createHash, randomUUID, timingSafeEqual } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createInterface } from 'node:readline/promises'
import { fingerprint, offerDigest, offerLifetime, verifyHost } from './protocol.js'

const digest = bytes => createHash('sha256').update(bytes).digest()

export function registry(dataDir, now = Date.now) {
  const file = resolve(dataDir, 'host.json')
  mkdirSync(dataDir, { recursive: true, mode: 0o700 })
  function read() {
    try {
      const data = JSON.parse(readFileSync(file, 'utf8'))
      if (data.version !== 2 || !(typeof data.key === 'string' || typeof data.hash === 'string')) throw new Error('主机登记文件无效')
      return data
    } catch (error) {
      if (error.code === 'ENOENT') return {}
      throw error
    }
  }
  function save(record) {
    const temp = `${file}.${randomUUID()}.tmp`
    writeFileSync(temp, JSON.stringify({ version: 2, ...record }), { flag: 'wx', mode: 0o600, flush: true })
    renameSync(temp, file)
  }
  return {
    // 只有本机管理命令能录入登记码，公网连接无权发起绑定。
    authorize(code) {
      if (read().key) throw new Error('该节点已有绑定主机')
      const match = /^H1\.([0-9a-z]{8,10})\.([\w-]{24})$/.exec(code)
      const expires = match && Number.parseInt(match[1], 36)
      const time = now()
      if (!match || expires <= time || expires > time + offerLifetime) throw new Error('登记码无效或已过期，请在 DSH 主机重新生成')
      save({ hash: digest(Buffer.from(match[2], 'base64url')).toString('hex'), expires })
    },
    get key() { return read().key },
    accept(proof, origin, nonce) {
      if (!verifyHost(proof, origin, nonce)) return false
      const state = read()
      if (state.key) return state.key === proof.key
      const offer = proof.offer
      if (!offer || !/^[\w-]{24}$/.test(offer.salt) || !Number.isSafeInteger(state.expires) ||
          state.expires !== offer.expires || now() >= state.expires || !/^[a-f0-9]{64}$/.test(state.hash)) return false
      const expected = digest(offerDigest(origin, proof.key, offer))
      if (!timingSafeEqual(expected, Buffer.from(state.hash, 'hex'))) return false
      save({ key: proof.key })
      return true
    },
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const store = registry(process.env.RELAY_DATA_DIR || './data')
  if (process.argv[2] === '--status') {
    const key = store.key
    console.info(key ? `已登记主机公钥指纹 ${fingerprint(key)}` : '尚未登记主机')
  } else {
    const input = createInterface({ input: process.stdin, output: process.stdout, terminal: false })
    try {
      const code = await input.question('请粘贴 DSH 主机生成的一次性登记码并回车 ')
      store.authorize(code.trim())
      console.info('已记录登记码摘要，等待主机签名验证。')
    } finally { input.close() }
  }
}
