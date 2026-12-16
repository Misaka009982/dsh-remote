# DSH Remote

在手机或电脑浏览器中使用原版 DSH Web、会话和已装插件。插件从 `webServer.getOrigin()` 获取实际回源，常见值是 `http://127.0.0.1:3080`。插件不保存启动 Token。

**全新默认安装会在宿主就绪后自动监听 `0.0.0.0:3180`，覆盖本机公网和内网 IPv4。** 在共享网络、云服务器或容器中，请先用防火墙或组网规则将 `3180` 限制在可信范围。获准的内网访问者可免 Token 使用完整 DSH Web 并修改入口 IP 名单。HTTP 流量未加密。

| 使用场景 | 浏览器访问 | 谁验证访问者 | 需要批准新浏览器 |
|---|---|---|---|
| 本机或 SSH 隧道管理 | `http://127.0.0.1:3180` | 原版 DSH 登录 | 否 |
| 云服务器已有公网地址 | `https://web.example.org` | 同机反代负责账号验证 | 否 |
| 局域网、EasyTier、Tailscale | `http://10.126.126.3:3180` 等 | 插件核对目标入口和实际来源，内网可免 Token | 否 |
| 公网 IP 或公网来源直连 | 获准的 IPv4 入口 | 沿用原版 DSH 登录，不提供插件管理 | 否 |
| 单台 Relay | `https://relay.example.org` | 浏览器与 DSH 主机互验 | 首次需要 |
| 多台 Relay 选线 | `https://remote-entry.example.org` | 浏览器与 DSH 主机互验 | 首次需要 |

**验证通过的浏览器拥有完整的 DSH Web `owner` 权限，包括会话、工具和插件操作。** 请限制反代允许的用户和组网来源。原版 DSH 的监听和登录方式保持不变。

## 下载安装

