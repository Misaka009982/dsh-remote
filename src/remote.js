import qrcode from 'qrcode-generator'
import { DirectConfigError, entryIps } from './direct.js'
import { LOCAL_ADMIN_ORIGIN } from './gateway.js'
import { checkSites, loadGroups, saveGroup } from './group-state.js'
import { entryInterfaces, lanOptions, localInterfaces, selectBindings, wildcardLan, wildcardPort } from './network.js'
import { createRuntime } from './runtime.js'
import { prepareGroup } from './settings.js'

export function reply(body, status = 200) {
  return Response.json(body, { status, headers: { 'cache-control': 'no-store' } })
}

const failure = (error, status = 409) => reply({ error }, status)
const conflict = () => failure('本组设置已变化，请刷新后重新核对。')

function invitation(devices, active, confirmOnly) {
  const entry = active.relayEntry
  const path = active.standalone ? '/.well-known/dsh-remote/connect' : '/'
  const params = new URLSearchParams({ host: active.fingerprint })
  if (!confirmOnly) params.set('pair', devices.open(entry))
  const link = `${entry}${path}#${params}`
  const qr = qrcode(0, 'M')
  qr.addData(link)
  qr.make()
  return { link, image: qr.createDataURL(5), expires: confirmOnly ? 0 : devices.invitationExpires }
}

function groupStatus(state, enabled, starting, notice) {
  const { revision, fixed, editable, settings, storageError, stopFailed } = state
  return { revision, fixed, editable, settings, storageError, stopFailed, enabled, starting: Boolean(starting),
    restorePending: state.enabled && !enabled, notice: notice || state.notice }
}

