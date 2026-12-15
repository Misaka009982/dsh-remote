import { startEntry, validateNodes } from '../pages/entry.js'
export { validateNodes }

export function entryPage(values, origin) {
  const nodes = validateNodes(values)
  const nonce = crypto.randomUUID().replaceAll('-', '')
  // 独立 Relay 入口使用同源策略，避免浏览器忽略 CSP 中的 IP 字面量。
  const targets = nodes.length === 1 && nodes[0] === origin ? "'self'" : nodes.join(' ')
  return {
    headers: {
      'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'origin',
      'content-security-policy': `default-src 'none'; script-src 'nonce-${nonce}'; connect-src ${targets}; form-action ${targets}; base-uri 'none'; frame-ancestors 'none'`,
    },
    body: `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>DSH Remote</title><body><main><h1>DSH Remote</h1><p>正在读取设备身份…</p><button hidden>重新连接</button>
<noscript>请启用 JavaScript 后重新访问。</noscript></main>
<script nonce="${nonce}">(${startEntry.toString()})(() => ${JSON.stringify(nodes)})</script></body></html>`,
  }
}