打开 [GitHub Releases](https://github.com/Misaka009982/dsh-remote/releases/latest) 下载 `dsh-remote-<版本>.tgz`。使用单台 Relay 可直接拉取对应版本的 [GHCR 镜像](docs/relay.md#从-ghcr-拉取镜像)，离线部署可下载对应架构的 ZIP。多节点选线还需下载 Pages 的 ZIP。

## GitHub Actions 构建

将本项目作为 GitHub 仓库根目录，确保 [build.yml](.github/workflows/build.yml) 位于仓库的 `.github/workflows/`。工作流进入默认分支后，可在「Actions → 构建 DSH Remote → Run workflow」手动构建。推送 `v*` 标签也会触发构建。普通分支推送和 PR 不触发。

工作流使用 Node.js 24 打包插件，仅在解压后的插件目录安装运行依赖，检查插件入口、Relay 语法和 Pages 配置，再并行构建 `linux/amd64` 与 `linux/arm64` 两种 Relay 镜像。构建结果可从运行页面的 **Artifacts** 下载。

### 发布到 GitHub Container Registry

两个架构都构建成功后，发布任务复用已构建的镜像，在 `ghcr.io/<所有者>/<仓库名>-relay` 发布多架构镜像。地址自动转为小写，Docker 拉取时会选择匹配的架构。实际的 `docker pull` 命令会显示在 Actions 运行页面。

| 触发方式 | GHCR 发布结果 |
|---|---|
| 手动构建，保持默认选项 | 仅生成下载包 |
| 手动勾选 `publish_ghcr` | 发布 `sha-<完整提交 SHA>` |
| 推送 `v1.2.3-rc.1` 等预发布标签 | 发布同名标签和提交 SHA 标签 |
| 推送 `v1.2.3` 形式的正式版标签 | 另更新 `latest`，指向最近发布的正式版 |

推送的 `v*` 标签需符合 Docker 标签格式。只有发布任务申请 `packages: write`，使用 GitHub Actions 自动提供的 `GITHUB_TOKEN`。首次发布后可在仓库的 **Packages** 查看镜像。新建包默认私有，如需允许匿名拉取，可由包管理员在 **Package settings** 中将可见性改为 **Public**。

### 发布到 GitHub Releases

[发布工作流](.github/workflows/release.yml) 在 `v1.2.3` 或 `v1.2.3-rc.1` 形式的标签构建成功后运行。标签版本必须与插件 `package.json` 一致。工作流校验构建提交和原始产物摘要，将插件 `.tgz`、Pages ZIP 和两个架构的 Relay 离线 ZIP 附到对应版本，回读文件并核对 SHA-256。新版本在核验通过后公开，带预发布后缀的版本标记为预发布。

若已有标签缺少附件，可在「Actions → 发布 DSH Remote → Run workflow」选择 `main`，填写原始标签构建的运行 ID。原产物需要仍在有效期内。补发会保留已有发布说明和同名附件，同名附件内容不一致时停止并报错。

### 下载构建产物

| 下载项 | 使用方法 |
|---|---|
| `dsh-remote-plugin` | 解压下载的 ZIP，取出 `dsh-remote-<版本>.tgz`，按下文的本地插件流程加载 |
| `dsh-remote-pages` | 按 [Pages 部署说明](docs/relay.md#2-发布-pages) 上传，在 Cloudflare 设置 `RELAY_ORIGINS` 后重新部署 |
| `dsh-remote-relay-linux-amd64` | 适用于 Linux x86-64，含 Docker 镜像和两份 Compose 文件 |
| `dsh-remote-relay-linux-arm64` | 适用于 Linux ARM64，含 Docker 镜像和两份 Compose 文件 |

单台 Relay 只需下载插件包，在中继服务器上按 [从 GHCR 拉取镜像](docs/relay.md#从-ghcr-拉取镜像) 部署。无法访问 GHCR 时，可下载对应架构的 [Actions 离线镜像](docs/relay.md#使用-actions-离线镜像)。

## 插件部署与首次开启

1. 使用 Node.js 22.19 或更新版本。插件依赖 `ws` 和 `qrcode-generator`，客户端使用宿主的 React。可在项目目录用 `npm pack` 生成本地包，按 DSH Web 所在 profile 的本地插件安装流程加载。包内 `cordis.patch.yml` 注册 `dsh-remote`。
2. 在没有历史记录、入口配置、证书或管理域名的可写 profile 中，插件自动开启内网直连。可从 `http://10.126.126.3:3180` 等可达的内网地址进入。`http://127.0.0.1:3180` 和 [SSH 隧道](#云端管理)沿用原版登录，供管理两组入口。
3. 打开「设置 → 远程访问 → 内网 IP 组网」，选择「仅允许指定入口 IP」，核对目标地址并点「保存设置」。仅使用本机、同机反代或 Relay 时，可在原版管理页点「关闭内网直连」。本机管理会保留。
4. 纯 IP 的内网 HTTP 直连使用 DSH 实际站点回源。使用公网原版登录、HTTPS 直连、同机反代或 Relay 时，请在 DSH `client-connection` 的 `config.trustedHosts` 保留已有配置，加入浏览器访问的主机名或 IP，按需带端口。只做选线的 Pages 域名无需加入。表单不会修改此列表。
5. 「Relay 中继服务」和同机反代初次默认关闭。保存配置后分别点击「开启 Relay」或「开启同机反代」。各入口重启时恢复上次开关。更换监听方式前先关闭内网直连。切到通配监听后可以点「保存并开启内网直连」，只点「保存内网配置」会保持关闭。

| 表单项 | 填写方式 |
|---|---|
| 同机反代 | 填 Lucky 等反代对外提供的 HTTPS 源。先为整个站点配置账号验证。 |
| Relay 节点、Pages 入口 | 填写 Relay 的 HTTPS 源，支持直接粘贴 `RELAY_ORIGINS` 的值。单台可留空 Pages 入口，多台需填 Pages 的 HTTPS 源。 |
| 允许访问的入口 IP | 勾选或手填浏览器要访问的 IPv4，包括公网、内网和 no-tun 虚拟地址。支持顿号、逗号、空格和换行。 |
| 指定网卡、补充本机 IP | 选择系统能绑定的具体内网 IP。纯 IP 默认使用 HTTP，无需证书。 |
| 内网高级设置 | 可指定允许访问的客户端 IP，多个用逗号分隔。勾选「使用 HTTPS」或填写组网域名时，在 `deviceFile` 所在目录准备 `certs/web-chain.pem` 和 `certs/web-key.pem`，或在宿主配置中指定 `tls`。 |

**数据目录** 默认使用当前 profile 下的 `dsh-remote/devices.json` 作为 `deviceFile`。宿主无法提供 profile 目录时，请在 `dsh-remote` 条目的 `config` 下指定本实例独占的 `deviceFile` 绝对路径。目录应可写且仅限本机服务账户访问。

**已有 YAML 配置** `cordis.patch.yml` 中的 `lan` 或 `proxy` 固定内网组配置，`relay` 固定中继组配置。另一组仍可独立设置。页面保存只写入插件自己的记录。

### 云端管理

在自己的电脑上建立 SSH 隧道，将命令中的用户和主机替换为自己的登录信息。服务器无需桌面环境，也无需在公网开放 `3080` 或 `3180`。

```sh
ssh -N -L 127.0.0.1:3180:127.0.0.1:3180 user@server.example.org
```

保持隧道连接，在电脑上打开 `http://127.0.0.1:3180`，按 DSH 原方式登录。该入口不会因为连接来自回环地址就签发管理员身份。如果 DSH 提供登录链接，请保留路径和参数，仅将链接的源换成上述本机地址。若服务器 `3180` 被占用，可将隧道两端改为原版 DSH 实际监听的回环端口（例如 `3080`），从原版管理页查看提示。

如果已有独立的原版 DSH HTTPS 管理站点，可选填 `adminOrigin`，例如 `https://admin.example.org`。该站点应保留原版 DSH 登录、准确的 `Host` 和 `Origin`，并加入 `trustedHosts`。管理域名应与直连、Pages 和所有 Relay 浏览器域名分开，换端口仍算同一域名。获准的通配内网入口只可查看及修改入口名单。公网 IP、指定网卡、同机反代和 Relay 站点不能管理插件。

## 云端同机反代

适用于 Lucky 等反代和 DSH 能通过同一回环地址通信的部署。公网仅开放反代的 HTTPS 服务。

```text
浏览器 → https://web.example.org → 反代验证访客 → http://127.0.0.1:3180 → DSH Web
```

```yaml
- id: dsh-remote
  config:
    deviceFile: /var/lib/dsh-remote/devices.json
    proxy:
      origin: https://web.example.org
      port: 3180
```

- `proxy.port` 默认 `3180`，与本机管理入口共用监听，反代站点只接收回环连接。插件按原始 `Host` 和 `Origin` 区分站点，点击「开启同机反代」后才接收反代域名。请保留浏览器的 `Host`、`Origin`、路径和 Cookie，支持 `/api/remote.mux` 的 WebSocket 升级，关闭页面和接口缓存。不要将公网请求的 `Host` 改为回源地址。反代负责终止 TLS，纯反代部署可省略顶层 `tls`。
- **在反代中为整个站点启用账号验证，覆盖网页、API 和 WebSocket 升级。** 插件无需额外的共享密钥或自定义请求头。升级前请确认反代的账号验证已生效。
- 插件检查回环来源、`Host` 和 `Origin`，不根据 `X-Forwarded-For` 判断访客身份。同一网络命名空间内能访问 `127.0.0.1:3180` 的本机进程也能访问此入口，请仅在本机进程可信的环境中启用。

## EasyTier、Tailscale 与局域网直连

### 通配监听与入口名单

在「仅允许指定入口 IP」里填写 `127.0.0.1、10.126.126.3` 并保存。插件保持 `0.0.0.0:3180` 监听，立即断开移除入口的连接，重启后沿用名单。只更改名单无需停服。可以在原版管理页勾选检测到的 IPv4，或从获准的内网入口点「加入当前入口」。

| 访问地址 | 保存后的结果 |
|---|---|
| `127.0.0.1:3180` | 保留本机和 SSH 管理，沿用 DSH 登录 |
| `10.126.126.3:3180` | 内网直连，保留已建立的连接 |
| `192.168.1.11:3180`、`100.64.0.11:3180` | 拒绝网页、API、WebSocket |
| 未列出的公网 IP | 在转发原版登录前拒绝 |

固定配置也可这样写，首次需从管理页开启。

```yaml
- id: dsh-remote
  config:
    lan:
      mode: all
      entryIps: [127.0.0.1, 10.126.126.3]
      port: 3180
```

- `lan.entryIps` 表示浏览器访问的目标 IPv4。通配模式省略时允许全部入口，显式空名单无效。回环管理站点始终单独保留。公网地址或来自公网的请求由 DSH 验证登录。请勿通过不可信的明文网络传输凭据。
- `lan.allowIps` 表示客户端实际来源，和入口名单同时生效。默认内网范围包括 RFC 1918、`100.64.0.0/10`，通配模式还支持回环转发及 `198.18.0.0/15` 特殊用途段。手填来源名单时仅允许所列的合规地址。多个设备共用转发来源时，请在 EasyTier ACL 或上游区分设备。
- 普通直连按内核接收地址和浏览器 `Host` 核对。EasyTier no-tun 虚拟 IP 无需绑定，转发要保留原始 `Host` 和端口。支持回环到回环、同一 `198.18.0.0/15` 地址到自身的本机转发。目标地址无法确认时拒绝。此类转发依赖可信的本机进程及组网隔离，多个虚拟地址共用转发时请同时在转发端限制可达范围。
- 入口名单在 HTTP 和 WebSocket 层执行。通配地址仍可能接受 TCP 握手。需阻止公网或某张网卡建立 TCP 连接时，请在防火墙、安全组或组网规则中限制 `3180`。

### 从旧版切换到 EasyTier no-tun

已有开关、HTTPS、客户端来源限制、已选网卡和手填地址按旧记录恢复。纯反代或纯 Relay 配置不会自动增开内网。旧版从未产生任何配置或身份文件的空安装与全新安装无法区分，会按默认方式监听全部 IPv4。升级前请确认网络访问范围。

`1.0.1-test.3` 已使用通配监听时，若 `legacySources: true`，EasyTier 通过 `127.0.0.1` 转发的请求仍会收到 `403`。在原版管理页关闭内网直连，取消勾选「保留旧版来源范围」，保存后重新开启。未设置 `entryIps` 时仍允许全部入口，显式空数组无效。

**新版已在 `0.0.0.0:3180` 监听时**，在已登录的原版管理页打开「设置 → 远程访问 → 内网 IP 组网」，点「允许 EasyTier 本机转发」并确认。看到「允许回环来源 127.0.0.1」后，再访问 `http://10.126.126.3:3180/`。这行提示表示当前规则接受回环来源，实际访问还取决于入口名单和 EasyTier 的转发。无需停止直连或重启 DSH。

- 开关仅改变 `legacySources`，保留 `entryIps` 和 `allowIps`。没有客户端名单时，允许转发也会让公网来源访问获准入口的 DSH 登录页。请核对允许的入口，并确保本机进程可信，在 EasyTier 中限制可访问的成员。
- 旧版来源规则和客户端名单都挡住 `127.0.0.1` 时，页面会同时提示两项限制。仅点「允许 EasyTier 本机转发」会保留名单，回环转发仍会被拒绝。要修改客户端名单，先关闭内网直连。名单包含旧规则不接受的来源时，需先调整名单才能停用本机转发。
- 「停用本机转发」恢复旧来源范围。保存成功后，新规则立即生效并在重启后保留。只有不再符合规则的连接会断开。写入失败时继续使用原规则。固定 YAML 配置需在配置文件中调整。

**从指定网卡切换或内网直连已关闭时**，按以下步骤操作。

1. 如果当前仍在监听指定网卡，先关闭内网直连或取消恢复。选择「全部 IPv4 接口（兼容 no-tun）」。
2. 出现旧版来源限制提示时，点「允许 EasyTier 本机转发」。此时变更保留在表单中，保存后才生效。
3. 如需限定入口，选择「仅允许指定入口 IP」，填写 `10.126.126.3` 和 `127.0.0.1`。若另设了客户端来源名单，它仍须包含实际转发来源。确认无需按客户端限制时，可点「仅限制入口 IP」，保存时会提示清除来源名单。
4. 修改后点「保存并开启内网直连」，配置未变时直接点「开启内网直连」。确认页面显示「已开启」和监听地址 `0.0.0.0:3180` 后，再打开 `http://10.126.126.3:3180/`。若保存失败，插件不会启动旧配置。

### 指定网卡与 HTTPS

系统已分配的网卡地址可以改用指定绑定。下面的配置分别监听两张网卡。

```yaml
- id: dsh-remote
  config:
    deviceFile: D:/DshRemoteData/devices.json
    lan:
      hosts: [10.144.0.5, 100.101.12.9]
      port: 3180
```

- `lan.hosts` 填 **DSH 主机的网卡 IP**，单个地址也可用 `lan.host`。支持私网 IPv4、`100.64.0.0/10` 及 IPv6 ULA。漏扫可手填本机 IP，由操作系统核实能否绑定。保存后新增网卡不会自动勾选。
- `lan.allowIps` 可选。若只允许指定客户端，填写如 `allowIps: [10.144.0.6, 100.101.12.10]`。仅接受具体内网地址，忽略转发头，显式空列表、网段和通配符均无效。
- 配有顶层 `tls` 时沿用 HTTPS，证书应覆盖所用 IP 或域名。可设置 `lan.origin: https://pc.example.org:3180`，让同一域名在不同网络解析到各自的组网 IP。若 `lan.origin` 使用 IP，只能绑定这个 IP。HTTPS 源不带路径、尾斜杠或查询参数。
- 旧版表单的客户端限制和 HTTPS 设置会保留。未配置证书且只使用 IP 时，可在「内网高级设置」取消「使用 HTTPS」。旧记录缺少网卡明细时，请重新勾选并保存。
- 手动开启时，任一所选地址端口冲突都会撤回本次开启。重启或网卡掉线时，插件保留在线入口，每 5 秒尝试恢复上次选定的网卡名和 IP。地址变化后请重新选择或更新配置。

## 单台 Relay 与多节点选线

只有一台服务器时，浏览器直接访问 Relay 域名，无需部署 Cloudflare Pages 或 Worker。在 DSH 的 `client-connection` 配置中将 `relay.example.org` 加入 `trustedHosts`。

```yaml
- id: dsh-remote
  config:
    deviceFile: D:/DshRemoteData/devices.json
    relay:
      origin: https://relay.example.org
```

Lucky 处理公网 HTTPS/WSS，回源到 `http://127.0.0.1:18731`。**先在反代限制 `/.well-known/dsh-remote/host` 仅供预定主机接入。** 配套更新插件、中继镜像及使用中的 Pages 后再开启 Relay。中继只转发流量。新浏览器扫码或打开链接，核对主机指纹，在原版 DSH 管理页核对六位数字后批准。已批准的旧设备可使用「确认已有主机」链接。详见 [Relay 部署与升级](docs/relay.md)。

多节点选线时配置 `relay.pagesOrigin` 与 `relay.nodes`，按 [Pages 发布清单](docs/relay.md#2-发布-pages) 上传入口包。Cloudflare Pages 的 `RELAY_ORIGINS` 填写浏览器可访问的 HTTPS 源，例如 `https://a.remote.example.org,https://b.remote.example.org`。节点地址会公开，无需手填 `nodes.json`。两种部署共用同一镜像。

## 重启、关闭与撤销

| 本机文件 | 内容 |
|---|---|
| `deviceFile` | 已批准浏览器的公钥、编号、核对数字和入口源，首次批准后创建 |
| `<deviceFile>.lan.settings.json` | 内网、反代各自开关及内网组设置、名单、网卡、版本和摘要 |
| `<deviceFile>.relay.settings.json` | Relay 开关、节点设置、版本和摘要 |
| `<deviceFile>.settings.json`、`<deviceFile>.state.json` | 旧联合配置与启动记录，仅在迁移时读取，保留供回退 |
| `<deviceFile>.host.pem` | 新版 Relay 主机私钥，由 DSH 所在主机首次连接时生成 |

- 重启时重新查询 DSH 实际地址和端口。监听或认证服务尚未就绪时等待恢复。已打开的页面可能需要刷新，进行中的请求不会被自动重放。直连每次重新验证，Relay 已授权浏览器重新打开同一入口即可。
- 纯直连无需读取 Relay 设备记录。独立记录损坏时仅停用受影响的组。管理入口可用于查看错误。修复原文件和权限后重新加载插件。
- 手动关闭会断开对应入口的连接、取消重试并保存关闭状态，保留本机管理入口和已批准的 Relay 设备。若提示关闭状态未保存，重启前请修复写入权限并重新保存关闭状态。
- 在管理页删除设备会断开它在各节点上的连接。若撤销写入失败，插件只停止 Relay，旧授权仍在，请修复存储并完成删除后再开启。恢复旧文件备份可能恢复曾被删除的授权。不要将这些文件放进网站公开目录或项目仓库。

## 兼容性与验证

`plugin.js` 挂载 [DSH 适配层](src/dsh-compat.js)。按 `@deepseek-ai/dsh-client-connection@0.3.0-rc.2` 公开契约核对 `webServer.getOrigin()`、`connection.fetch.register()`、`connection.authentication.register()` 和 `connection.createPeer()`。缺少所需能力时保持关闭。支持 GET、HEAD、POST 和 `/api/remote.mux`。本机管理和公网原版登录转发 DSH 登录与会话。免 Token 入口不转发 `/connect`、带启动 Token 的请求或插件管理路由。需要其他请求方法、额外 WebSocket 端点或独立 Cookie 的插件可能需要适配。

`test/` 仅保留在本地开发环境，GitHub Actions 构建不依赖这些文件，也不执行本地回归套件。部署前请在自己的 DSH 环境验证网页登录、实时消息、文件传输、重启重连和手动关闭。具体宿主版本、Lucky 和浏览器组合仍需实机验证。

## 来源

参考 [DS-Bot](https://github.com/Fei-Craft/DS-Bot) 的心跳、重连与背压策略、[DeepSeek-Harness-Remote](https://github.com/zxmqq1234/DeepSeek-Harness-Remote) 的独立网关和设备管理，以及 [dsh-lan-proxy](https://www.npmjs.com/package/@wingsky-1/dsh-lan-proxy/v/0.2.10) 的固定访问入口体验。这里使用 DSH 公开认证提供器，保留原版登录。自建 Relay 协议独立，详见 [NOTICE](NOTICE)。
