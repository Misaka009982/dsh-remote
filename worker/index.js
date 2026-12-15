import { entryPage, validateNodes } from '../src/entry.js'

export default {
  fetch(request, env) {
    const url = new URL(request.url)
    if (url.protocol !== 'https:' || url.pathname !== '/' || url.search) return new Response('入口地址无效', { status: 404 })
    if (request.method !== 'GET') return new Response(null, { status: 405, headers: { allow: 'GET' } })
    try {
      const nodes = validateNodes(JSON.parse(env.RELAY_ORIGINS))
      if (nodes.includes(url.origin)) throw new Error('入口不能指向自己')
      const { body, headers } = entryPage(nodes)
      return new Response(body, { headers })
    } catch {
      return new Response('请检查 Worker 的 RELAY_ORIGINS 配置', { status: 503, headers: { 'cache-control': 'no-store' } })
    }
  },
}
