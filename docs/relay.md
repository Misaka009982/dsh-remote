# 单台 Relay 与 Cloudflare Pages 多节点选线

只有一台 Relay 时，直接使用中继的 HTTPS 域名。按第 1 节部署中继，跳过第 2 节，使用第 3 节的单节点配置登记主机，再按第 4 节批准浏览器。已有云端直连或组网的部署可使用 [插件直连配置](../README.md)。

```text
浏览器 → 单台 Relay 的 Lucky (HTTPS/WSS 443) → Relay (127.0.0.1:18731)
浏览器 → Cloudflare Pages 静态选线页 → 所选节点的 Lucky → Relay（多节点）
DSH 插件 → 主动连接该节点的 Lucky (WSS 443) → 同一个 Relay
DSH 插件 → webServer.getOrigin() 提供的原版 DSH Web
```

单台 Relay 的配对页由 DSH 插件通过中继提供。启用 Pages 后，浏览器会并行探测各节点，选择 6 秒内最先返回有效挑战的节点，提交签名并进入原版 Web。地址栏会显示节点域名。聊天、文件和实时连接经过所选中继。重新打开 Pages 可重新选线，正在传输的连接不会迁移，请在重发前核对会话状态。

## 1. 部署每台 Relay

一台 Relay 登记一台 DSH 主机，一台 DSH 主机可以连接多个 Relay。新服务在 `relay/`，独立于 DSH。Lucky 负责公网证书与续签，无需向新容器映射证书、私钥或客户端 CA。

### 从 GHCR 拉取镜像

