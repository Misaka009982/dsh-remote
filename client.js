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
        setError('')
        setDraft(previous => ({ revision: current.revision, ...previous, ...changes }))
      }
      function discard() { setDraft(null); setError(''); setSaved('') }
      function applyResult(result) {
        setData(previous => {
          if (!previous || previous.scope !== result.scope) return previous
          return group === 'lan' ? { ...result, relay: previous.relay } : { ...previous, relay: result.relay }
        })
        setDraft(null)
      }
      async function send(action, values = {}) {
        if (sequence.current.pending || stale) return
        const saveAndStart = group === 'lan' && action === 'saveAndStart'
        const first = saveAndStart ? 'configure' : action
        sequence.current = { pending: true }
        setPending(first)
        setSaved('')
        setError('')
        let configured = false
        try {
          const result = await request({ action: first, group, revision: draft?.revision ?? current.revision, ...values })
          applyResult(result)
          if (saveAndStart) {
            // 两次请求共用一次操作锁，其他页面在中途修改配置时由服务端拒绝过期版本。
            configured = true
            setPending('start')
            applyResult(await request({ action: 'start', group, revision: result.lan.revision }))
          }
          if (action === 'entries') setSaved(values.confirmDisconnect ? '已保存，当前入口已关闭。' : '入口名单已生效。')
        } catch (cause) { setError(configured ? `内网配置已保存，启动未完成。${cause.message}` : cause.message) }
        finally { sequence.current = { pending: false }; setPending('') }
      }
      const feedback = current && h('div', null,
        current.fixed && h('p', null, '本组配置由 cordis.patch.yml 管理。'),
        !current.editable && !current.fixed && !current.storageError && h('p', null, '当前配置只读。'),
        current.storageError && h('p', { role: 'alert' }, current.storageError),
        current.notice && !draft && !pending && !error && h('p', { role: 'status' }, current.notice),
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

    const blockedNotice = '客户端来源名单未包含 127.0.0.1，EasyTier 通过此地址转发时仍会被拒绝。'
    function listBlocksLoopback(allowIps) {
      const sources = list(allowIps ?? '')
      return sources.length > 0 && !sources.includes('127.0.0.1') && !sources.includes('::ffff:127.0.0.1')
    }

    function forwardingWarning(allowIps, blocked = listBlocksLoopback(allowIps)) {
      const scope = allowIps?.trim() ? '仍按客户端来源名单限制直连，公网来源仍被拒绝。' : '公网来源也能访问获准入口的 DSH 登录页。'
      if (blocked) return `关闭旧版来源限制后，${scope}${blockedNotice}`
      return `本机转发支持 127.0.0.1 和 198.18.0.0/15。其他本机进程也能使用回环地址。${scope}`
    }

    function forwardingControls(group, fields, canConfigure, change) {
      const { current, draft, pending, stale, send } = group
      const policy = current.forwarding
      const legacy = policy ? !policy.enabled : fields.legacySources
      const blocked = policy?.blockedByList ?? listBlocksLoopback(fields.allowIps)
      const canToggle = current.enabled && current.editable && !current.stopFailed && policy && (legacy || policy.canDisable)
      function toggle() {
        if (draft || !canToggle) return
        const message = legacy ? `${forwardingWarning(fields.allowIps, blocked)}\n保留现有入口名单，立即关闭旧版来源限制？` :
          '恢复旧版来源限制会断开回环转发、198.18.0.0/15 和公网来源的连接。本机管理和同机反代保持可用。确定停用本机转发？'
        if (window.confirm(message)) void send('forwarding', { enabled: legacy })
      }
      return h('div', null,
        h('div', { style: row },
          legacy && '旧版来源限制会拦截 EasyTier 的本机转发。',
          policy?.loopback && '本机转发已开启，允许回环来源 127.0.0.1。',
          canToggle && button(pending === 'forwarding' ? '正在更新…' : legacy ? '允许 EasyTier 本机转发' : '停用本机转发',
            toggle, draft || current.starting || pending),
          canConfigure && legacy && button('允许 EasyTier 本机转发', () => change({ legacySources: false }), stale)),
        canToggle && draft?.kind === 'entries' && !stale && h('small', { role: 'status' }, '请先保存或放弃入口名单修改，再切换本机转发。'),
        blocked && h('p', { role: 'status' }, blockedNotice),
        policy && !policy.canDisable && current.editable && h('small', null, '当前客户端名单含转发地址，停用本机转发前请先调整名单。'),
        canConfigure && fields.allowIps?.trim() && fields.entryIps !== undefined &&
          button('仅限制入口 IP', () => change({ allowIps: '', legacySources: false }), stale))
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
      function configure(startAfterSave) {
        const warnings = []
        if (all && !current.wildcard) warnings.push('将改为 HTTP 并监听全部 IPv4 接口，包括公网。')
        if (all && current.entryIps && fields.entryIps === undefined) warnings.push('将允许全部公网和内网入口 IP。')
        const clearingSources = current.settings?.allowIps && !fields.allowIps?.trim()
        if (clearingSources) warnings.push('将清空已保存的客户端来源名单。')
        if (all && (clearingSources || fields.legacySources === false)) {
          warnings.push(fields.legacySources ? '保留旧版来源限制，回环转发和公网来源仍被拒绝。' : forwardingWarning(fields.allowIps))
        }
        if (warnings.length && !window.confirm([...warnings, startAfterSave ? '确定保存并开启内网直连？' : '确定保存？'].join('\n'))) return
        const settings = all ? { ...fields } : { ...fields, lanBindings: selected }
        if (all && current.configured && fields.entryIps === undefined) settings.allEntries = true
        void send(startAfterSave ? 'saveAndStart' : 'configure', { settings })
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
      const saveAndStart = canConfigure && configuring && all
      return h('fieldset', { style: panel, disabled: Boolean(pending) },
        h('legend', null, '内网 IP 组网 · ', current.enabled ? '已开启' : current.restorePending ? '等待恢复' : '已关闭'),
        configuring && off && !pending && h('p', { role: 'status' }, '修改尚未保存，内网直连仍处于关闭状态。'),
        current.currentIp && h('div', { style: row }, '当前入口 IP', h('code', null, current.currentIp)),
        current.wildcard && h('div', { style: row }, current.enabled ? '监听地址' : '配置地址', h('code', null, `0.0.0.0:${current.port}`)),
        ...((current.bindings ?? []).map(item => h('div', { key: item.host, style: row }, item.name, h('code', null, item.origin)))),
        all && h('p', null, '通配监听覆盖公网和内网。公网访问沿用 DSH 登录。允许的内网设备可免 Token 使用完整 DSH Web 并修改入口名单。HTTP 未加密。'),
        all && admin && forwardingControls(group, fields, canConfigure, change),
        all && entryEditor(group, fields, canConfigure ? change : changes => edit({ kind: 'entries', fields: { ...fields, ...changes } }), canConfigure),
        admin && !configuring && current.lanError && h('p', { role: 'alert' }, current.lanError),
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
          h('details', null,
            h('summary', null, '客户端来源限制（可选）'),
            h('p', null, '只在需要限定访问设备时填写手机或电脑的来源 IP。服务器地址填在上方的入口名单。'),
            all && option('保留旧版来源范围（排除回环转发与 198.18.0.0/15）', Boolean(fields.legacySources),
              legacySources => change({ legacySources })),
            textField('允许访问的客户端来源 IP（可选）', fields.allowIps, allowIps => change({ allowIps }), '无需限制时留空，多个地址用逗号分隔')),
          textField('同机反代', fields.proxyOrigin, proxyOn ? undefined : proxyOrigin => change({ proxyOrigin }), 'https://web.example.org'),
          h('p', null, '反代需验证网页、API 和 WebSocket。修改反代域名前请先关闭同机反代。')),
        admin && off && !current.editable && choices && !choices.fixed && h('div', null, ...choices.choices.map(item => choose(item, false))),
        admin && needSelection && !all && off && h('p', null, '请至少勾选一个本机 IP。'),
        admin && h('div', { style: row },
          canConfigure && configuring && button(pending === 'configure' ? '正在保存…' : '保存内网配置', () => configure(false), stale || pending),
          saveAndStart && button('保存并开启内网直连', () => configure(true), !data.supported || current.starting || stale || pending),
          !off ? button('关闭内网直连', () => send('stop'), draft) : !saveAndStart && current.configured && !current.stopFailed &&
            button(pending === 'start' ? '正在启动…' : '开启内网直连', start,
              !data.supported || pending || current.starting || current.lanError || needSelection || stale || (draft && draft.kind !== 'selection')),
          current.stopFailed && button('重新保存关闭状态', () => send(current.failedProxy ? 'stopProxy' : 'stop')),
          current.proxyOrigin && h('code', null, current.proxyOrigin),
          current.proxyOrigin && button(proxyOn ? '关闭同机反代' : '开启同机反代', () => send(proxyOn ? 'stopProxy' : 'startProxy'), draft || current.starting || !data.supported)),
        current.proxyNotice && h('p', { role: 'status' }, current.proxyNotice),
        admin && !off && h('small', null, '更改监听方式、客户端名单或反代配置前请先关闭内网直连。'),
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
