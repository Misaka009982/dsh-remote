// 保留旧命令的升级提示，避免已部署的脚本继续写入旧身份库。
console.error('本版 Relay 仅提供转发。请先在反代限制主机通道来源，再从 DSH 管理页开启 Relay 并确认浏览器。')
process.exitCode = 1
