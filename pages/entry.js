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
  const pairing = new URLSearchParams(location.hash.slice(1)).get('pair') || ''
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

  async function select(nodes) {
    const probes = new AbortController()
    const timeout = setTimeout(() => probes.abort(), 6000)
    try {
      return await Promise.any(nodes.map(async origin => {
        const reply = await fetch(origin + base + '/challenge', {
          method: 'POST', credentials: 'omit', redirect: 'error', cache: 'no-store', signal: probes.signal,
        })
        if (!reply.ok) throw new Error('线路不可用')
        const { nonce } = await reply.json()
        if (!/^[\w-]{43}$/.test(nonce)) throw new Error('线路响应异常')
        return { origin, nonce }
      }))
    } finally { clearTimeout(timeout); probes.abort() }
  }

  async function connect() {
    let failure = '无法读取线路配置，请检查 Pages 的 RELAY_ORIGINS 或自备的 nodes.json。'
    try {
      const nodes = await loadNodes()
      failure = '无法使用浏览器设备身份，请检查站点存储和 HTTPS 环境。'
      const keys = await identity()
      message.textContent = '正在选择可用线路…'
      failure = '暂时没有可用线路，请确认电脑上的远程访问已开启。'
      const { origin, nonce } = await select(nodes)
      const key = bytes(await crypto.subtle.exportKey('spki', keys.publicKey))
      const input = new TextEncoder().encode(['dsh-remote-v1', location.origin, origin, nonce].join('\n'))
      const signature = bytes(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, keys.privateKey, input))
      let pairProof = ''
      if (pairing) {
        const encoder = new TextEncoder()
        const macKey = await crypto.subtle.importKey('raw', encoder.encode(pairing), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
        const proof = encoder.encode(['dsh-remote-pair-v1', location.origin, origin, nonce, key].join('\n'))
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
    } catch {
      message.textContent = failure
      retry.hidden = false
    }
  }
  await connect()
}
