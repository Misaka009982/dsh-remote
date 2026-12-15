# DSH Remote

在手机或电脑浏览器中使用原版 DSH Web、会话和已装插件。入口与 DSH 分开监听，插件从 `webServer.getOrigin()` 获取实际回源地址，常见值是 `http://127.0.0.1:3080`。本机或 SSH 隧道管理沿用原版 DSH 登录。通过已开启的反代、组网或 Relay 访问时，无需输入 DSH 启动 Token。插件不保存启动 Token。

| 使用场景 | 浏览器访问 | 谁验证访问者 | 需要批准新浏览器 |
|---|---|---|---|
| 本机或 SSH 隧道管理 | `http://127.0.0.1:3180` | 原版 DSH 登录 | 否 |
| 云服务器已有公网地址 | `https://web.example.org` | 同机反代负责账号验证 | 否 |
| 局域网、EasyTier、Tailscale | `http://10.144.0.5:3180` 等 | 插件核对实际内网来源，可限制客户端 IP | 否 |
| 单台 Relay | `https://relay.example.org` | DSH 验证浏览器的设备签名 | 首次需要 |
| 多台 Relay 选线 | `https://remote-entry.example.org` | DSH 验证浏览器的设备签名 | 首次需要 |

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
2. 插件就绪后默认只监听 `127.0.0.1:3180`，供本机或 [SSH 隧道](#云端管理)登录原版 DSH。只用这条管理通道时无需配置远程入口。
3. 在已登录的原版 DSH Web 打开「设置 → 远程访问」。首次配置会勾选当前检测到的全部内网 IP。取消不想开放的地址，按需填写其他入口。**只用反代或 Relay 时，请取消全部内网 IP。** 点击「保存入口配置」后远程访问仍保持关闭。
4. 纯 IP 的 HTTP 直连按 DSH 实际站点回源。使用 HTTPS 直连、同机反代或 Relay 时，在 DSH `client-connection` 的 `config.trustedHosts` 保留已有配置，加入浏览器访问的主机名或 IP，按需带端口。只做选线的 Pages 域名无需加入。表单不会修改此列表。
5. 核对回源和远程入口，点击「开启远程访问」。**重启 DSH 会恢复这次开启的入口**。修改配置前请先关闭远程访问或取消自动恢复。关闭远程访问不影响本机管理入口。

| 表单项 | 填写方式 |
|---|---|
| 同机反代 | 填 Lucky 等反代对外提供的 HTTPS 源。先为整个站点配置账号验证。 |
| Relay 节点、Pages 入口 | 填写 Relay 的 HTTPS 源，支持直接粘贴 `RELAY_ORIGINS` 的值。单台可留空 Pages 入口，多台需填 Pages 的 HTTPS 源。 |
| 本机内网 IP、补充本机 IP | 勾选 DSH 所在环境的网卡地址。漏扫时可手填具体内网 IP，多个用逗号分隔。纯 IP 默认使用 HTTP，无需证书。 |
| 内网高级设置 | 可指定允许访问的客户端 IP，多个用逗号分隔。勾选「使用 HTTPS」或填写组网域名时，在 `deviceFile` 所在目录准备 `certs/web-chain.pem` 和 `certs/web-key.pem`，或在宿主配置中指定 `tls`。 |

**数据目录** 默认使用当前 profile 下的 `dsh-remote/devices.json` 作为 `deviceFile`。宿主无法提供 profile 目录时，请在 `dsh-remote` 条目的 `config` 下指定本实例独占的 `deviceFile` 绝对路径。目录应可写且仅限本机服务账户访问。

**已有 YAML 配置** 若 `cordis.patch.yml` 已指定任一 `lan`、`proxy` 或 `relay`，插件沿用整套文件配置，页面仍可控制开关。下文的 YAML 示例适用于固定配置、自定义端口或主机连接地址与中继域名不同的部署。

### 云端管理

在自己的电脑上建立 SSH 隧道，将命令中的用户和主机替换为自己的登录信息。服务器无需桌面环境，也无需在公网开放 `3080` 或 `3180`。

```sh
ssh -N -L 127.0.0.1:3180:127.0.0.1:3180 user@server.example.org
```

保持隧道连接，在电脑上打开 `http://127.0.0.1:3180`，按 DSH 原方式登录。该入口不会因为连接来自回环地址就签发管理员身份。如果 DSH 提供登录链接，请保留路径和参数，仅将链接的源换成上述本机地址。若服务器 `3180` 被占用，可将隧道两端改为原版 DSH 实际监听的回环端口（例如 `3080`），从原版管理页查看提示。

如果已有独立的原版 DSH HTTPS 管理站点，可选填 `adminOrigin`，例如 `https://admin.example.org`。该站点应保留原版 DSH 登录、准确的 `Host` 和 `Origin`，并加入 `trustedHosts`。管理域名应与直连、Pages 和所有 Relay 浏览器域名分开，换端口仍算同一域名。管理操作只走原版 Web 的已认证路由。同机反代、组网直连和 Relay 入口均禁止访问 `/api/dsh-remote`。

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

- `proxy.port` 默认 `3180`，与本机管理入口共用回环监听。插件按原始 `Host` 和 `Origin` 区分站点，仅在手动开启远程访问后接收反代域名。请保留浏览器的 `Host`、`Origin`、路径和 Cookie，支持 `/api/remote.mux` 的 WebSocket 升级，关闭页面和接口缓存。不要将公网请求的 `Host` 改为回源地址。反代负责终止 TLS，纯反代部署可省略顶层 `tls`。
- **在反代中为整个站点启用账号验证，覆盖网页、API 和 WebSocket 升级。** 插件无需额外的共享密钥或自定义请求头。升级前请确认反代的账号验证已生效。
- 插件检查回环来源、`Host` 和 `Origin`，不根据 `X-Forwarded-For` 判断访客身份。同一网络命名空间内能访问 `127.0.0.1:3180` 的本机进程也能访问此入口，请仅在本机进程可信的环境中启用。

## EasyTier、Tailscale 与局域网直连

**开启前请核对网卡。** 默认情况下，能连到所选地址且来源为内网 IP 的设备都能免输 Token 使用完整 DSH Web。HTTP 流量未加密，请只在可信网络使用。共用局域网、容器网桥或 NAT 时，多台设备可能共用同一个来源 IP。

```text
EasyTier  http://10.144.0.5:3180   ─┐
                                    ├→ http://127.0.0.1:3080
Tailscale http://100.101.12.9:3180 ─┘
```

```yaml
- id: dsh-remote
  config:
    deviceFile: D:/DshRemoteData/devices.json
    lan:
      hosts: [10.144.0.5, 100.101.12.9]
      port: 3180
```

- `lan.hosts` 填 **DSH 主机的网卡 IP**。省略时可在设置页多选，单个地址也可用 `lan.host`。首次预选包括普通私网 IPv4、`100.64.0.0/10` 内的共享地址及 IPv6 ULA。回环、公网和通配地址不参与预选。保存后新增网卡不会自动勾选。
- 若列表只有 `host0` 的 IPv6，可在「补充本机 IP」填写 `10.126.126.3`。手填地址由操作系统核实能否绑定，按 IP 恢复。若地址只属于宿主机且容器无法绑定，需调整容器网络或取消该地址。
- `lan.allowIps` 可选。省略时允许上述内网来源。若只允许指定客户端，填写如 `allowIps: [10.144.0.6, 100.101.12.10]`。仅接受具体内网地址，忽略转发头，显式空列表、网段和通配符均无效。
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

Lucky 处理公网 HTTPS/WSS，回源到 `http://127.0.0.1:18731`。DSH 主机首次生成登记码，在中继终端录入一次。新浏览器扫码或打开配对链接，在原版 DSH 管理页核对数字后批准，之后直接打开同一域名即可。

多节点选线时配置 `relay.pagesOrigin` 与 `relay.nodes`，按 [Pages 发布清单](docs/relay.md#2-发布-pages) 上传入口包。Cloudflare Pages 的 `RELAY_ORIGINS` 填写浏览器可访问的 HTTPS 源，例如 `https://a.remote.example.org,https://b.remote.example.org`。节点地址会公开，无需手填 `nodes.json`。两种部署共用同一镜像。

## 重启、关闭与撤销

| 本机文件 | 内容 |
|---|---|
| `deviceFile` | 已批准浏览器的公钥、编号、核对数字和入口源，首次批准后创建 |
| `<deviceFile>.settings.json` | 设置页保存的入口、网卡名和 IP、手填地址、可选来源限制及配置版本 |
| `<deviceFile>.state.json` | 开关状态、配置摘要及选定的组网 IP 和网卡名 |
| `<deviceFile>.host.pem` | 新版 Relay 主机私钥，由 DSH 所在主机首次连接时生成 |

- 重启时重新查询 DSH 实际地址和端口。监听或认证服务尚未就绪时等待恢复。已打开的页面可能需要刷新，进行中的请求不会被自动重放。直连每次重新验证，Relay 已授权浏览器重新打开同一入口即可。
- 纯直连无需读取 Relay 设备记录。如果入口配置文件或所需设备记录损坏，远程访问保持关闭，本机管理入口仍可用于查看错误。修复原文件和权限后重新加载插件。
- 手动关闭会断开远程连接、取消远程重试并保存关闭状态，保留本机管理入口和已批准的 Relay 设备。若提示关闭状态未保存，当前进程已停止远程入口，重启前请修复写入权限并重新保存关闭状态。
- 在管理页删除设备会断开它在各节点上的连接。若撤销写入失败，插件关闭入口，旧授权仍在，请修复存储并完成删除后再开启。恢复旧文件备份可能恢复曾被删除的授权。不要将这些文件放进网站公开目录或项目仓库。

## 兼容性与验证

`plugin.js` 挂载 [DSH 适配层](src/dsh-compat.js)。按 `@deepseek-ai/dsh-client-connection@0.3.0-rc.2` 公开契约核对 `webServer.getOrigin()`、`connection.fetch.register()`、`connection.authentication.register()` 和 `connection.createPeer()`。缺少所需能力时保持关闭。支持 GET、HEAD、POST 和 `/api/remote.mux`。本机管理入口转发原版 DSH 登录和会话。远程入口不转发 `/connect`、带启动 Token 的请求或插件管理路由。需要其他请求方法、额外 WebSocket 端点或独立 Cookie 的插件可能需要适配。

`test/` 仅保留在本地开发环境，GitHub Actions 构建不依赖这些文件，也不执行本地回归套件。部署前请在自己的 DSH 环境验证网页登录、实时消息、文件传输、重启重连和手动关闭。具体宿主版本、Lucky 和浏览器组合仍需实机验证。

## 来源

参考 [DS-Bot](https://github.com/Fei-Craft/DS-Bot) 的心跳、重连与背压策略、[DeepSeek-Harness-Remote](https://github.com/zxmqq1234/DeepSeek-Harness-Remote) 的独立网关和设备管理，以及 [dsh-lan-proxy](https://www.npmjs.com/package/@wingsky-1/dsh-lan-proxy/v/0.2.10) 的固定访问入口体验。这里使用 DSH 公开认证提供器，保留原版登录。自建 Relay 协议独立，详见 [NOTICE](NOTICE)。