export function createRemote(base, getUpstream, createPeer, { openLocal, writable = true } = {}) {
  const groups = loadGroups(base, writable)
  const { lan, relay } = groups
  const runtime = createRuntime(groups, getUpstream, createPeer, openLocal, manageLan)
  const { local, network, reverse, tunnel } = runtime
  let generation = 0

  function entryStatus(currentIp) {
    const config = lan.config.lan
    const wildcard = wildcardLan(config)
    return { currentIp, wildcard, port: wildcard ? wildcardPort(config) : undefined,
      entryIps: config?.entryIps === undefined ? undefined : entryIps(config.entryIps),
      revision: lan.revision, editable: lan.editable && !lan.stopFailed, enabled: Boolean(runtime.wildcard()) }
  }

  function status(upstream, missing, invite) {
    const active = runtime.lanActive(), relayGateway = tunnel.active
    const bindings = active?.bindings ?? []
    const pending = active?.pendingBindings ?? []
    const online = Boolean(active?.wildcard || bindings.length)
    const localIps = localInterfaces()
    let choices, lanError
    if (lan.config.lan && !wildcardLan(lan.config.lan)) {
      try { choices = lanOptions(lan.config.lan, localIps, Boolean(lan.config.tls)) } catch (error) {
        lanError = error.code ? '请检查组网域名和端口。' : error.message
      }
    }
    const notice = network.error || (pending.length ? `等待网卡恢复：${pending.map(row => row.host).join('、')}` : '')
    const devices = runtime.devices
    return reply({ scope: 'admin', supported: !missing.length, missing, upstream: upstream.origin,
      localOrigin: LOCAL_ADMIN_ORIGIN, localEnabled: Boolean(local.active), localNotice: local.error,
      lan: { ...entryStatus(), ...groupStatus(lan, online, runtime.directTask, notice), configured: Boolean(lan.config.lan),
        localIps, entryOptions: entryInterfaces(), choices, selected: lan.selection, bindings, lanError, hasTls: Boolean(base.tls),
        forwarding: active?.wildcard?.forwarding, failedProxy: lan.stopFailed && lan.failedProxy,
        origins: active?.origins ?? [], proxy: reverse.active?.proxy, proxyOrigin: lan.config.proxy?.origin,
        proxyPending: lan.proxyEnabled && !reverse.active, proxyNotice: reverse.error },
      relay: { ...groupStatus(relay, Boolean(relayGateway), tunnel.task, tunnel.error), configured: Boolean(relay.config.relay),
        relayEntry: relayGateway?.relayEntry, fingerprint: relayGateway?.fingerprint, nodes: relayGateway?.nodes ?? [],
        remaining: devices?.remaining ?? 0, invitationExpires: devices?.invitationExpires ?? 0,
        devices: devices?.list() ?? [], invite } })
  }

  // 只替换已验证并写入成功的规则，保留监听器和同机反代。
  function saveRules(changes, response) {
    const next = prepareGroup(base, 'lan', { ...lan.settings, ...changes })
    saveGroup(lan, next)
    runtime.wildcard()?.update(next.config.lan, response)
  }

  function changeForwarding(body) {
    const policy = runtime.wildcard()
    if (!lan.editable || !lan.enabled || !policy) return failure('请在可编辑的通配监听运行时调整本机转发。')
    if (typeof body.enabled !== 'boolean' || Object.keys(body).some(key => !['action', 'group', 'revision', 'enabled'].includes(key))) {
      return failure('这里只能切换本机转发。', 400)
    }
    if (body.enabled === policy.forwarding.enabled) return
    if (!body.enabled && !policy.forwarding.canDisable) {
      return failure('现有客户端来源名单包含旧版规则不接受的地址，请先关闭内网直连并检查名单。')
    }
    saveRules({ legacySources: !body.enabled })
  }

  function changeEntries(body, currentIp, response) {
    if (body.revision !== lan.revision) return conflict()
    if (!lan.editable || !wildcardLan(lan.config.lan) || lan.stopFailed || lan.switching || runtime.directTask) {
      return failure('当前入口由文件管理、正在切换或不可写。')
    }
    if (Object.keys(body).some(key => !['action', 'group', 'revision', 'entryIps', 'all', 'confirmDisconnect'].includes(key))) {
      return failure('这里只能保存入口 IP。', 400)
    }
    try {
      if (body.all === true && body.entryIps !== undefined) return failure('请选择一种访问范围。', 400)
      const ips = body.all === true ? undefined : entryIps(body.entryIps)
      if (currentIp && ips && !ips.includes(currentIp) && body.confirmDisconnect !== true) {
        return failure('保存后将断开当前入口，请确认保留的访问地址。')
      }
      saveRules({ entryIps: ips }, response)
    } catch (error) {
      if (error instanceof DirectConfigError) return failure(error.message, 400)
      return failure('入口名单未能保存，请检查目录权限或其他实例的修改。', 500)
    }
  }

  // 该入口不会调用宿主管理分派器，也不返回其他组的状态。
  function manageLan(body, currentIp, response) {
    if (body?.action === 'entries' && body.group === 'lan') {
      const error = changeEntries(body, currentIp, response)
      if (error) return error
    } else if (body?.action !== 'status' || (body.group !== undefined && body.group !== 'lan')) {
      return failure('内网仅可查看和修改入口 IP 名单。', 403)
    }
    return reply({ scope: 'lan', lan: entryStatus(currentIp) })
  }

  function configure(state, input) {
    if (!state.editable || state.enabled || state.stopFailed) return failure('请先停用本组入口，并确认配置可写。')
    // 仅提交反代域名时沿用原监听方式和名单。界面切换到仅反代时会明确提交空网卡列表。
    const proxyOnly = state === lan && input && Object.hasOwn(input, 'proxyOrigin') && Object.keys(input).length === 1
    if (proxyOnly) input = { ...lan.settings, proxyOrigin: input.proxyOrigin }
    if (state === lan && lan.config.lan && input?.mode === 'all') {
      const previous = lan.config.lan
      const selected = !wildcardLan(previous)
      // 切换模式时保留原来源限制。用户可以清空文本框或明确选择接受转发来源。
      input = { ...input, allowIps: input.allowIps ?? lan.settings.allowIps,
        legacySources: input.legacySources ?? (selected || previous.legacySources) }
      if (input.allEntries === true) {
        if (input.entryIps !== undefined) return failure('请选择一种访问范围。', 400)
      } else if (input.entryIps === undefined) {
        // 单独修改反代或来源配置时，不能将省略名单解释为解除入口限制。
        const rows = previous.bindings ?? lan.selection
        input.entryIps = selected ? rows.map(row => row.host).filter(host => !host.includes(':')) : previous.entryIps
      }
      delete input.allEntries
    }
    const next = prepareGroup(base, state.group, input)
    if (state === lan) {
      if (lan.proxyEnabled && next.config.proxy?.origin !== lan.config.proxy?.origin) return failure('请先关闭同机反代再修改其站点。')
      checkSites(next.config, relay.config)
    } else {
      checkSites(lan.config, next.config)
      if (next.config.relay) runtime.loadDevices()
    }
    saveGroup(state, { ...next, selection: proxyOnly ? state.selection : [] })
    state.notice = '设置已保存，请核对后手动开启。'
  }

  function release(state, proxy) {
    if (proxy) reverse.close()
    else if (state === lan) runtime.stopLan()
    else runtime.stopRelay()
  }

  async function disable(state, proxy, upstream, missing) {
    const key = proxy ? 'proxyEnabled' : 'enabled'
    state[key] = false
    release(state, proxy)
    try { saveGroup(state, { [key]: false }) } catch {
      state.stopFailed = true
      state.failedProxy = proxy
      state.notice = '当前入口已停止，但关闭状态未保存，重启后可能重新开放。请检查目录权限和其他实例后重试。'
    }
    if (state === lan && !missing.length) {
      const current = generation
      await runtime.directTask
      if (current === generation) await runtime.restoreDirect(upstream)
    }
    if (state.stopFailed) return failure(state.notice, 500)
  }

  async function enable(state, proxy, body, upstream, missing) {
    if (missing.length) return failure(`宿主缺少 ${missing.join('、')}`)
    if (state.stopFailed) return failure(state.notice)
    const key = proxy ? 'proxyEnabled' : 'enabled'
    const config = state.config
    const target = proxy ? config.proxy : state === lan ? config.lan : config.relay
    if (!target) return failure('请先保存该入口的配置。', 400)
    if (proxy && openLocal && (target.port ?? 3180) === 3180 && local.active?.upstream !== upstream.origin) {
      return failure(local.error || '请等待本机管理入口就绪。')
    }
    if (state[key]) return
    checkSites(lan.config, relay.config)
    let selection = state.selection
    if (state === lan && !proxy && !wildcardLan(target)) {
      try {
        const plan = lanOptions(target, localInterfaces(), Boolean(config.tls))
        const selected = selectBindings(plan, body.hosts, body.interfaces)
        selection = selected.map(({ name, host }) => ({ name, host }))
      } catch (error) { return failure(error.code ? '请检查网卡和站点配置。' : error.message, 400) }
    }
    const current = generation
    const previous = state.selection
    state.selection = selection
    state[key] = true
    if (state === lan) await runtime.restoreDirect(upstream, true)
    else await runtime.restoreRelay(upstream)
    if (!state[key] || current !== generation) {
      state[key] = false
      state.selection = previous
      return failure('启动已取消。')
    }
    const opened = proxy ? reverse.active : state === lan ? runtime.lanActive() : tunnel.active
    const error = state === relay ? tunnel.error : (proxy ? reverse.error : network.error) || local.error
    if (opened) {
      try {
        saveGroup(state, { [key]: true, selection })
        return
      } catch { /* 保存失败必须回收刚打开的入口 */ }
    }
    state[key] = false
    state.selection = previous
    release(state, proxy)
    if (state === lan && !proxy) await runtime.restoreDirect(upstream)
    return failure(error || (opened ? '无法保存启动状态，已撤回此次开启。' : '启动失败，请检查端口和回源地址。'))
  }

  async function manage(body, upstream, missing) {
    const { action, id, group } = body ?? {}
    if (action === 'status') return status(upstream, missing)
    if (group !== 'lan' && group !== 'relay') return failure('远程访问已分组，请刷新设置页后分别操作。')
    const state = groups[group]
    if (body.revision !== state.revision) return conflict()
    if (state.storageError) return failure(state.storageError)
    const proxy = action === 'startProxy' || action === 'stopProxy'
    if (proxy && state !== lan) return failure('同机反代属于内网组。', 400)
    const stopping = action === 'stop' || action === 'stopProxy'
    if (state.stopFailed && (!stopping || state.failedProxy !== proxy)) return failure(state.notice)
    if (state === lan && stopping && state.switching && state.switching !== (proxy ? 'proxy' : 'lan')) {
      return failure('本组正在切换，请稍后重试。')
    }
    if (!stopping && (state.switching || (state === lan ? runtime.directTask : tunnel.task))) return failure('本组正在切换，请稍后重试。')
    let result, invite
    try {
      if (action === 'configure') result = configure(state, body.settings)
      else if (action === 'entries' && state === lan) result = changeEntries(body)
      else if (action === 'forwarding' && state === lan) result = changeForwarding(body)
      else if (stopping) result = await disable(state, proxy, upstream, missing)
      else if (action === 'start' || action === 'startProxy') {
        state.switching = proxy ? 'proxy' : group
        try { result = await enable(state, proxy, body, upstream, missing) }
        finally { state.switching = undefined }
      } else if (state !== relay) return failure('未知操作。', 400)
      else if (action === 'open' || action === 'confirmHost') {
        const active = tunnel.active
        if (!active || active.relayEntry !== id || !active.fingerprint) return failure('请先开启对应的 Relay 入口。')
        invite = invitation(runtime.devices, active, action === 'confirmHost')
      } else if (action === 'approve') {
        if (!tunnel.active || !runtime.devices?.approve(id)) return failure('申请已过期或不可用。')
      } else if (action === 'revoke') {
        if (!runtime.devices?.revoke(id)) return failure('设备不存在，请刷新列表。')
      } else return failure('未知操作。', 400)
    } catch (error) {
      if (error instanceof DirectConfigError) return failure(error.message, 400)
      if (action === 'forwarding') return failure('未能保存本机转发设置，请检查目录权限或其他实例的修改。', 500)
      if (action === 'revoke') {
        await disable(relay, false, upstream, missing)
        return failure(`删除未保存，Relay 已停止。修复设备文件后请重新删除。${relay.notice}`, 500)
      }
      return failure('操作未完成，请检查本组配置、数据目录权限和其他实例。', 500)
    }
    return result ?? status(upstream, missing, invite)
  }
  return { manage, restore: runtime.restore, sweep: runtime.sweep, authenticate: runtime.authenticate,
    stop() { generation++; runtime.stop() }, get starting() { return Promise.allSettled(runtime.tasks) } }
}
