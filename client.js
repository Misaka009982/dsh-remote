window.__ModuleLoader__.load({
  id: 'dsh-remote',
  factory(require) {
    const { createElement: h, useState, useEffect, useRef } = require('react')
    const row = { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 10, paddingBlock: 8 }
    function RemoteSettings() {
      const [data, setData] = useState(null)
      const [error, setError] = useState('')
      const [busy, setBusy] = useState(false)
      const [selected, setSelected] = useState(null)
      const run = useRef(0)
      const lan = !data?.enabled && data?.lan
      const choices = lan?.choices ?? []
      const chosen = lan?.fixed ? choices : choices.filter(item =>
        selected?.some(saved => saved.host === item.host && saved.name === item.name))
      const hosts = chosen.map(item => item.host)
      function toggle(item, checked) {
        if (!checked) setSelected(chosen.filter(row => row.host !== item.host))
        else setSelected([...chosen, item])
      }
      async function load(action = 'status', id) {
        const seq = ++run.current
        if (action !== 'status') setBusy(true)
        try {
          const res = await fetch('/api/dsh-remote', { method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ action, id, hosts: action === 'start' && lan ? hosts : undefined,
              interfaces: action === 'start' && lan ? chosen.map(item => item.name) : undefined }), signal: AbortSignal.timeout(10_000) })
          if (res.status === 401 || res.status === 403) {
            if (seq === run.current) {
              setData(null)
              setError('管理入口仅限已登录的原版 DSH 本机页面或指定的 HTTPS 管理站点。')
            }
            return false
          }
          if (res.status === 404) throw new Error('管理接口不可用，请检查插件加载状态和 connection.fetch.register。')
          const result = await res.json()
          if (seq !== run.current) return
          if (!res.ok) throw new Error(result.error || '请求被拒绝')
          if (result.lan && !result.enabled && !result.lan.fixed) {
            const available = result.lan.choices
            // 仅首屏可预选唯一地址，刷新后不得改选新网卡。
            setSelected(previous => previous === null ? (available.length === 1 ? available : []) :
              previous.filter(saved => available.some(item => item.name === saved.name && item.host === saved.host)))
          }
          setData(previous => {
            const invite = result.invite ?? previous?.invite
            const enrollment = result.enrollment ?? previous?.enrollment
            return { ...result,
              invite: invite && invite.expires === result.invitationExpires ? invite : undefined,
              enrollment: enrollment && result.nodes.some(node => node.id === enrollment.id && node.expires === enrollment.expires)
                ? enrollment : undefined,
            }
          })
          if (action !== 'status') setError('')
        } catch (e) {
          if (seq === run.current) setError(e.message)
        } finally { if (action !== 'status') setBusy(false) }
      }
      useEffect(() => {
        if (busy) return
        let done = false, timer
        async function poll() {
          const retry = await load()
          if (!done && retry !== false) timer = setTimeout(poll, 3000)
        }
        void poll()
        return () => { done = true; clearTimeout(timer) }
      }, [busy])
      const button = (text, action, id, disabled = false) => h('button', { type: 'button', disabled: busy || disabled, onClick() {
        if (action === 'open' && data.remaining && !window.confirm('生成新邀请会取消当前邀请和待批准申请，继续吗？')) return
        if (action === 'approve' && !window.confirm('确认两端数字一致，并长期授权此浏览器使用完整 DSH Web？')) return
        if (action === 'revoke' && data.devices.some(d => d.id === id && d.approved) && !window.confirm('删除设备会断开它的所有线路，再次连接需重新配对。确定删除？')) return
        void load(action, id)
      }, style: { cursor: 'pointer', padding: '6px 12px', borderRadius: 8, border: '1px solid currentColor', color: 'inherit', background: 'transparent' } }, text)
      const copyField = (label, value) => h('label', { style: row }, label,
        h('input', { readOnly: true, value, onFocus: event => event.target.select(), style: { minWidth: 0, flex: '1 1 18rem', fontFamily: 'monospace' } }))
      let hint
      if (!data) hint = error ? '' : '正在读取主机状态…'
      else if (!data.supported) hint = `宿主缺少 ${data.missing.join('、')}，远程访问保持关闭。`
      else if (data.storageError) hint = data.storageError
      else if (!data.configured) hint = '请配置 deviceFile 和入口。局域网或组网直连需要 HTTPS 证书。'
      else if (data.lanError) hint = data.lanError
      else if (lan && !choices.length) hint = '没有可用的本机地址，请检查组网连接。'
      const { invite, enrollment } = data ?? {}
      return h('section', { style: { overflowWrap: 'anywhere', lineHeight: 1.65, maxWidth: 700 } },
        h('h2', null, '远程访问'),
        h('p', null, '开启后，DSH 重启会自动恢复这些入口。手动关闭后保持关闭。'),
        h('p', null, '直连验证通过后即可使用完整 DSH Web。仅 Relay 需要批准新浏览器，授权持续到手动删除。'),
        error && h('p', { role: 'alert' }, error),
        hint && h('p', null, hint),
        data && h('div', null,
          h('div', { style: row }, 'DSH 回源', h('code', null, data.upstream)),
          data.notice && h('p', { role: 'status' }, data.notice),
          lan && h('fieldset', { style: { minWidth: 0, padding: 12, border: '1px solid currentColor', borderRadius: 8 } },
            h('legend', null, lan.fixed ? '配置指定的 HTTPS 入口' : '选择要开放的 HTTPS 入口，可多选'),
            ...choices.map(item => h('label', { key: item.host, style: row },
              h('input', { type: 'checkbox', disabled: busy || lan.fixed, checked: hosts.includes(item.host),
                onChange: event => toggle(item, event.target.checked) }),
              h('strong', null, item.name), h('code', null, item.host), h('span', null, item.origin)))),
          h('div', { style: row }, data.enabled ? button('关闭远程访问', 'stop') :
            button(data.starting ? '正在启动…' : '开启远程访问', 'start', undefined, Boolean(hint || data.starting || (lan && !hosts.length))),
            data.restorePending && button('取消自动恢复', 'stop'),
            data.stopFailed && button('重新保存关闭状态', 'stop')),
          ...data.nodes.map(node => h('div', { key: node.id ?? `${node.name}:${node.port}` },
            h('div', { style: row }, h('strong', null, `${node.name}:${node.port}`),
              `${node.ready || node.active ? '已连接' : node.needsPairing ? '等待主机登记' : '连接中'} · 待命 ${node.ready} · 使用中 ${node.active}`,
              node.id && !node.ready && !node.active && button('生成主机登记码', 'enroll', node.id)),
            node.fingerprint && h('small', null, `本机公钥指纹 ${node.fingerprint}`),
            enrollment && enrollment.id === node.id && enrollment.expires > Date.now() && h('div', null,
              copyField('主机登记码', enrollment.code),
              h('p', null, `请在 ${new Date(enrollment.expires).toLocaleTimeString()} 前粘贴到该中继的登记终端。`)))),
          ...data.origins.map(value => {
            const bindings = data.bindings.filter(item => item.origin === value)
            const relay = value === data.relayEntry
            const proxy = value === data.proxy?.origin
            return h('div', { key: value, style: row },
              h('strong', null, relay ? 'Relay 入口' : proxy ? '同机反代' : '组网直连'), h('code', null, value),
              relay && button('生成浏览器配对链接', 'open', value),
              proxy && h('small', null, `127.0.0.1:${data.proxy.port} → ${data.upstream}`),
              ...bindings.map(item => h('small', { key: item.host }, `${item.name} · ${item.host} → ${data.upstream}`)))
          }),
          invite && invite.expires > Date.now() && h('div', null,
            h('img', { src: invite.image, alt: '浏览器配对二维码', style: { width: 220, maxWidth: '100%', height: 'auto' } }),
            copyField('配对链接', invite.link),
            h('p', null, `扫码或复制链接到目标浏览器，核对六位数字后批准。剩余 ${Math.ceil(data.remaining / 1000)} 秒。`)),
          ...data.devices.map(d => h('div', { style: row, key: d.id }, h('strong', null, d.code), h('span', null, d.origin),
            d.approved ? `长期授权 · ${d.connections} 条连接` : '等待核对',
            !d.approved && button('批准', 'approve', d.id), button(d.approved ? '删除设备' : '拒绝', 'revoke', d.id)))))
    }
    return { inject: ['slots'], apply(ctx) {
      ctx.slots.inject('settings.section', () => ctx.slots.register({ name: 'settings.section', id: 'dsh-remote', order: 80, label: '远程访问' }, RemoteSettings))
    } }
  },
})
