import { Devices } from './devices.js'
import { deviceStore } from './store.js'
import { DirectConfigError, wildcardRoute } from './direct.js'
import { localInterfaces, wildcardLan, wildcardPort } from './network.js'
import { startGateway, startLocalGateway } from './gateway.js'

// 每个监听或连接池只接收自己这次启动的结果。卸载和手动停用都能取消迟到的结果。
function service(getUpstream, devices) {
  let active, task, generation = 0, error = ''
  function close(graceful = false) {
    generation++
    active?.close(graceful)
    active = undefined
    devices?.clear()
    error = ''
  }
  function run(upstream, open, fallback) {
    if (task) return task
    const current = generation
    task = (async () => {
      let gateway
      try {
        gateway = await open()
        if (current !== generation || getUpstream().origin !== upstream.origin) {
          gateway?.close()
          return
        }
        if (gateway) active = gateway
        error = ''
      } catch (cause) {
        gateway?.close()
        if (current !== generation) return
        if (cause instanceof DirectConfigError) error = cause.message
        else if (cause.code === 'EADDRINUSE') error = '入口端口占用或与 DSH 回源重复，请检查监听地址和端口。'
        else error = fallback
      }
    })().finally(() => { task = undefined })
    return task
  }
  return { close, run, get active() { return active }, get task() { return task }, get error() { return error } }
}

export function createRuntime(groups, getUpstream, createPeer, openLocal, manageLan) {
  const { lan, relay } = groups
  const direct = new Devices(createPeer), proxy = new Devices(createPeer)
  let devices
  function loadDevices() {
    if (!devices && relay.config.deviceFile) devices = new Devices(createPeer, Date.now, deviceStore(relay.config.deviceFile))
  }
  if (relay.config.relay) {
    try { loadDevices() } catch {
      relay.enabled = false
      relay.storageError = '无法读取 Relay 设备记录，请检查设备文件格式和权限后重新加载。'
    }
  }
  const local = service(getUpstream), network = service(getUpstream, direct), reverse = service(getUpstream, proxy)
  const tunnel = service(getUpstream)
  let generation = 0
  const wildcard = () => local.active?.wildcard ?? network.active?.wildcard
  const lanActive = () => local.active?.wildcard ? local.active : network.active
  const shared = () => lan.enabled && wildcardLan(lan.config.lan) && wildcardPort(lan.config.lan) === 3180
  const proxyShared = () => Boolean(openLocal && (lan.config.proxy?.port ?? 3180) === 3180)

  function closeLocal(graceful) {
    if (proxyShared()) reverse.close()
    if (local.active?.wildcard) direct.clear()
    local.close(graceful)
  }
  function stopLan() {
    if (local.active?.wildcard || local.task) closeLocal(true)
    network.close()
  }
  function stopRelay() { tunnel.close(); devices?.clear() }
  function stop() {
    generation++
    reverse.close()
    network.close()
    local.close()
    stopRelay()
  }

  async function openWildcard(upstream) {
    const policy = wildcardRoute(lan.config.lan, direct, manageLan)
    try {
      const gateway = await (openLocal ?? startLocalGateway)(upstream, policy)
      return { ...gateway, wildcard: policy, close(graceful) { policy.close(); gateway.close(graceful) } }
    } catch (error) { policy.close(); throw error }
  }

  async function restoreDirect(upstream, manual = false) {
    const current = generation
    const all = shared()
    if (local.active && Boolean(local.active.wildcard) !== all) closeLocal(true)
    if ((openLocal || all) && !local.active) {
      await local.run(upstream, () => all ? openWildcard(upstream) : openLocal(upstream),
        '管理入口启动失败，请检查 3180 端口和回源地址。')
    }
    if (current !== generation || all !== shared()) return
    const tasks = []
    if (lan.proxyEnabled && !reverse.active && (!proxyShared() || local.active)) {
      const config = { proxy: lan.config.proxy, adminOrigin: lan.config.adminOrigin }
      tasks.push(reverse.run(upstream, () => startGateway(config, upstream, proxy, { localGateway: local.active }),
        '同机反代启动失败，请检查站点和回环端口。'))
    }
    if (lan.enabled && !all) {
      const { lan: settings, tls, adminOrigin } = lan.config
      const config = { lan: settings, tls, adminOrigin }
      if (!network.active) {
        tasks.push(network.run(upstream, () => wildcardLan(config.lan) ? openWildcard(upstream) :
          startGateway(config, upstream, direct, { requested: lan.selection, restoring: !manual }),
        '内网启动失败，请检查网卡、端口和 HTTPS 证书。'))
      } else if (network.active.pendingBindings?.length) {
        const gateway = network.active
        tasks.push(network.run(upstream, () => gateway.restoreBindings(), '部分组网入口暂时无法恢复。'))
      }
    }
    await Promise.all(tasks)
  }
  function restoreRelay(upstream) {
    if (!relay.enabled || tunnel.active || relay.storageError) return
    return tunnel.run(upstream, () => {
      loadDevices()
      return startGateway(relay.config, upstream, devices)
    }, 'Relay 启动失败，请检查节点、主机身份、设备文件或数据目录权限。')
  }
  async function restore(missing) {
    if (missing.length) return
    let upstream
    try { upstream = getUpstream() } catch { stop(); return }
    await Promise.all([restoreDirect(upstream), restoreRelay(upstream)])
  }
  function sweep() {
    direct.sweep()
    proxy.sweep()
    devices?.sweep()
    let upstream
    try { upstream = getUpstream() } catch { stop(); return }
    if ([local, network, reverse, tunnel].some(slot => slot.active && slot.active.upstream !== upstream.origin)) {
      stop()
      return
    }
    if (network.active?.bindings?.length) network.active.checkBindings(localInterfaces())
  }
  function authenticate(headers) {
    return (lanActive() && direct.authenticate(headers)) || (reverse.active && proxy.authenticate(headers)) ||
      (tunnel.active && devices?.authenticate(headers))
  }
  return { local, network, reverse, tunnel, stopLan, stopRelay, restoreDirect, restoreRelay, stop, sweep, restore,
    wildcard, lanActive, authenticate, loadDevices, get devices() { return devices },
    get directTask() { return local.task || network.task || reverse.task },
    get tasks() { return [local.task, network.task, reverse.task, tunnel.task] },
  }
}
