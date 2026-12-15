import { randomUUID } from 'node:crypto'
import qrcode from 'qrcode-generator'
import { Devices } from './devices.js'
import { deviceStore, recordStore, startupStore } from './store.js'
import { prepareEntries } from './settings.js'
import { DirectConfigError } from './direct.js'
import { requiresWebTls, startGateway, LOCAL_ADMIN_ORIGIN } from './gateway.js'
import { lanOptions, localInterfaces, selectBindings } from './network.js'

export function reply(body, status = 200) {
  return Response.json(body, { status, headers: { 'cache-control': 'no-store' } })
}

function invitation(devices, entry) {
  const link = `${entry}/#pair=${devices.open(entry)}`
  const qr = qrcode(0, 'M')
  qr.addData(link)
  qr.make()
  return { link, image: qr.createDataURL(5), expires: devices.invitationExpires }
}

export function createRemote(base, getUpstream, createPeer, { openLocal, writable = true } = {}) {
  const fixed = Boolean(base.lan || base.proxy || base.relay)
  let config = base, configured = false, preferences, settings, revision
  let devices, startup, storageError
  let active, starting, localActive, localStarting, saved, remoteGeneration = 0, localGeneration = 0
  let notice = '', localNotice = '', stopFailed = false

  // 先检查新配置所需的存储，写入成功后再一次性切换。保存本身不创建监听或连接中继。
  function configure(next, fields, id, persist = false) {
    const ready = Boolean(next.deviceFile && (next.lan || next.proxy || next.relay) && (!requiresWebTls(next) || next.tls))
    const nextStartup = ready ? startupStore(next, id) : undefined
    const store = next.relay && next.deviceFile ? deviceStore(next.deviceFile) : undefined
    const nextDevices = new Devices(createPeer, Date.now, store)
    let bindings, warning = ''
    try { bindings = nextStartup?.load() } catch {
      warning = '启动记录不可用或入口配置已变化，请检查配置后重新开启。'
    }
    if (persist) preferences.save({ version: 1, revision: id, settings: fields })
    config = next
    configured = ready
    settings = fields
    revision = id
    devices = nextDevices
    startup = nextStartup
    saved = persist ? undefined : bindings
    notice = warning
    if (persist) notice = ready ? '入口配置已保存，请核对后手动开启。' : '已保存，远程入口保持关闭。'
  }

  try {
    if (!fixed && base.deviceFile) preferences = recordStore(`${base.deviceFile}.settings.json`)
    const record = preferences?.load()
    if (record === undefined) configure(base, fixed ? undefined : {}, fixed ? undefined : randomUUID())
    else {
      if (record?.version !== 1 || typeof record.revision !== 'string' || !record.revision) throw new Error('入口配置格式错误')
      const prepared = prepareEntries(base, record.settings)
      configure(prepared.config, prepared.settings, record.revision)
    }
  } catch {
    storageError = '无法读取入口配置或设备记录。请检查 deviceFile 的绝对路径、文件权限和格式，修复后重新加载插件。'
  }

  function stopRemote() {
    remoteGeneration++
    active?.close()
    active = undefined
    devices?.clear()
  }

  function stopLocal() {
    localGeneration++
    localActive?.close()
    localActive = undefined
  }

  function stop() {
    stopRemote()
    stopLocal()
  }

  async function startLocal(upstream) {
    const current = localGeneration
    let gateway
    try {
      gateway = await openLocal(upstream)
      if (current !== localGeneration || getUpstream().origin !== upstream.origin) {
        gateway.close()
        return
      }
      localActive = gateway
      localNotice = ''
    } catch (error) {
      gateway?.close()
      if (current !== localGeneration) return
      localNotice = error.code === 'EADDRINUSE'
        ? '本机隧道管理入口 127.0.0.1:3180 无法监听，请检查端口占用或 DSH 回源端口。'
        : '本机隧道管理入口启动失败，请检查 DSH 回源地址和监听配置。'
    }
  }

  function disable() {
    saved = undefined
    stopRemote()
    try {
      startup?.save()
      stopFailed = false
      notice = ''
    } catch {
      stopFailed = true
      notice = '入口已关闭，但关闭状态未保存，重启后可能重新开放。请检查目录权限和其他实例后再次关闭。'
      return false
    }
    return true
  }

  function reportBindings(gateway) {
    const pending = gateway.pendingBindings
    notice = pending.length ? `等待恢复 ${pending.map(row => row.host).join('、')}，请检查组网连接和端口占用。` : ''
  }

  async function start(upstream, selected, remember) {
    // 共用端口时只能向当前回源的管理监听注册反代，不能再抢占同一端口。
    if (openLocal && config.proxy && (config.proxy.port ?? 3180) === 3180 && localActive?.upstream !== upstream.origin) {
      notice = localNotice || '请等待本机管理入口就绪后再开启同机反代。'
      return false
    }
    const current = remoteGeneration
    let gateway
    try {
      starting = startGateway(config, upstream, devices, { requested: selected, restoring: !remember, localGateway: localActive })
      gateway = await starting
      if (current !== remoteGeneration || getUpstream().origin !== upstream.origin) {
        gateway.close()
        devices.clear()
        return false
      }
      reportBindings(gateway)
      if (!gateway.origins.length) {
        gateway.close()
        return false
      }
      if (remember) {
        startup.save(gateway.bindings)
        saved = gateway.bindings
        stopFailed = false
      }
      active = gateway
      return true
    } catch (error) {
      gateway?.close()
      devices.clear()
      if (current !== remoteGeneration) return false
      if (error instanceof DirectConfigError) notice = error.message
      else if (error.code === 'EADDRINUSE') notice = '所选 IP 的入口端口已占用，请检查 lan.port 或 proxy.port。'
      else notice = '启动失败，请检查网卡、入口配置、证书和数据目录权限。'
      return false
    } finally { starting = undefined }
  }

  async function restore(missing) {
    if (missing.length || localStarting) return
    let upstream
    try { upstream = getUpstream() } catch {
      localNotice = '等待 DSH Web 提供有效的本机地址和端口。'
      return
    }
    if (openLocal && !localActive) {
      const current = remoteGeneration
      localStarting = startLocal(upstream).finally(() => { localStarting = undefined })
      await localStarting
      if (current !== remoteGeneration) return
    }
    if (storageError || !saved || starting) return
    if (active) {
      if (!active.pendingBindings.length) return
      const gateway = active
      try {
        starting = gateway.restoreBindings()
        await starting
        if (gateway === active) reportBindings(gateway)
      } catch {
        if (gateway === active) notice = '部分组网入口暂时无法恢复，请检查网卡和监听配置。'
      } finally { starting = undefined }
      return
    }
    await start(upstream, saved, false)
  }

  function sweep() {
    devices?.sweep()
    if (!localActive && !active) return
    let upstream
    try { upstream = getUpstream() } catch {
      stopRemote()
      stopLocal()
      notice = '无法确认 DSH 地址，远程入口已关闭。'
      localNotice = '无法确认 DSH 地址，本机隧道入口已关闭。'
      return
    }
    if (localActive && localActive.upstream !== upstream.origin) {
      stopLocal()
      localNotice = 'DSH 回源地址已变化，正在等待本机隧道入口恢复。'
    }
    if (!active) return
    try {
      if (upstream.origin !== active.upstream) throw new Error('回源地址已更改')
      if (!config.lan) return
      const lost = active.checkBindings(localInterfaces())
      if (lost.length) {
        reportBindings(active)
        if (!active.origins.length) stopRemote()
      }
    } catch {
      stopRemote()
      notice = '无法确认 DSH 地址或网卡状态，远程访问已关闭。'
    }
  }

  async function manage(body, upstream, missing) {
    const { action, id, hosts, interfaces } = body ?? {}
    if (action === 'start' && localStarting) {
      const current = remoteGeneration
      await localStarting
      if (current !== remoteGeneration) return reply({ error: '启动已取消。' }, 409)
    }
    if (action !== 'status' && action !== 'stop') {
      if (storageError) return reply({ error: storageError }, 409)
      if (starting) return reply({ error: '正在启动，请稍后重试' }, 409)
    }
    if (action === 'configure' || (action === 'start' && configured)) {
      if (body.revision !== revision) return reply({ error: '入口配置已变更，请刷新后重新核对。' }, 409)
    }
    const editable = Boolean(preferences && writable && !storageError)
    if (action === 'configure') {
      if (!editable) return reply({ error: '入口由宿主配置管理或当前 profile 不可写。' }, 409)
      if (active || saved || stopFailed) return reply({ error: '请先关闭远程访问或取消自动恢复，再保存配置。' }, 409)
      try {
        const prepared = prepareEntries(base, body.settings)
        configure(prepared.config, prepared.settings, randomUUID(), true)
      } catch (error) {
        if (error instanceof DirectConfigError) return reply({ error: error.message }, 400)
        return reply({ error: '未能保存入口，请检查数据目录权限、设备记录或其他运行实例。' }, 500)
      }
    }
    let lan, lanError, localIps, invite, enrollment
    if (!active || action === 'stop') {
      if (editable) localIps = localInterfaces()
      if (config.lan) {
        try {
          lan = lanOptions(config.lan, localIps, Boolean(config.tls))
          // 旧表单只保存了来源限制，无法还原上次选择时由用户重新勾选。
          if (!lan.fixed) lan.selected = startup?.selection ?? (fixed ? undefined : [])
        } catch (error) {
          lanError = error.code ? '无法读取本机地址，请检查网卡或 lan.origin。' : error.message
        }
      }
    }
    switch (action) {
      case 'status':
      case 'configure': break
      case 'start': {
        if (active) break
        if (!configured) return reply({ error: '请先保存入口配置，使用 HTTPS 时需指定证书。' }, 400)
        if (missing.length) return reply({ error: `宿主缺少 ${missing.join('、')}` }, 409)
        if (lanError) return reply({ error: lanError }, 400)
        let selected
        if (lan) {
          try { selected = selectBindings(lan, hosts, interfaces) } catch (error) {
            return reply({ error: error.message }, 400)
          }
        }
        if (!await start(upstream, selected, true)) return reply({ error: notice || '启动已取消或回源已变更。' }, 409)
        break
      }
      case 'stop':
        if (!disable()) return reply({ error: notice }, 500)
        break
      case 'enroll':
        try { enrollment = active?.enroll(id) } catch { return reply({ error: '节点已就绪或已停止。' }, 409) }
        if (!enrollment) return reply({ error: '请先开启并选择可登记的中继。' }, 409)
        break
      case 'open':
        if (!active?.relayEntry || active.relayEntry !== id) return reply({ error: '仅已开启的 Relay 入口支持浏览器配对。' }, 409)
        invite = invitation(devices, id)
        break
      case 'approve':
      case 'revoke':
        try {
          if (action === 'approve') {
            if (!active?.relayEntry || !devices.approve(id)) return reply({ error: '申请已过期或不可用' }, 409)
          } else devices.revoke(id)
        } catch {
          if (action === 'revoke') {
            disable()
            return reply({ error: `删除未保存，远程入口已关闭。请检查设备文件权限和其他运行实例，重新删除设备后再开启。${notice}` }, 500)
          }
          return reply({ error: '未能批准设备，请检查设备文件权限和其他运行实例。' }, 500)
        }
        break
      default: return reply({ error: '未知操作' }, 400)
    }
    return reply({ enabled: Boolean(active), configured, supported: !missing.length, missing, upstream: upstream.origin,
      restorePending: Boolean(saved && !active), stopFailed, starting: Boolean(starting), relayEntry: active?.relayEntry, proxy: active?.proxy,
      localOrigin: LOCAL_ADMIN_ORIGIN, localEnabled: Boolean(localActive), localNotice,
      fixed, editable, settings, revision, localIps, hasDeviceFile: Boolean(base.deviceFile), hasTls: Boolean(base.tls),
      storageError, lan, lanError, notice, bindings: active?.bindings ?? [], origins: active?.origins ?? [], nodes: active?.nodes ?? [],
      remaining: devices?.remaining ?? 0, invitationExpires: devices?.invitationExpires ?? 0, devices: devices?.list() ?? [], invite, enrollment })
  }
  return { manage, stop, sweep, restore, get starting() { return starting }, get localStarting() { return localStarting },
    authenticate(headers) { if (active) return devices.authenticate(headers) },
  }
}
