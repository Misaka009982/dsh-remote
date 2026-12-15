window.__ModuleLoader__.load({
  id: 'dsh-remote',
  factory(require) {
    const { createElement: h, useState, useEffect, useRef } = require('react')
    const row = { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 10, paddingBlock: 8 }
    const sameIp = (a, b) => a.host === b.host && a.name === b.name
    function RemoteSettings() {
      const [data, setData] = useState(null)
      const [error, setError] = useState('')
      const [pending, setPending] = useState('')
      const busy = Boolean(pending)
      const [draft, setDraft] = useState(null)
      const [selected, setSelected] = useState(null)
      const run = useRef(0)
      const fields = draft?.settings ?? data?.settings ?? {}
      const localIps = data?.localIps ?? []
      const lan = !data?.enabled && data?.lan
      const choices = lan?.choices ?? []
      const chosen = lan?.fixed ? choices : choices.filter(item => selected?.some(saved => sameIp(saved, item)))
      const hosts = chosen.map(item => item.host)
      const picked = fields.lanBindings ?? (data?.configured && !lan ? [] : selected ?? [])
      const missingIps = picked.filter(item => !localIps.some(row => sameIp(row, item)))
      const firstSelection = !data?.configured && picked.length > 0
      const https = Boolean(data?.hasTls || fields.lanHttps || fields.lanOrigin?.trim())
      function changeField(key, value) {
        setDraft(previous => ({ revision: previous?.revision ?? data.revision,
          settings: { ...(previous?.settings ?? data.settings), [key]: value } }))
      }
      function toggle(item, checked) {
        const list = data.editable ? picked : chosen
        const next = checked ? [...list, item] : list.filter(row => !sameIp(row, item))
        if (data.editable) changeField('lanBindings', next)
        else setSelected(next)
      }
      function formSettings() {
        if (!data.localIps) return fields
        return { ...fields, lanBindings: picked.map(({ name, host }) => ({ name, host })) }
      }
      async function load(action = 'status', id) {
        const seq = ++run.current
        if (action !== 'status') {
          setPending(action)
          setError('')
        }
        try {
          const res = await fetch('/api/dsh-remote', { method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ action, id, hosts: action === 'start' && lan ? hosts : undefined,
              revision: action === 'configure' ? draft?.revision ?? data.revision : action === 'start' ? data.revision : undefined,
              settings: action === 'configure' ? formSettings() : undefined,
              interfaces: action === 'start' && lan ? chosen.map(item => item.name) : undefined }), signal: AbortSignal.timeout(10_000) })
          if (res.status === 401 || res.status === 403) {
            if (seq === run.current) {
              setData(null)
              setDraft(null)
              setError('请从已登录的 DSH 本机页面、SSH 隧道或指定的 HTTPS 管理站点操作。')
            }
            return false
          }
          if (res.status === 404) throw new Error('管理接口不可用，请检查插件加载状态和 connection.fetch.register。')
          const result = await res.json()
          if (seq !== run.current) return
          if (!res.ok) throw new Error(result.error || '请求被拒绝')
          if (action === 'configure') setDraft(null)
          // 只按首份列表预选，轮询不追加网卡。保存过的表单直接使用原选择。
          if (result.enabled) setSelected(null)
          else {
            const available = result.lan?.choices ?? (result.configured ? [] : result.localIps ?? [])
            setSelected(previous => {
              const initial = action === 'configure' || previous === null
              const selection = initial ? result.lan?.selected ?? available : previous
              const kept = selection.filter(saved => available.some(item => sameIp(item, saved)))
              return kept.length === selection.length ? selection : kept
            })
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
        } finally { if (action !== 'status') setPending('') }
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
        if (action === 'discard') { setDraft(null); setError(''); return }
        void load(action, id)
      }, style: { cursor: busy ? 'wait' : disabled ? 'not-allowed' : 'pointer', opacity: disabled ? 0.55 : 1,
        padding: '6px 12px', borderRadius: 8, border: '1px solid currentColor', color: 'inherit', background: 'transparent' } }, text)
      const stale = draft && draft.revision !== data?.revision
      const field = (label, key, placeholder, multiline = false) => h('label', { style: row }, label,
        h(multiline ? 'textarea' : 'input', { value: fields[key] ?? '', placeholder, maxLength: 4096,
          rows: multiline ? 2 : undefined, autoComplete: 'off', spellCheck: false,
          style: { flex: '1 1 19rem', minWidth: 0, maxWidth: '100%', font: 'inherit', padding: 6 },
          onChange: event => changeField(key, event.target.value) }))
      const ipOption = (item, offline = false) => {
        const checked = data.editable ? picked.some(row => sameIp(row, item)) : hosts.includes(item.host)
        const ipv6 = item.host.includes(':')
        return h('label', { key: `${item.name}/${item.host}`, style: row },
          h('input', { type: 'checkbox', checked, disabled: busy || (!data.editable && lan.fixed),
            onChange: event => toggle(item, event.target.checked) }),
          h('strong', null, item.name),
          !data.editable || fields.lanOrigin?.trim() ? h('code', null, item.host) :
            h('code', null, https ? 'https://' : 'http://', ipv6 ? '[' : '', item.host, ipv6 ? ']' : '', ':3180'),
          !data.editable && h('span', null, item.origin), offline && h('small', null, '未检测到，请检查网卡或取消勾选'))
      }
      const copyField = (label, value) => h('label', { style: row }, label,
        h('input', { readOnly: true, value, onFocus: event => event.target.select(), style: { minWidth: 0, flex: '1 1 18rem', fontFamily: 'monospace' } }))
      let hint
      if (!data) hint = error ? '' : '正在读取主机状态…'
      else if (!data.supported) hint = `宿主缺少 ${data.missing.join('、')}，远程访问保持关闭。`
      else if (data.storageError) hint = data.storageError
      else if (stale) hint = '另一个页面已修改配置。请放弃本页修改并核对新配置。'
      else if (draft) hint = '有未保存的修改。请先保存或放弃修改。'
      else if (!data.hasDeviceFile) hint = '无法确定当前 profile 的数据目录。请在 dsh-remote 配置中指定 deviceFile 绝对路径。'
      else if (!data.configured && data.fixed) hint = '请检查 cordis.patch.yml 中的入口和 HTTPS 配置。'
      else if (firstSelection) hint = '已预选内网地址。请核对后保存，再手动开启远程访问。'
      else if (!data.configured) hint = data.editable ? '仅使用本机或 SSH 隧道可跳过配置。' : '当前 profile 不支持保存入口配置。'
      else if (missingIps.length && !data.enabled && data.editable) hint = '上次选择的网卡已离线或变更，请核对本机 IP。'
      else if (data.lanError) hint = data.lanError
      else if (lan && !choices.length) hint = '没有可用的本机地址，请检查组网连接。'
      else if (lan && !hosts.length) hint = '请至少勾选一个要开放的本机 IP。'
      const { invite, enrollment } = data ?? {}
      return h('section', { style: { overflowWrap: 'anywhere', lineHeight: 1.65, maxWidth: 700 } },
        h('h2', null, '远程访问'),
        !data && h('p', { role: error ? 'alert' : 'status' }, error || hint),
        data && h('div', null,
          h('div', { style: row }, '本机 / SSH 隧道', h('code', null, data.localOrigin), data.localEnabled ? '已开启' : '未就绪'),
          data.localNotice && h('p', { role: 'status' }, data.localNotice),
          h('div', { style: row }, 'DSH 回源', h('code', null, data.upstream)),
          h('p', null, '本机入口沿用 DSH 登录。关闭远程访问会保留本机入口。'),
          h('h3', null, '远程入口', data.enabled ? ' · 已开启' : ' · 已关闭'),
          h('p', null, '仅手动开启过的入口会在重启时恢复。验证通过后可使用完整 DSH Web，只有 Relay 需要批准新浏览器。'),
          data.fixed && h('p', null, '入口由 cordis.patch.yml 管理。修改文件后请重新加载插件。'),
          data.editable && !data.enabled && !data.restorePending && !data.stopFailed && h('fieldset', {
            disabled: busy || data.starting, style: { minWidth: 0, padding: 12, border: '1px solid currentColor', borderRadius: 8 } },
            h('legend', null, '本机内网 IP · 可多选'),
            h('p', null, '开启后，能连到所选地址的内网设备默认可免输 Token 使用完整 DSH Web。只用反代或 Relay 时，请取消全部勾选。'),
            ...localIps.map(item => ipOption(item)),
            ...missingIps.map(item => ipOption(item, true)),
            h('details', { open: !localIps.length || Boolean(fields.manualIps) },
              h('summary', null, localIps.length ? '没找到目标 IP？手动补填' : '未检测到内网 IP，请手动填写'),
              field('补充本机 IP', 'manualIps', '只填 IP，多个地址用逗号分隔'),
              h('small', null, '需能在 DSH 所在环境绑定。容器可能无法使用宿主机的地址。')),
            h('small', null, https ? '当前使用 HTTPS。' : 'HTTP 无需证书，流量未加密。请仅在可信网络中使用。'),
            h('details', { open: Boolean(fields.allowIps || fields.lanOrigin || fields.lanHttps) },
              h('summary', null, '内网高级设置'),
              field('限制客户端 IP（可选）', 'allowIps', '留空允许内网来源，多个地址用逗号分隔'),
              h('label', { style: row }, h('input', { type: 'checkbox', checked: https,
                disabled: data.hasTls || Boolean(fields.lanOrigin?.trim()),
                onChange: event => changeField('lanHttps', event.target.checked) }), '使用 HTTPS'),
              field('组网域名（可选）', 'lanOrigin', 'https://pc.example.org:3180'),
              https && h('small', null, data.hasTls ? '使用宿主配置的证书。' :
                'HTTPS 需要设备文件目录下的 certs/web-chain.pem 和 certs/web-key.pem。纯 IP 可取消 HTTPS。')),
            h('details', { open: Boolean(fields.proxyOrigin || fields.relayOrigins || fields.pagesOrigin) },
              h('summary', null, '同机反代与 Relay（可选）'),
              field('同机反代', 'proxyOrigin', 'https://web.example.org'),
              h('small', null, '反代需验证整个站点的账号，包括 API 和 WebSocket。回源地址为 127.0.0.1:3180。'),
              field('Relay 节点', 'relayOrigins', '可粘贴 RELAY_ORIGINS，支持逗号、换行或 JSON 数组', true),
              field('Pages 入口', 'pagesOrigin', '多个节点时必填'),
              h('small', null, '请将反代、Relay 和内网 HTTPS 入口的浏览器访问地址加入 DSH 的 trustedHosts。')),
            h('div', { style: row }, button(pending === 'configure' ? '正在保存…' : '保存入口配置', 'configure', undefined, (!draft && !firstSelection) || Boolean(stale)),
              draft && button('放弃修改', 'discard'))),
          data.notice && !draft && data.notice !== error && h('p', { role: 'status' }, data.notice),
          lan && !data.editable && h('fieldset', { style: { minWidth: 0, padding: 12, border: '1px solid currentColor', borderRadius: 8 } },
            h('legend', null, lan.fixed ? '配置指定的内网入口' : '选择要开放的内网入口，可多选'),
            ...choices.map(item => ipOption(item))),
          error && h('p', { role: 'alert' }, error),
          hint && h('p', { role: 'status' }, hint),
          h('div', { style: row }, data.enabled ? button('关闭远程访问', 'stop') :
            data.configured && button(pending === 'start' || data.starting ? '正在启动…' : '开启远程访问', 'start', undefined, Boolean(hint || data.starting)),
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
