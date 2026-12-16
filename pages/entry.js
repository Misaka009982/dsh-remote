// Pages 和独立 Relay 入口共用选线与设备身份逻辑。
export function validateNodes(values) {
  if (!Array.isArray(values) || !values.length || values.length > 12) throw new Error('节点数量无效')
  for (const value of values) {
    const url = new URL(value)
    const privateV6 = /^\[f[cd][a-f0-9]{2}:[a-f0-9:]+\]$/.test(url.hostname)
    if (url.protocol !== 'https:' || value !== url.origin || url.port === '0' || url.hostname === '0.0.0.0' ||
        (!privateV6 && !/^[a-z0-9.-]+$/.test(url.hostname))) {
      throw new Error('请填写完整的 HTTPS 源')
    }
  }
  return [...new Set(values)]
}

export async function startEntry(loadNodes) {
  const message = document.querySelector('p')
  const retry = document.querySelector('button')
  const base = '/.well-known/dsh-remote'
  const fragment = new URLSearchParams(location.hash.slice(1))
  const pairing = fragment.get('pair') || ''
  const supplied = fragment.get('host')
  const pinName = 'dsh-remote-host-sha256'
  if (location.hash) history.replaceState(null, '', location.pathname)
  retry.onclick = () => { retry.hidden = true; void connect() }
  const bytes = buffer => btoa(String.fromCharCode(...new Uint8Array(buffer)))

  async function identity() {
    const db = await new Promise((resolve, reject) => {
      const open = indexedDB.open('dsh-remote-browser', 1)
      open.onupgradeneeded = () => open.result.createObjectStore('identity')
      open.onsuccess = () => resolve(open.result)
      open.onerror = () => reject(open.error)
      open.onblocked = () => reject(new Error('请关闭其他入口标签页'))
    })
    try {
      const read = () => new Promise((resolve, reject) => {
        const request = db.transaction('identity').objectStore('identity').get('device')
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
      })
      const saved = await read()
      if (saved) return saved
      const keys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify'])
      await new Promise((resolve, reject) => {
        const tx = db.transaction('identity', 'readwrite')
        const add = tx.objectStore('identity').add(keys, 'device')
        add.onerror = event => { if (add.error.name === 'ConstraintError') event.preventDefault() }
        tx.oncomplete = resolve
        tx.onabort = () => reject(tx.error)
      })
      return await read()
    } finally { db.close() }
  }

  const urlBytes = buffer => bytes(buffer).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
  const decode = text => Uint8Array.from(atob(text.replaceAll('-', '+').replaceAll('_', '/')), ch => ch.charCodeAt(0))
  const hex = bytes => Array.from(new Uint8Array(bytes), value => value.toString(16).padStart(2, '0')).join('')
  const payload = values => new TextEncoder().encode(JSON.stringify(values))

  async function select(nodes, fingerprint) {
    const probes = new AbortController()
    const timeout = setTimeout(() => probes.abort(), 6000)
    try {
      return await Promise.any(nodes.map(async origin => {
        const client = urlBytes(crypto.getRandomValues(new Uint8Array(32)))
        const reply = await fetch(origin + base + '/challenge', {
          method: 'POST', body: new URLSearchParams({ client }), credentials: 'omit', redirect: 'error', cache: 'no-store', signal: probes.signal,
        })
        if (!reply.ok) throw new Error('线路不可用')
        const { nonce, expires, key, signature } = await reply.json()
        if (!/^[\w-]{43}$/.test(nonce) || !/^[\w-]{59}$/.test(key) || !/^[\w-]{86}$/.test(signature) ||
            !Number.isSafeInteger(expires) || expires <= Date.now() || expires > Date.now() + 90000) throw new Error('主机证明无效或过期')
        const spki = decode(key)
        if (hex(await crypto.subtle.digest('SHA-256', spki)) !== fingerprint) throw new Error('主机指纹不符')
        const host = await crypto.subtle.importKey('spki', spki, 'Ed25519', false, ['verify'])
        const context = [location.origin, origin, client, nonce, expires]
        const verified = await crypto.subtle.verify('Ed25519', host, decode(signature), payload(['dsh-remote-host-v3', ...context]))
        if (!verified || probes.signal.aborted || expires <= Date.now()) throw new Error('主机签名无效')
        return { origin, nonce, context: [...context, fingerprint] }
      }))
    } finally { clearTimeout(timeout); probes.abort() }
  }

  async function connect() {
    let failure = '无法读取线路配置，请检查 Pages 的 RELAY_ORIGINS 或自备的 nodes.json。'
    try {
      const nodes = await loadNodes()
      failure = '无法使用浏览器设备身份，请检查站点存储和 HTTPS 环境。'
      const saved = localStorage.getItem(pinName)
      const fingerprint = supplied ?? saved
      failure = '请从可信的 DSH 管理页打开配对链接。已批准的浏览器可使用「确认已有主机」链接。'
      if (!/^[a-f0-9]{64}$/.test(fingerprint) || (pairing && (!supplied || !/^[\w-]{24}$/.test(pairing)))) throw new Error()
      if (supplied && saved !== supplied) {
        failure = '未确认主机，请核对管理页中的指纹后重试。'
        const prompt = saved ? '更换已信任的主机？' : '确认信任这台 DSH 主机？'
        if (!window.confirm(`${prompt}\n请核对可信管理页中的 SHA-256 指纹\n${fingerprint}`)) throw new Error()
      }
      failure = '浏览器需支持 HTTPS、Web Crypto、Ed25519 和站点存储，请使用新版浏览器。'
      const keys = await identity()
      message.textContent = '正在核对主机并选择可用线路…'
      try {
        const { origin, nonce, context } = await select(nodes, fingerprint)
        if (localStorage.getItem(pinName) !== saved) throw new Error('主机设置已变化')
        localStorage.setItem(pinName, fingerprint)
        await submit(keys, origin, nonce, context)
      } catch (error) {
        if (!error.errors?.some(cause => cause.name === 'NotSupportedError')) {
          failure = '未能验证主机，请检查主机指纹、设备时间、节点状态和插件与 Pages 版本。'
        }
        throw error
      }
    } catch {
      message.textContent = failure
      retry.hidden = false
    }
  }

  async function submit(keys, origin, nonce, context) {
    const key = bytes(await crypto.subtle.exportKey('spki', keys.publicKey))
    const input = payload(['dsh-remote-device-v3', ...context])
    const signature = bytes(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, keys.privateKey, input))
    let pairProof = ''
    if (pairing) {
      const encoder = new TextEncoder()
      const macKey = await crypto.subtle.importKey('raw', encoder.encode(pairing), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
      const proof = payload(['dsh-remote-pair-v3', ...context, key])
      pairProof = bytes(await crypto.subtle.sign('HMAC', macKey, proof))
    }
    const form = document.createElement('form')
    form.method = 'POST'
    form.action = origin + base + '/enter'
    for (const [name, value] of Object.entries({ key, nonce, signature, pairProof })) {
      const field = document.createElement('input')
      field.type = 'hidden'
      field.name = name
      field.value = value
      form.append(field)
    }
    document.body.append(form)
    message.textContent = '正在进入 ' + new URL(origin).host + '…'
    form.submit()
  }
  await connect()
}
