// Pages 高级模式直接上传单文件，只有节点清单需要运行时绑定。
export default {
  async fetch(request, env) {
    const url = new URL(request.url)
    if (url.pathname !== '/nodes.json') return env.ASSETS.fetch(request)
    const headers = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }
    if (request.method !== 'GET') return new Response(null, { status: 405, headers: { ...headers, allow: 'GET' } })
    try {
      let values = env.RELAY_ORIGINS
      if (values === undefined) {
        const file = await env.ASSETS.fetch(request)
        if (!file.ok) throw new Error()
        values = await file.json()
      } else if (typeof values === 'string') {
        const text = values.trim()
        values = text.startsWith('[') ? JSON.parse(text) : text.split(/[,，\s]+/).filter(Boolean)
      }
      if (!Array.isArray(values) || !values.length || values.length > 12) throw new Error()
      for (const value of values) {
        const node = new URL(value)
        if (node.protocol !== 'https:' || value !== node.origin || node.origin === url.origin || node.port === '0' ||
            node.hostname === '0.0.0.0' || !/^(?:[a-z0-9.-]+|\[f[cd][a-f0-9]{2}:[a-f0-9:]+\])$/.test(node.hostname)) throw new Error()
      }
      return Response.json([...new Set(values)], { headers })
    } catch {
      return Response.json({ error: '请检查 Pages 的 RELAY_ORIGINS 配置。' }, { status: 503, headers })
    }
  },
}
