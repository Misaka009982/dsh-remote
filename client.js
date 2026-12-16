window.__ModuleLoader__.load({
  id: 'dsh-remote',
  factory(require) {
    const { createElement: h, useState, useEffect, useRef } = require('react')
    const row = { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 10, paddingBlock: 8 }
    const panel = { minWidth: 0, padding: 12, marginBlock: 14, border: '1px solid currentColor', borderRadius: 8 }
    const sameIp = (a, b) => a.host === b.host && a.name === b.name
    const list = text => [...new Set(text.split(/[,，、\s]+/).filter(Boolean))]
    const textField = (label, value, change, placeholder, multiline = false) => h('label', { style: row }, label,
      h(multiline ? 'textarea' : 'input', { value: value ?? '', placeholder, maxLength: 4096, rows: multiline ? 2 : undefined,
        autoComplete: 'off', spellCheck: false, readOnly: !change, onFocus: !change ? event => event.target.select() : undefined,
        onChange: change ? event => change(event.target.value) : undefined,
        style: { flex: '1 1 19rem', minWidth: 0, maxWidth: '100%', font: 'inherit', padding: 6 } }))
    const option = (label, checked, change, name) => h('label', { style: row },
      h('input', { type: name ? 'radio' : 'checkbox', name, checked, onChange: event => change(event.target.checked) }), label)
    const button = (text, click, disabled = false) => h('button', { type: 'button', disabled: Boolean(disabled), onClick: click,
      style: { cursor: disabled ? 'not-allowed' : 'pointer', opacity: disabled ? 0.55 : 1, padding: '6px 12px',
        borderRadius: 8, border: '1px solid currentColor', color: 'inherit', background: 'transparent' } }, text)

    async function request(body) {
      const res = await fetch('/api/dsh-remote', { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body), signal: AbortSignal.timeout(10_000) })
      if (res.status === 401 || res.status === 403) {
        throw Object.assign(new Error('请从已获准的内网入口或已登录的原版管理页面操作。'), { denied: true })
      }
      if (res.status === 404) throw new Error('管理接口不可用，请检查插件与宿主版本。')
      const result = await res.json()
      if (!res.ok) throw new Error(result.error || '请求被拒绝。')
      if (!result.lan) throw new Error('请更新插件并刷新设置页。')
      return result
    }

    function useGroup(group, data, setData) {
      const [pending, setPending] = useState('')
      const [error, setError] = useState('')
      const [draft, setDraft] = useState(null)
      const [saved, setSaved] = useState('')
      const sequence = useRef({ pending: false })
      const current = data?.[group]
      const stale = draft && draft.revision !== current?.revision
      function edit(changes) {
        setSaved('')
        setDraft(previous => ({ revision: current.revision, ...previous, ...changes }))
      }
      function discard() { setDraft(null); setError(''); setSaved('') }
      async function send(action, values = {}) {
        if (sequence.current.pending || stale) return
        sequence.current = { pending: true }
        setPending(action)
        setSaved('')
        setError('')
        try {
          const result = await request({ action, group, revision: draft?.revision ?? current.revision, ...values })
          setData(previous => {
            if (!previous || previous.scope !== result.scope) return previous
            return group === 'lan' ? { ...result, relay: previous.relay } : { ...previous, relay: result.relay }
          })
          setDraft(null)
          if (action === 'entries') setSaved(values.confirmDisconnect ? '已保存，当前入口已关闭。' : '入口名单已生效。')
        } catch (cause) { setError(cause.message) }
        finally { sequence.current = { pending: false }; setPending('') }
      }
      const feedback = current && h('div', null,
        current.fixed && h('p', null, '本组配置由 cordis.patch.yml 管理。'),
        !current.editable && !current.fixed && !current.storageError && h('p', null, '当前配置只读。'),
        current.storageError && h('p', { role: 'alert' }, current.storageError),
        current.notice && !draft && h('p', { role: 'status' }, current.notice),
        stale && h('p', { role: 'alert' }, '本组设置已在其他页面变更，请放弃修改并核对新设置。'),
        error && h('p', { role: 'alert' }, error), saved && h('p', { role: 'status' }, saved),
        draft && button('放弃修改', discard, pending))
      return { sequence, pending, draft, edit, send, feedback, stale, current }
    }

    function entryEditor(group, fields, change, configuring) {
      const { current, send, stale } = group
      const limited = fields.entryIps !== undefined
      const text = Array.isArray(fields.entryIps) ? fields.entryIps.join('\n') : fields.entryIps ?? ''
      const currentIp = current.currentIp || (window.location?.hostname === '127.0.0.1' ? '127.0.0.1' : '')
      const ips = list(text)
      const candidates = current.entryOptions ?? []
      function toggle(host, checked) {
        change({ entryIps: (checked ? [...ips, host] : ips.filter(ip => ip !== host)).join('\n') })
      }
      function save() {
        if (!limited) {
          if (current.entryIps && !window.confirm('将允许全部公网和内网 IPv4 入口，确定扩大范围？')) return
          return send('entries', { all: true })
        }
        const disconnect = Boolean(current.currentIp && ips.length && !ips.includes(current.currentIp))
        if (disconnect && !window.confirm(`将断开当前入口 ${current.currentIp}。保留的入口为 ${ips.join('、')}。确定保存？`)) return
        return send('entries', { entryIps: text, confirmDisconnect: disconnect })
      }
      return h('fieldset', { style: panel, disabled: !current.editable || Boolean(stale || current.starting) },
        h('legend', null, '访问范围'),
        option('允许全部入口 IP（含公网和内网）', !limited, () => change({ entryIps: undefined }), 'entry-range'),
        option('仅允许指定入口 IP', limited, () => change({ entryIps: current.entryIps ?? '' }), 'entry-range'),
        ...(limited ? candidates.map(({ name, host }) => h('div', { key: host },
          option(`${name} · ${host}`, ips.includes(host), checked => toggle(host, checked)))) : []),
        limited && textField('允许访问的入口 IP', text, value => change({ entryIps: value }), '127.0.0.1、10.126.126.3', true),
        limited && currentIp && button('加入当前入口', () => change({ entryIps: list(`${text}\n${currentIp}`).join('\n') })),
        h('p', null, '填写浏览器地址栏里的目标 IPv4，可填 EasyTier 虚拟地址。保存即断开被移除入口的连接。本机和 SSH 管理入口保留。'),
        !configuring && button(group.pending === 'entries' ? '正在保存…' : '保存设置', save, !group.draft || stale || group.pending))
    }

    function lanPanel(group, data) {
      const { current, send, edit, draft, pending, stale } = group
      const admin = data.scope === 'admin'
      const off = !current.enabled && !current.restorePending
      const configuring = draft?.kind === 'configure'
      const fields = draft?.fields ?? { ...current.settings, entryIps: current.entryIps }
      const all = fields.mode === 'all' || (!fields.mode && current.wildcard)
      const selected = fields.lanBindings ?? current.selected ?? []
      const rows = current.localIps ?? []
      const choices = current.choices
      const change = changes => edit({ kind: 'configure', fields: { ...fields, ...changes } })
      const toggle = (item, checked) => {
        const next = checked ? [...selected, { name: item.name, host: item.host }] : selected.filter(ip => !sameIp(ip, item))
        if (current.editable) change({ lanBindings: next })
        else edit({ kind: 'selection', fields: { lanBindings: next } })
      }
      function switchMode(wildcard) {
        const next = { proxyOrigin: fields.proxyOrigin, allowIps: fields.allowIps }
        if (wildcard) {
          const targets = [...selected.map(item => item.host), ...list(fields.manualIps ?? '')].filter(ip => !ip.includes(':'))
          next.mode = 'all'
          if (current.configured) {
            next.entryIps = current.entryIps ?? targets.join('\n')
            next.legacySources = current.wildcard ? current.settings?.legacySources : true
          }
        } else {
          next.mode = 'selected'
          next.lanBindings = current.settings?.lanBindings ?? current.selected ?? []
        }
        edit({ kind: 'configure', fields: next })
      }
      function configure() {
        if (all && !current.wildcard && !window.confirm('将改为 HTTP 并监听全部 IPv4 接口，包括公网。请先核对允许的入口 IP，确定保存？')) return
        if (all && current.entryIps && fields.entryIps === undefined && !window.confirm('确定允许全部入口 IP，包括公网？')) return
        if (all && fields.legacySources === false && !window.confirm('将允许回环转发及 198.18.0.0/15 来源参与内网直连。确定继续？')) return
        const settings = all ? { ...fields } : { ...fields, lanBindings: selected }
        if (all && current.configured && fields.entryIps === undefined) settings.allEntries = true
        void send('configure', { settings })
      }
      function start() {
        const selection = choices && !choices.fixed ? { hosts: selected.map(item => item.host), interfaces: selected.map(item => item.name) } : {}
        void send('start', selection)
      }
      const choose = (item, offline) => h('div', { key: `${item.name}/${item.host}` },
        option(`${item.name} · ${item.host}${offline ? '（未检测到）' : ''}`, selected.some(ip => sameIp(ip, item)), value => toggle(item, value)))
      const proxyOn = current.proxy || current.proxyPending
      const canConfigure = admin && off && current.editable && !current.stopFailed
      const needSelection = choices && !choices.fixed && !selected.length
      return h('fieldset', { style: panel, disabled: Boolean(pending) },
        h('legend', null, '内网 IP 组网 · ', current.enabled ? '已开启' : current.restorePending ? '等待恢复' : '已关闭'),
        current.currentIp && h('div', { style: row }, '当前入口 IP', h('code', null, current.currentIp)),
        current.wildcard && h('div', { style: row }, current.enabled ? '监听地址' : '配置地址', h('code', null, `0.0.0.0:${current.port}`)),
        ...((current.bindings ?? []).map(item => h('div', { key: item.host, style: row }, item.name, h('code', null, item.origin)))),
        all && h('p', null, '通配监听覆盖公网和内网。公网访问沿用 DSH 登录。允许的内网设备可免 Token 使用完整 DSH Web 并修改入口名单。HTTP 未加密。'),
        all && entryEditor(group, fields, changes => edit({ kind: configuring ? 'configure' : 'entries', fields: { ...fields, ...changes } }), configuring),
        admin && current.lanError && h('p', { role: 'alert' }, current.lanError),
        canConfigure && h('details', { open: !current.configured || configuring },
          h('summary', null, '监听方式与内网高级设置'),
          option('全部 IPv4 接口（兼容 no-tun）', all, () => switchMode(true), 'listen-mode'),
          option('指定网卡或仅使用同机反代', !all, () => switchMode(false), 'listen-mode'),
          !all && h('div', null,
            ...rows.map(item => choose(item, false)),
            ...selected.filter(item => !rows.some(row => sameIp(row, item))).map(item => choose(item, true)),
            textField('补充本机 IP', fields.manualIps, manualIps => change({ manualIps }), '仅限系统能绑定的 IP，虚拟地址请选 no-tun'),
            option('使用 HTTPS', Boolean(current.hasTls || fields.lanHttps || fields.lanOrigin), lanHttps => change({ lanHttps })),
            textField('组网域名（可选）', fields.lanOrigin, lanOrigin => change({ lanOrigin }), 'https://pc.example.org:3180'),
            h('small', null, 'HTTPS 需要匹配的证书和私钥。纯 IP 的 HTTP 直连无需证书。')),
          all && fields.legacySources !== undefined && option('保留旧版来源范围（排除回环转发与 198.18.0.0/15）', fields.legacySources,
            legacySources => change({ legacySources })),
          textField('允许访问的客户端来源 IP（可选）', fields.allowIps, allowIps => change({ allowIps }), '只填实际来源 IP，多个用逗号分隔'),
          textField('同机反代', fields.proxyOrigin, proxyOn ? undefined : proxyOrigin => change({ proxyOrigin }), 'https://web.example.org'),
          h('p', null, '反代需验证网页、API 和 WebSocket。修改反代域名前请先关闭同机反代。'),
          button(pending === 'configure' ? '正在保存…' : '保存内网配置', configure, !configuring || stale || pending)),
        admin && off && !current.editable && choices && !choices.fixed && h('div', null, ...choices.choices.map(item => choose(item, false))),
        admin && needSelection && !all && off && h('p', null, '请至少勾选一个本机 IP。'),
        admin && h('div', { style: row },
          !off ? button('关闭内网直连', () => send('stop'), draft) : current.configured && !current.stopFailed &&
            button(pending === 'start' ? '正在启动…' : '开启内网直连', start,
              !data.supported || pending || current.starting || current.lanError || needSelection || stale || (draft && draft.kind !== 'selection')),
          current.stopFailed && button('重新保存关闭状态', () => send(current.failedProxy ? 'stopProxy' : 'stop')),
          current.proxyOrigin && h('code', null, current.proxyOrigin),
          current.proxyOrigin && button(proxyOn ? '关闭同机反代' : '开启同机反代', () => send(proxyOn ? 'stopProxy' : 'startProxy'), draft || current.starting || !data.supported)),
        current.proxyNotice && h('p', { role: 'status' }, current.proxyNotice),
        admin && !off && h('small', null, '更改监听方式、来源或反代配置前请先关闭内网直连。'),
        group.feedback)
    }

    function relayPanel(group, data) {
      const { current, send, edit, draft, pending, stale } = group
      const fields = draft?.fields ?? current.settings
      const change = changes => edit({ fields: { ...fields, ...changes } })
      const { invite, relayEntry, devices, nodes } = current
      const on = current.enabled || current.restorePending
      function inviteBrowser() {
        if (current.remaining && !window.confirm('生成新邀请会取消当前邀请和待批准申请，继续吗？')) return
        void send('open', { id: relayEntry })
      }
      return h('fieldset', { style: panel, disabled: Boolean(pending) },
        h('legend', null, 'Relay 中继服务 · ', current.enabled ? '已开启' : current.restorePending ? '等待恢复' : '已关闭'),
        h('p', null, 'Relay 仅转发流量。请先在反代限制主机通道的来源，再开启中继。'),
        !on && current.editable && h('div', null,
          textField('Relay 节点', fields.relayOrigins, relayOrigins => change({ relayOrigins }), '支持粘贴 RELAY_ORIGINS', true),
          textField('Pages 入口', fields.pagesOrigin, pagesOrigin => change({ pagesOrigin }), '多节点时必填'),
          button(pending === 'configure' ? '正在保存…' : '保存 Relay 配置', () => send('configure', { settings: fields }), !draft || stale || pending)),
        h('div', { style: row }, on || current.stopFailed ? button(current.stopFailed ? '重新保存关闭状态' : '关闭 Relay', () => send('stop')) :
          current.configured && button(pending === 'start' ? '正在启动…' : '开启 Relay', () => send('start'), draft || !data.supported || pending || current.starting)),
        ...nodes.map(node => h('div', { key: node.id ?? `${node.name}:${node.port}`, style: row }, h('strong', null, `${node.name}:${node.port}`),
          node.incompatible ? '请核对 Relay 版本和主机域名' : node.ready || node.active ? `已连接 · 待命 ${node.ready} · 使用中 ${node.active}` : node.failures ? '等待重试' : '连接中')),
        relayEntry && h('div', null, h('code', null, relayEntry), textField('主机指纹 SHA-256', current.fingerprint),
          h('div', { style: row }, button('生成浏览器配对链接', inviteBrowser), button('确认已有主机', () => send('confirmHost', { id: relayEntry })))),
        invite && (!invite.expires || invite.expires > Date.now()) && h('div', null,
          h('img', { src: invite.image, alt: '浏览器入口二维码', style: { width: 220, maxWidth: '100%', height: 'auto' } }),
          textField(invite.expires ? '配对链接' : '主机确认链接', invite.link),
          h('p', null, invite.expires ? `核对主机指纹和六位数字后批准，剩余 ${Math.ceil(current.remaining / 1000)} 秒。` : '仅供已批准的浏览器核对主机，不能批准新设备。')),
        ...devices.map(device => h('div', { style: row, key: device.id }, h('strong', null, device.code), device.origin,
          device.approved ? `长期授权 · ${device.connections} 条连接` : '等待核对',
          !device.approved && button('批准', () => window.confirm('确认两端数字一致，并长期授权完整 DSH Web？') && send('approve', { id: device.id })),
          button(device.approved ? '删除设备' : '拒绝', () => {
            if (!device.approved || window.confirm('删除设备会断开它的所有线路，确定删除？')) void send('revoke', { id: device.id })
          }))), group.feedback)
    }

    function RemoteSettings() {
      const [data, setData] = useState(null)
      const [error, setError] = useState('')
      const lan = useGroup('lan', data, setData)
      const relay = useGroup('relay', data, setData)
      useEffect(() => {
        let done = false, timer
        async function poll() {
          const a = lan.sequence.current, b = relay.sequence.current
          try {
            const result = await request({ action: 'status' })
            if (done) return
            setData(previous => {
              if (!previous || result.scope !== previous.scope) return result
              // 轮询期间发生的修改仅使对应组的旧响应失效。
              const next = a.pending || a !== lan.sequence.current ? { ...previous } : { ...result }
              if (b.pending || b !== relay.sequence.current) next.relay = previous.relay
              else if (result.relay) {
                const invite = previous.relay?.invite
                const keep = invite && previous.relay.revision === result.relay.revision && result.relay.enabled &&
                  (!invite.expires || invite.expires === result.relay.invitationExpires)
                next.relay = { ...result.relay, invite: keep ? invite : undefined }
              }
              return next
            })
            setError('')
          } catch (cause) {
            if (done) return
            setError(cause.message)
            if (cause.denied) { setData(null); return }
          }
          if (!done) timer = setTimeout(poll, 3000)
        }
        void poll()
        return () => { done = true; clearTimeout(timer) }
      }, [])
      return h('section', { style: { overflowWrap: 'anywhere', lineHeight: 1.65, maxWidth: 700 } },
        h('h2', null, '远程访问'), error && h('p', { role: 'alert' }, error),
        !data && !error && h('p', { role: 'status' }, '正在读取主机状态…'),
        data?.scope === 'admin' && h('div', null,
          h('div', { style: row }, '本机 / SSH 隧道', h('code', null, data.localOrigin), data.localEnabled ? '已开启' : '未就绪'),
          data.localNotice && h('p', { role: 'alert' }, data.localNotice),
          h('div', { style: row }, 'DSH 回源', h('code', null, data.upstream)),
          !data.supported && h('p', { role: 'alert' }, `宿主缺少 ${data.missing.join('、')}，远程访问保持关闭。`)),
        data && lanPanel(lan, data), data?.relay && relayPanel(relay, data))
    }
    return { inject: ['slots'], apply(ctx) {
      ctx.slots.inject('settings.section', () => ctx.slots.register({ name: 'settings.section', id: 'dsh-remote', order: 80, label: '远程访问' }, RemoteSettings))
    } }
  },
})