[发布工作流](../README.md#发布到-github-container-registry) 成功后，在服务器上保存 [compose.yaml](../compose.yaml) 或 [compose.host.yaml](../compose.host.yaml)。在文件所在目录执行以下命令，将示例地址替换为发布任务显示的镜像地址。公开镜像可直接拉取，私有镜像需要先用具有该包读取权限的账号登录 `ghcr.io`。

```sh
export RELAY_IMAGE=ghcr.io/example/dsh-remote-relay:v1.2.3
docker pull "$RELAY_IMAGE"
```

Docker 会自动选择 `linux/amd64` 或 `linux/arm64`。保留当前终端的 `RELAY_IMAGE` 设置，按网络模式选择一条启动命令。

| 网络 | 启动命令 |
|---|---|
| 默认桥接 | `docker compose up -d --no-build` |
| Linux host | `docker compose -f compose.host.yaml up -d --no-build` |

两份 Compose 都保留 `pull_policy: never`，请先拉取镜像。新终端执行 Compose 命令前需要重新指定 `RELAY_IMAGE`，也可以在部署平台持久设置该变量。固定版本可用 `:v1.2.3`，跟随正式版可用 `:latest`。升级时重新拉取并执行同一启动命令，沿用原 Compose 项目名和 `relay-data` 卷。切回本地构建或离线镜像前执行 `unset RELAY_IMAGE`。

### 从源码构建 Docker 镜像

在 `dsh-remote` 源码根目录构建独立镜像可用 `docker build -t dsh-remote-relay:local .`。使用 Compose 时直接选用以下一种方式即可。

| 网络 | 启动命令 | 宿主机回源 |
|---|---|---|
| 默认桥接 | `docker compose up -d --build` | 仅发布 `127.0.0.1:18731` |
| Linux host | `docker compose -f compose.host.yaml up -d --build` | 进程直接监听 `127.0.0.1:18731` |

`RELAY_PORT` 可改默认回源端口，修改后重新创建容器并同步调整 Lucky。公网 HTTPS/WSS 仍可使用 `443`。容器内程序位于 `/app/relay/`，工作目录与 `RELAY_DATA_DIR` 均为 `/data`。命名卷 `relay-data` 保存 `host.json`，请保留该卷。单台与多台 Relay 共用同一镜像。

### 使用 Actions 离线镜像

从 [GitHub Actions 构建产物](../README.md#github-actions-构建) 下载与中继服务器 CPU 架构匹配的 ZIP 并解压。以下示例适用于 Linux x86-64，在解压目录执行。ARM64 服务器将文件名中的 `amd64` 换成 `arm64`。

```sh
docker load --input dsh-remote-relay-linux-amd64.tar
```

镜像标签为 `dsh-remote-relay:local`，与随附的两份 Compose 文件一致。按网络模式选择一条启动命令。升级已有部署时沿用原来的 Compose 项目名，确保继续使用原登记数据卷。

| 网络 | 离线启动命令 |
|---|---|
| 默认桥接 | `docker compose up -d --no-build` |
| Linux host | `docker compose -f compose.host.yaml up -d --no-build` |

### 直接运行 Node.js

`relay/` 带有独立 `package.json`，要求 Node.js 22.19 或更新版本和声明的 `ws` 依赖。依赖就绪后，在 `relay/` 目录执行 `node index.js`。默认监听 `127.0.0.1:18731`，数据目录为当前工作目录下的 `./data`。可通过 `RELAY_HOST`、`RELAY_PORT`、`RELAY_DATA_DIR` 设置，或使用 `node index.js ../docker/relay.example.json` 指定[配置文件](../docker/relay.example.json)。环境变量优先。

### Lucky 反向代理

1. 每台服务器配置自己的浏览器域名，例如 `a.remote.example.org`。将整个 HTTPS 站点转发到 `http://127.0.0.1:18731`。Lucky 需要能访问宿主机的回环地址。若它在隔离的桥接容器中，容器内回环指向自身，需要安排可达的受保护回源网络。
2. 保留原始路径、`Host`、`Origin` 和 Cookie。支持 HTTP/1.1 WebSocket 升级，包括主机连接 `/.well-known/dsh-remote/host` 和浏览器 `/api/remote.mux`。主机连接不带浏览器 `Origin`，反代不要补写该头。关闭页面与接口缓存，避免记录 Cookie、请求正文或响应正文。
3. 如果 `servername` 与浏览器域名不同，需要同时为主机连接域名提供匹配的证书和同一 Relay 的回源规则。保留主机发来的 `Host`，包括非默认端口。Lucky 和 Relay 可以看到经过它们的网页内容，仅部署在自己信任的服务器上。

## 2. 发布 Pages

单台 Relay 直接作为入口时可跳过本节。多节点部署只需在 Cloudflare Pages 项目中设置 `RELAY_ORIGINS`，无需编辑 ZIP 内的文件。

1. 将新版 Release 的 Pages ZIP 部署到站点根目录。手动从源码上传时只选 `pages/` 下的 `index.html`、`style.css`、`main.js`、`entry.js`、`_headers`、`_worker.js` 和 `_routes.json`。无需本地构建、单独创建 Worker 项目或配置 KV。
2. 在 Cloudflare 的 **Workers & Pages → 对应 Pages 项目 → 设置 → 变量和机密** 中，为生产环境添加文本变量 `RELAY_ORIGINS`。预览环境需要单独配置。填写 1～12 个浏览器可访问的 HTTPS 源，与插件的 `relay.nodes[].origin` 一致。可用逗号或换行分隔，也兼容 JSON 数组。
3. 保存变量后重新部署，打开 `https://remote-entry.example.org/nodes.json`（替换成自己的域名），应返回去重后的节点数组。更新节点同样需要重新部署，上传包可以保持原样。

例如，将 `RELAY_ORIGINS` 的值填为以下一行。

```text
https://a.remote.example.org,https://b.remote.example.org
```

Pages 的 `_worker.js` 只处理 `/nodes.json`，其他资源由 Pages 静态托管。**节点地址会公开**，请只填浏览器访问地址，不要放入密钥、登记码或含凭据的链接。入口域名应与节点、直连和管理域名分开。请使用稳定的 `pages.dev` 地址或自己的独立域名，只允许受信任的人员发布入口代码。

旧的纯静态站点仍可自备 [nodes.json](../pages/nodes.json)，填写如 `["https://a.remote.example.org","https://b.remote.example.org"]` 的数组。新版 ZIP 不含此文件。只有未定义 `RELAY_ORIGINS` 时才尝试读取自备文件，变量为空、格式错误或指向入口自身时返回 `503`。旧版 ZIP 没有 `_worker.js`，使用环境变量前需更新 Pages 包。

## 3. 在 DSH 配置并登记主机

新安装时，打开「设置 → 远程访问」。**只使用 Relay 时，请先取消全部预选的内网 IP。** 展开「同机反代与 Relay」，在「Relay 节点」填写浏览器访问地址。使用 Pages 时，可直接粘贴 `RELAY_ORIGINS` 的值（逗号、换行或 JSON 数组），再在「Pages 入口」填写 Pages 站点的 HTTPS 源。保存后节点按首次出现的顺序去重，每行显示一个。点击「开启远程访问」后才会连接中继。数据目录与原版 DSH 的 `trustedHosts` 设置见[首次开启说明](../README.md#插件部署与首次开启)。

下文提供固定 YAML 配置示例。若宿主已指定入口，页面使用文件中的配置。

### 单台 Relay

自定义 `deviceFile` 时请填写主机上的绝对路径。在 DSH `client-connection` 的 `config.trustedHosts` 中加入浏览器使用的 `relay.example.org`。若公网端口为 `8443`，则填写 `relay.example.org:8443`，并在 `origin` 中带上端口。

```yaml
- id: dsh-remote
  config:
    deviceFile: D:/DshRemoteData/devices.json
    relay:
      origin: https://relay.example.org
```

默认情况下，主机也通过该域名和端口连接中继。若主机连接地址与浏览器域名不同，在 `relay` 下与 `origin` 同级填写 `host`、`port` 和 `servername`，含义见下表。

也可以保留 `relay.nodes` 数组，仅配置一个带 `origin` 的节点。此时连接参数填写在节点内。旧配置使用顶层 `relay.origin` 和单个不带 `origin` 的节点仍然有效。两处都填写 `origin` 时必须一致。已指定 `pagesOrigin` 的单节点部署仍使用 Pages 入口。

原有配置可以继续使用。改用简写后，请在「设置 → 远程访问」重新开启一次。保持浏览器入口的协议、域名和端口不变，沿用原浏览器及其站点存储、`deviceFile` 和对应的主机私钥文件，同一台中继可继续使用原主机登记和已批准的浏览器授权。

### Pages 选线

```yaml
- id: dsh-remote
  config:
    deviceFile: D:/DshRemoteData/devices.json
    relay:
      pagesOrigin: https://remote-entry.example.org
      nodes:
        - origin: https://a.remote.example.org
          host: uplink-a.example.net
          port: 443
          servername: control-a.example.net
        - origin: https://b.remote.example.org
```

DSH `client-connection` 的 `config.trustedHosts` 加入 `a.remote.example.org`、`b.remote.example.org`。页面入口只做选线，无需加入该列表。

| 字段 | 节点 A 的用途 | 省略时 |
|---|---|---|
| `origin` | 浏览器打开 `https://a.remote.example.org` | Pages 模式每个节点必填 |
| `host` | 主机实际连接 `uplink-a.example.net` | `origin` 的主机名 |
| `port` | 主机连接 Lucky 的端口 `443` | `origin` 的端口，默认 `443` |
| `servername` | WSS 的 `Host`、TLS SNI 和证书校验名称 `control-a.example.net` | `host` |

### 登记主机

1. 在[原版 DSH 管理页面](../README.md#云端管理)的「设置 → 远程访问」开启入口。选择等待登记的节点，点击「生成主机登记码」。主机在本地生成并保存私钥，登记码绑定公钥和目标中继，5 分钟内有效。请确保主机和中继时间同步。
2. 在目标中继服务器运行下表对应的登记命令，按提示粘贴该码。每个节点单独登记。普通公网访客无法发起主机绑定。
3. 主机自动重连，通过签名验证后，Relay 只保留主机公钥。对比状态命令与设置页的公钥指纹，确认节点显示「已连接」。之后重启复用主机身份和中继数据卷。

| 部署方式 | 登记命令 | 查看公钥指纹 |
|---|---|---|
| Compose 桥接 | `docker compose exec relay node /app/relay/pair.js` | `docker compose exec relay node /app/relay/pair.js --status` |
| Compose host | `docker compose -f compose.host.yaml exec relay node /app/relay/pair.js` | `docker compose -f compose.host.yaml exec relay node /app/relay/pair.js --status` |
| Node.js | `node pair.js` | `node pair.js --status` |

Node.js 管理命令使用 `RELAY_DATA_DIR` 或 `./data`。请与服务使用同一工作目录和数据目录。如果只在 JSON 中指定了自定义 `dataDir`，管理命令也要用 `RELAY_DATA_DIR` 指向它。

## 4. 批准浏览器与切换线路

- 在 Relay 入口点击「生成浏览器配对链接」。从目标浏览器扫码或打开链接，在 120 秒内核对六位数字并通过原版 DSH 管理页批准。新邀请会取消旧邀请和待批准申请。
- 浏览器在入口站点的 IndexedDB 中保存不可导出的设备私钥，主机保存公钥。已批准的浏览器直接打开原入口即可。单台部署打开 Relay 域名，选线部署打开 Pages 域名。重启、关闭再开启或在同一 Pages 入口切换节点均保留授权，直到手动删除。
- 清除入口存储、更换浏览器配置或入口域名后需要重新配对。从单台 Relay 迁移到新的 Pages 域名时，也需要在新入口配对一次。聊天草稿和其他站点偏好按节点域名隔离。
- 主机在线时，节点的 `/.well-known/dsh-remote/health` 应返回 HTTP `204`。若返回 `503`，核对主机是否已连接、代理是否允许 WSS、登记命令是否使用正确的数据目录。若进入原版 Web 后收到 `403`，检查 `trustedHosts`、原始 `Host` 和 `Origin`。
- 删除设备后它的所有中继连接都会断开。该操作只撤销 Relay 授权。若要同时关闭其他访问方式，请调整反代访问策略和 `lan.allowIps`。

## 兼容旧部署

旧版源码 `relay.js` 与 `worker/` 保留。`relay.workerOrigin` 仍可指定旧选线入口。旧版 mTLS 部署保留 `relay.client`、`relay.nodes`、原有独立客户端 CA 和服务端证书，按原设置使用 `tlsTermination: proxy` 或 `plugin`。旧版服务端证书与私钥按 `tls.reloadIntervalMs` 热更新，客户端 CA 在启动时读取。新版镜像只包含 `relay/` 单端口服务。迁移时同步更新插件和反代，移除旧版 `relay.client` 配置，按本文重新登记主机。无需开放旧控制端口 `9443`。
