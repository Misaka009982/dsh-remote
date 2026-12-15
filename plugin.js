export const name = 'dsh-remote'
export const inject = ['connection', 'webServer']
export { mount as apply } from './src/dsh-compat.js'
