import { startEntry, validateNodes } from './entry.js'

startEntry(async () => {
  const response = await fetch('./nodes.json', { cache: 'no-store', redirect: 'error', credentials: 'omit' })
  if (!response.ok) throw new Error('无法读取线路配置')
  const nodes = validateNodes(await response.json())
  if (nodes.includes(location.origin)) throw new Error('入口不能作为中继节点')
  return nodes
})
