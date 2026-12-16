import { createHmac, createPublicKey, randomBytes, randomInt, randomUUID, timingSafeEqual, verify } from 'node:crypto'

const secret = () => randomBytes(32).toString('base64url')
export const cookieName = '__Host-dshRemote'
export const directCookie = '__Host-dshRemoteDirect'
const newGrant = (origin, site = new URL(origin)) => ({ cookie: secret(), bridge: secret(), sockets: new Set(), origin, site })

export function readCookie(value = '', name = cookieName) {
  const entries = value.split(';').map(s => s.trim()).filter(s => s.startsWith(`${name}=`))
  if (entries.length !== 1) return
  const key = entries[0].slice(name.length + 1)
  if (/^[\w-]{43}$/.test(key)) return key
}

function publicKey(text) {
  if (typeof text !== 'string' || !/^[A-Za-z0-9+/]{122}==$/.test(text)) throw new Error('设备公钥格式错误')
  const key = createPublicKey({ key: Buffer.from(text, 'base64'), type: 'spki', format: 'der' })
  if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1' ||
      key.export({ type: 'spki', format: 'der' }).toString('base64') !== text) throw new Error('设备公钥无效')
  return key
}

export class Devices {
  #entries = new Map()
  #direct = new Map()
  #challenges = new Map()
  #until = 0
  #invitation

  constructor(createPeer, clock = Date.now, store) {
    this.createPeer = createPeer
    this.now = clock
    this.store = store
    for (const record of store?.load() ?? []) {
      const { id, code, origin, key } = record
      if (typeof id !== 'string' || !id || this.#entries.has(id) || !/^\d{6}$/.test(code) ||
          new URL(origin).origin !== origin || !origin.startsWith('https://')) throw new Error('设备记录无效')
      publicKey(key)
      this.#entries.set(id, { id, code, origin, key, approved: true, grants: new Map() })
    }
  }

  #save(add, remove) {
    this.store?.save([...this.#entries.values()]
      .filter(d => (d.approved || d === add) && d !== remove)
      .map(({ id, code, origin, key }) => ({ id, code, origin, key })))
  }

