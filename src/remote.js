import qrcode from 'qrcode-generator'
import { Devices } from './devices.js'
import { deviceStore, startupStore } from './store.js'
import { DirectConfigError } from './direct.js'
import { requiresWebTls, startGateway } from './gateway.js'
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

export function createRemote(config, getUpstream, createPeer) {
  const configured = Boolean(config.deviceFile && (config.lan || config.proxy || config.relay) && (!requiresWebTls(config) || config.tls))
  let devices, startup, storageError
  let active, starting, saved, generation = 0, notice = '', stopFailed = false
  try {
    if (configured) startup = startupStore(config)
    const store = config.relay && config.deviceFile ? deviceStore(config.deviceFile) : undefined
    devices = new Devices(createPeer, Date.now, store)
  } catch {
    storageError = '无法读取设备记录或初始化存储。请检查 deviceFile 的绝对路径、权限和文件格式，修复后重新加载插件。'
  }
  try { saved = startup?.load() } catch {
    notice = '启动记录不可用或入口配置已变化，请检查配置后重新开启。'
  }

  // 宿主卸载和暂时离线只释放运行时资源，手动关闭才清除自动恢复意图。
  function stop() {
    generation++
    active?.close()
    active = undefined
    devices?.clear()
  }

  function disable() {
    saved = undefined
    stop()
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
    const current = generation
    let gateway
    try {
      starting = startGateway(config, upstream, devices, { requested: selected, restoring: !remember })
      gateway = await starting
      if (current !== generation || getUpstream().origin !== upstream.origin) {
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
      if (current !== generation) return false
      if (error instanceof DirectConfigError) notice = error.message
      else if (error.code === 'EADDRINUSE') notice = '所选 IP 的入口端口已占用，请检查 lan.port 或 proxy.port。'
      else notice = '启动失败，请检查网卡、入口配置、证书和数据目录权限。'
      return false
    } finally { starting = undefined }
  }

  async function restore(missing) {
    if (storageError || !saved || starting || missing.length) return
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
    let upstream
    try { upstream = getUpstream() } catch {
      notice = '等待 DSH Web 提供有效的本机地址和端口。'
      return
    }
    await start(upstream, saved, false)
  }

  function sweep() {
    devices?.sweep()
    if (!active) return
    try {
      if (getUpstream().origin !== active.upstream) throw new Error('回源地址已更改')
      if (!config.lan) return
      const lost = active.checkBindings(localInterfaces())
      if (lost.length) {
        reportBindings(active)
        if (!active.origins.length) stop()
      }
    } catch {
      stop()
      notice = '无法确认 DSH 地址或网卡状态，远程访问已关闭。'
    }
  }

  async function manage(body, upstream, missing) {
    const { action, id, hosts, interfaces } = body ?? {}
    if (action !== 'status' && action !== 'stop') {
      if (storageError) return reply({ error: storageError }, 409)
      if (starting) return reply({ error: '正在启动，请稍后重试' }, 409)
    }
    let lan, lanError, invite, enrollment
    if (config.lan && (!active || action === 'stop')) {
      try { lan = lanOptions(config.lan) } catch (error) {
        lanError = error.code ? '无法读取本机地址，请检查网卡或 lan.origin。' : error.message
      }
    }
    switch (action) {
      case 'status': break
      case 'start': {
        if (active) break
        if (!configured) return reply({ error: '请先配置设备文件、远程入口和所需的 HTTPS 证书。' }, 400)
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
      storageError, lan, lanError, notice, bindings: active?.bindings ?? [], origins: active?.origins ?? [], nodes: active?.nodes ?? [],
      remaining: devices?.remaining ?? 0, invitationExpires: devices?.invitationExpires ?? 0, devices: devices?.list() ?? [], invite, enrollment })
  }
  return { manage, stop, sweep, restore, get starting() { return starting },
    authenticate(headers) { if (active) return devices.authenticate(headers) },
  }
}