  get remaining() { return Math.max(0, this.#until - this.now()) }
  get accepting() { return Boolean(this.#invitation && this.remaining) }
  get invitationExpires() { return this.accepting ? this.#until : 0 }

  open(entry) {
    for (const row of this.#entries.values()) if (!row.approved) this.revoke(row.id)
    this.#until = this.now() + 120_000
    const code = randomBytes(18).toString('base64url')
    this.#invitation = { entry, code }
    return code
  }

  challenge(entry, origin, client, signer) {
    this.sweep()
    if (!signer || typeof client !== 'string' || !/^[\w-]{43}$/.test(client) || this.#challenges.size >= 1024) return
    const nonce = secret()
    const until = this.now() + 60_000
    const proof = signer.prove(entry, origin, client, nonce, until)
    this.#challenges.set(nonce, { entry, origin, client, until, fingerprint: signer.fingerprint })
    return proof
  }

  // 每份证明仅可用于签发挑战的入口和线路。长期记录只包含公开信息。
  enter(entry, origin, { nonce, key, signature, pairProof }) {
    this.sweep()
    const challenge = this.#challenges.get(nonce)
    if (!challenge || challenge.entry !== entry || challenge.origin !== origin) return
    this.#challenges.delete(nonce)
    const context = [entry, origin, challenge.client, nonce, challenge.until, challenge.fingerprint]
    const input = Buffer.from(JSON.stringify(['dsh-remote-device-v3', ...context]))
    try {
      if (!verify('sha256', input, { key: publicKey(key), dsaEncoding: 'ieee-p1363' }, Buffer.from(signature, 'base64'))) return
    } catch { return }
    const rows = [...this.#entries.values()]
    let device = rows.find(d => d.origin === entry && d.key === key)
    if (!device) {
      if (!this.accepting || this.#invitation.entry !== entry || typeof pairProof !== 'string') return
      const expected = createHmac('sha256', this.#invitation.code)
        .update(JSON.stringify(['dsh-remote-pair-v3', ...context, key])).digest()
      const actual = Buffer.from(pairProof, 'base64')
      if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return
      this.#invitation = undefined
      let code
      do { code = String(randomInt(1_000_000)).padStart(6, '0') } while (rows.some(d => d.code === code))
      device = { id: randomUUID(), code, origin: entry, key, approved: false, expires: this.#until, grants: new Map() }
      this.#entries.set(device.id, device)
    }
    if (device.approved && !device.peer) this.#activate(device)
    if (!device.grants.has(origin)) {
      device.grants.set(origin, newGrant(origin))
    }
    return { cookie: device.grants.get(origin).cookie, code: device.code, approved: device.approved }
  }

  #activate(device) {
    const peer = this.createPeer()
    if (!peer || peer.signal?.aborted) throw new Error('无法建立设备连接')
    device.peer = peer
  }

  approve(id) {
    this.sweep()
    const device = this.#entries.get(id)
    if (!device || device.approved || !this.remaining) return false
    this.#activate(device)
    try { this.#save(device) } catch (error) {
      this.#disconnect(device)
      this.#entries.delete(id)
      throw error
    }
    device.approved = true
    delete device.expires
    this.#until = 0
    this.#invitation = undefined
    for (const row of this.#entries.values()) if (!row.approved) this.revoke(row.id)
    return true
  }

  #find(cookie, origin) {
    if (!cookie) return
    this.sweep()
    for (const row of this.#entries.values()) if (row.grants.get(origin)?.cookie === cookie) return row
  }

  pending(cookie, origin) {
    const row = this.#find(cookie, origin)
    if (row && !row.approved) return row.code
  }

  authorized(cookie, origin) {
    const row = this.#find(cookie, origin)
    if (row?.approved && row.peer) return row.grants.get(origin)
  }

  // 每次请求都由入口先验证来源。直连 Cookie 只关联当前进程中的浏览器，不作为准入依据。
  direct(origin, source, cookie, site, entryIp) {
    if (!source) return
    let row = this.#direct.get(cookie)
    if (!row || row.origin !== origin || row.source !== source || row.peer.signal?.aborted) {
      if (this.#direct.size >= 256) return
      const grant = newGrant(origin, site)
      row = { origin, source, entryIp, grants: new Map([[origin, grant]]) }
      this.#activate(row)
      this.#direct.set(grant.cookie, row)
    }
    row.used = this.now()
    return row.grants.get(origin)
  }

  authenticate(headers) {
    const get = key => headers.get ? headers.get(key) : headers[key]
    const key = get('x-dsh-remote-peer')
    if (!key) return
    this.sweep()
    const host = get('host')
    for (const row of this.#direct.values()) {
      const grant = row.grants.get(row.origin)
      if (grant?.bridge === key && grant.site.host === host) return row.peer
    }
    const origin = `https://${host}`
    for (const row of this.#entries.values()) {
      if (row.approved && row.peer && row.grants.get(origin)?.bridge === key) return row.peer
    }
  }

  list() {
    this.sweep()
    return [...this.#entries.values()].map(({ id, code, origin, approved, expires, grants }) => ({
      id, code, origin, approved, expires,
      connections: [...grants.values()].reduce((total, grant) => total + grant.sockets.size, 0),
    }))
  }

  sweep() {
    const now = this.now()
    if (now >= this.#until) this.#invitation = undefined
    for (const [key, c] of this.#challenges) if (c.until <= now) this.#challenges.delete(key)
    for (const [cookie, row] of this.#direct) {
      if (row.peer.signal?.aborted || (now - row.used >= 30 * 60_000 && !row.grants.get(row.origin).sockets.size)) {
        this.#direct.delete(cookie)
        this.#disconnect(row)
      }
    }
    for (const d of this.#entries.values()) {
      if (!d.approved && d.expires <= now) this.revoke(d.id)
      else if (d.peer?.signal?.aborted) this.#disconnect(d)
    }
  }

  #disconnect(row) {
    for (const grant of row.grants.values()) for (const socket of grant.sockets) socket.destroy()
    row.grants.clear()
    const peer = row.peer
    delete row.peer
    if (peer) {
      // 单个宿主连接清理出错时继续释放其余入口，名单此时已持久化。
      try { void Promise.resolve(peer.dispose()).catch(() => {}) } catch { /* 宿主已卸载 */ }
    }
  }

  revoke(id) {
    const row = this.#entries.get(id)
    if (!row) return false
    if (row.approved) this.#save(undefined, row)
    this.#entries.delete(id)
    this.#disconnect(row)
    return true
  }

  restrictEntries(accepts, retained) {
    for (const [cookie, row] of this.#direct) {
      if (!row.entryIp || accepts(row.entryIp, row.source)) continue
      this.#direct.delete(cookie)
      // 保存名单的响应发完后由网关关闭当前连接。
      if (retained) row.grants.get(row.origin)?.sockets.delete(retained)
      this.#disconnect(row)
    }
  }

  // 组网入口下线不影响其他地址和 Relay 设备。
  disconnectEntry(entry) {
    for (const [cookie, row] of this.#direct) {
      if (row.origin !== entry) continue
      this.#direct.delete(cookie)
      this.#disconnect(row)
    }
  }

  clear() {
    this.#until = 0
    this.#invitation = undefined
    this.#challenges.clear()
    for (const row of this.#direct.values()) this.#disconnect(row)
    this.#direct.clear()
    for (const row of this.#entries.values()) {
      this.#disconnect(row)
      if (!row.approved) this.#entries.delete(row.id)
    }
  }
}
