# 部署到 otisuki.xyz/music

入口是 `https://otisuki.xyz/music/`。Node 仅监听 `127.0.0.1:4188`；现有 Nginx TLS 站点转发 `/music/`，移除此前缀后交给 Node。其他站点路由与证书保持现有配置。

2026-11-05 已实际部署，当前版本为 `listentogether-20261106-quality-r014`（2026-11-06升级，R013保留回滚），`listentogether.service` 已启用开机启动并以独立用户运行。首次发布记录见项目 `output/selfhost/installed.json`、`verified.json`；后续升级回执位于服务器对应的 `$TONGPIN_STAGE_ROOT/<stage>/upgraded.json`；下文保留后续维护步骤。运行时需要 Node >=22.13.0（含 `node:sqlite`），服务器已实测 `/usr/local/bin/node` v24.18.0；无需 `npm install`、Vinext、Wrangler 或构建框架依赖。

首次上线验收：159 项测试、24 项公网只读检查通过；HTTPS 登录、迁移歌单、两身份投票与 SSE 更新、QQ 浏览器直连实际播放通过。原首页、Xeno 认证入口和序列工作台保持原有响应。迁移了 3 份个人歌单、4 份音乐库及共享房间，没有迁移本机会话或平台凭据；验证后恢复原曲和暂停 40.434 秒的进度，临时歌单/测试会话已清理。

网易云当前《Calc.》在服务器出口返回不可播放权限，同期本机可播；与出口或地区差异一致，不以第三方解析替代。两个平台的线上二维码均已取得并进入 waiting，真人扫码后的会员 FLAC/Hi-Res 尚未验收。物理设备声学同步、后台与锁屏播放仍需另行验收。

R008 登录诊断修复：178 项测试通过。网易云真实确认后返回 `8821`，仍未取得授权；其风险跳转不是已核验可完成的验证码入口，不能承诺打开即登录。UI 明确平台限制，无合法入口时不显示“已完成验证”按钮。已修复 parent-domain Cookie 接收、终态与临时错误区分；静态文件 no-store，浏览器主 UI 打成单个带内容 hash 的 ESM 文件，避免 CDN/浏览器残留旧模块。升级保留线上数据库与账号目录，只重启 listentogether 服务。

R009：197 项测试与语法检查通过。补齐真实浏览器设备 SDK → 官方设备 Cookie → 同会话扫码链路，以及真人官方验证码后继续原 QR 的候选流程。生产 NetEase 缺真实设备上下文时不回退旧流程；QQ 保持原接口。本机隔离 4191 已实际完成 SDK/官方设备会话/新版二维码/等待状态，测试码已取消；公网已部署并保留用户数据，真人授权与无损仍按实际结果验收。

R010：R009 取码后真人 iPhone 授权页出现“操作失败”，不是已完成验证。恢复此前能确认的官方 `/login?codekey&chainId` 兼容入口，移除 scanlogin 页专属参数；保留设备会话、真实令牌、原链和授权条件。197 项测试/语法检查通过，仍需真人确认最终结果。

## 离线打包

在 `web/` 运行：

```sh
node scripts/package-selfhost.mjs
```

默认写入 `output/selfhost/`。可用 `--out /absolute/directory --name listentogether-20261105-001` 指定输出。生成 tar.gz、SHA-256 校验文件和文件清单；清单记录浏览器 bundle 的内容 hash，打包后的 music.html 引用该文件。相同版本名不覆盖已有产物。

包内包含 `public/`、从 `server/local-server.js` 追踪的服务端模块、`drizzle/*.sql` 和生成的最小 `type: module` package.json。网易云 Enhanced 的扫码、账号查询和歌曲地址模块在构建时打入服务端适配器，并附带许可证及其读取的数据文件。构建 Folia 需要 Node.js 24 或以上，生成的部署包仍可在 Node.js 22.13 或以上直接运行，无需安装 npm 包。包内没有 `.local/`、原数据库、环境配置、Cookie、账号密钥、`node_modules/`、`.git/` 或框架依赖。打包遇到符号链接、其他外部 npm 服务端依赖或未知静态资源类型会停止。

数据库迁移文件随代码打包；现有房间和个人歌单数据的迁移另行处理。不要把开发机的完整 `.local/` 复制为线上初始化步骤。

## 服务器布局

| 路径 | 用途 |
| --- | --- |
| `/opt/listentogether/releases/<release>/` | root 管理的只读代码版本 |
| `/opt/listentogether/current` | 指向当前代码版本的符号链接 |
| `/etc/listentogether/listentogether.env` | root 管理、权限 600 的环境配置 |
| `/var/lib/listentogether/tongpin.sqlite` | 持久化房间、个人歌单、会话 |
| `/var/lib/listentogether/music-accounts/` | 已连接平台账号的加密文件与本机密钥 |

服务使用独立系统用户和组 `listentogether`，数据目录归该用户所有、权限 700；代码归 root 所有，服务用户只读。按现场系统创建用户和目录，模板不自动改动服务器。

上传产物后先在对应目录校验，再解压到 `releases/`：

```sh
sha256sum -c listentogether-20261105-001.tar.gz.sha256
sudo tar -xzf listentogether-20261105-001.tar.gz -C /opt/listentogether/releases
```

参考 `deploy/listentogether.env.example` 创建私有环境文件；设置实际白名单。`TONGPIN_DB_PATH` 必须指向版本目录之外。账号文件自动放在数据库相邻的 `music-accounts/` 中，不需要用户复制平台 Cookie。

`PUBLIC_ORIGIN=https://otisuki.xyz` 固定外部 HTTPS 来源；`COOKIE_PATH=/music/` 与独立 `SESSION_COOKIE_NAME=tongpin_music_sid` 限定 Cookie 发送路径并避免同名冲突，`HOMEPAGE=music.html` 将内部 `/` 入口指向主 UI。Cookie Path 不构成同域应用之间的安全隔离。内部仍使用根路由，不设置 BASE_PATH；外部前缀由页面相对路径和 Nginx 去前缀处理。

### 注册、登录与一起听

用户可直接注册昵称。正式服务启用 `PUBLIC_ORIGIN` 后使用浏览器或 App 的设备凭据验证登录。新账号绑定注册设备，旧账号的有效会话在载入首页时绑定当前设备。重新登录需要保留凭据。同一账号的多个已有会话可分别完成绑定。

旧 App 如果已经打开旧站点口令页，填写任意内容即可进入注册页。兼容接口仅返回页面可以继续的状态。

完整版 Web 和 Android 默认显示个人首页。一起听房间由用户创建，房间口令用于直接加入房间。同一口令只对应一个有效房间。房间连续 72 小时无人使用后过期，并由自托管服务清理。部署时先升级服务端，再分发支持个人首页的 APK 或签名网页资源。

会员增益默认关闭。提供者在房间内阅读声明、确认具有授权并按平台开启后，服务端才核验本人会员身份。授权限本次会话和房间，离房后重新确认。听众优先用自己的完整音源，本机无法取得完整版本时，服务器会从在线会员中随机选择并验证同一首当前歌曲。平台登录凭据只在服务器端使用，房间状态不包含音源地址，音频由客户端直连平台。退出、解绑或会员复查不通过会停止新的共享发放。已签发地址的有效期由音乐平台控制。

将 `deploy/listentogether.service` 安装到 `/etc/systemd/system/`。`StateDirectory` 配合独立用户创建数据目录；应用只可写 `/var/lib/listentogether`。以后若 Node 路径变化，应同时更新 `ExecStart` 并重新核验版本。

```sh
sudo ln -s /opt/listentogether/releases/listentogether-20261105-001 /opt/listentogether/current
sudo systemctl daemon-reload
sudo systemctl enable --now listentogether
sudo systemctl status listentogether --no-pager
```

首次部署使用上述 `ln -s`；已有 `current` 时按下方升级流程切换。不要覆盖既有链接或数据目录。

### 与 Xeno 联动

同机部署时，使用 `openssl rand -hex 32` 生成独立的 `LISTEN_TOGETHER_XENO_TOKEN`，放入 ListenTogether 和 Xeno 各自的私有环境配置。Xeno 直连 `http://127.0.0.1:4188`，凭专用令牌搜索网易云或 QQ 音乐并写入共享房间队列。

Xeno 的 `/正在播放` 和 `/playing` 通过 `GET /api/xeno/playing` 读取当前曲目、服务端播放进度和下一首歌。ListenTogether 每轮切歌投票的第一票成功保存后产生通知事件，并记录当时待播队列的第一首歌。事件超过两分钟会跳过。联动默认关闭，接口仅接受不经反向代理的回环请求。

多房间部署可在 ListenTogether 的私有环境配置中设置 `LISTEN_TOGETHER_XENO_ROOM_ID`，使用目标房间的 ID。点歌、播放查询与切歌通知会使用同一房间。省略此项时沿用旧共享房间。指定房间不存在或已过期时，联动会返回房间不可用。

## 现有 Nginx 站点

只将 `deploy/nginx-music.conf` 的 location 片段加入 **现有 otisuki.xyz 的 TLS server 块**，或在该块内 include。不要拿片段替换整个站点文件。检查已有 `/music` location 冲突，保留其他应用、证书与默认路由。

`proxy_pass` 末尾 `/` 用于去除 `/music/`；页面资源与 API 必须使用 `/music/` 外部前缀。模板禁用代理缓存、缓冲和上游压缩，保证 SSE 流式响应，并转发原始 Host 与 HTTPS 协议。Node 的可信反代设置必须与这个监听地址配套；只有 Nginx 应能访问该 loopback 端口。

### 部署脚本的本机配置

在服务器上用仅限管理员读取的私有文件设置下列环境变量，权限设为 `600`。运行脚本前在同一个管理员 shell 中加载该文件。下表中的站点及路由变量须填写实际配置文件的绝对路径，不要提交到仓库。站点文件名如含服务器 IP，直接填写完整路径。

| 环境变量 | 用途 |
| --- | --- |
| `TONGPIN_STAGE_ROOT` | 五个发布脚本共用的私有暂存根目录，默认 `/root/release-staging`。必须是 `/root` 下已存在的独立目录。每次发布使用其子目录，禁止将根目录本身或解析后越界的路径作为发布目录。 |
| `TONGPIN_NGINX_BIN` | 首次安装和首次切换使用的 Nginx 可执行文件，默认 `/usr/sbin/nginx`。应与当前运行的 Nginx 一致。 |
| `TONGPIN_NGINX_VHOST` | 必填，承载现有 TLS 站点的配置文件。 |
| `TONGPIN_NGINX_ANCHOR` | 必填，现有站点中作为插入位置的 include 文件路径。首次安装与首次切换要求该行恰好出现一次，格式为四个空格、`include`、空格、文件绝对路径、分号和换行。 |
| `TONGPIN_PROTECTED_ROUTE_1`、`TONGPIN_PROTECTED_ROUTE_2` | 均必填，另两个需保护的现有路由配置文件。 |

三个 `*-selfhost.py` 脚本均要求上述站点与三份路由配置为不同的现有普通文件，不接受符号链接。首次安装和切换只在锚点后插入 `/etc/listentogether/nginx-music.conf`，变更前复查站点内容，并对三份既有路由核对摘要。日常升级另保护站点文件及同频的配置，合计核对五份文件。两个 Android 发布脚本只使用暂存根目录变量。

确认配置正确后，先检查配置，再让当前 Nginx 主进程平滑重载。

```sh
nginx_bin="${TONGPIN_NGINX_BIN-/usr/sbin/nginx}"
sudo "$nginx_bin" -t && sudo "$nginx_bin" -s reload
```

### 可选的直连 HTTPS 入口

`https://music-direct.otisuki.xyz/music/` 使用独立 Nginx 站点和现有 Node 服务。它复用 `/etc/listentogether/nginx-music.conf`，使用同一个房间和音乐库。浏览器 Cookie 仍按主机隔离，首次从另一个域名进入需要登录，音乐平台授权也按同频会话隔离。主域名继续使用 `PUBLIC_ORIGIN=https://otisuki.xyz`。

1. 在 `http` 上下文加入 [直连站点模板](../deploy/nginx-music-direct.conf.example)，用现有 TLS 站点的 `ssl_certificate` 和 `ssl_certificate_key` 路径替换占位值。确认公开证书覆盖 `music-direct.otisuki.xyz`，并继续沿用该证书的续签与 Nginx reload 流程。使用新版 [共用路由](../deploy/nginx-music.conf) 并执行上面的 Nginx 配置检查及 reload。
2. 确认 Nginx 已编译 `--with-http_realip_module`。直连站点只信任 Unix socket，公网 TCP 连接使用实际对端 IP。若主站配置了 `CF-Connecting-IP`，其 `set_real_ip_from` 只应包含信任的 Cloudflare 代理地址。共用路由覆盖传给 Node 的转发地址并移除原始来源头。
3. 在私有环境文件加 `PUBLIC_DIRECT_ORIGIN=https://music-direct.otisuki.xyz`，重启 `listentogether`，保留现有数据库和账号目录。先用 `curl --resolve` 验证源站，再为 `music-direct.otisuki.xyz` 添加指向源站的 DNS-only A 记录。配置 AAAA 时需同时启用并验证对应的 IPv6 监听。

```sh
curl --resolve "music-direct.otisuki.xyz:443:${origin_ip}" https://music-direct.otisuki.xyz/music/api/session
node deploy/verify-selfhost.mjs https://music-direct.otisuki.xyz/music/
```

`origin_ip` 是管理员设置的源站 IPv4 地址。检查两个 HTTPS 入口、直连 `/music` 跳转仍留在直连域名，以及直连域名根路径与其他应用路径返回 404。需要撤销直连时，移除新 DNS 记录和独立站点，清除 `PUBLIC_DIRECT_ORIGIN` 后按原流程 reload Nginx、重启同频。

没有可复用的公开证书时，可以先启用模板的 HTTP 块与 DNS-only A 记录。创建 `/var/lib/letsencrypt/.well-known/acme-challenge` 并保持公网 TCP 80 可达，用 `certbot certonly --webroot -w /var/lib/letsencrypt -d music-direct.otisuki.xyz` 签发。将 TLS 块改为使用 `/etc/letsencrypt/live/music-direct.otisuki.xyz/fullchain.pem` 和同目录 `privkey.pem`，再启用 TLS。续期成功后 reload Nginx。

## 服务器 APK 更新

主站与直连站通过 `/music/downloads/android-update.json` 提供直连发行包的版本清单。清单引用按版本码与文件摘要命名的 APK。`/music/downloads/Tongpin-Android-latest.apk` 始终指向当前 APK。Nginx 从 `/opt/listentogether/android-updates/current` 提供这些公开资源，APK 发布独立于网页和房间服务。

第一次配置时，将 `deploy/nginx-android-updates.conf` 安装到 `/etc/listentogether/nginx-android-updates.d/downloads.conf`。共用的 `nginx-music.conf` 包含该目录的配置。先激活一版更新，再运行 `nginx -t` 检查并平滑 reload。两站均应能访问清单和安装包，房间的准入校验继续由原 API 执行。

每次发布先提高 `versionCode`，用已有签名构建直连 APK。在 `web` 目录准备更新资产。

```sh
node scripts/prepare-android-update.mjs NEW.apk PUBLISHED.apk output/mobile/update-next '本次更新说明'
```

`PUBLISHED.apk` 是目前线上分发的安装包。准备脚本读取 APK 中的版本与最低 Android 要求，核验两包的签名及新包的直连渠道。将输出目录中的清单、APK 和 `deploy/publish-android-update.py` 上传到服务器的私有发布目录，再使用准备回执中的 `manifestSha256` 和 `previousSha256` 执行发布。

```sh
stage="${TONGPIN_STAGE_ROOT-/root/release-staging}/android-update-next"
python3 "$stage/publish-android-update.py" \
  --stage "$stage" \
  --manifest-sha256 MANIFEST_SHA256 \
  --previous-sha256 PREVIOUS_APK_SHA256
```

发布脚本复核 APK 字节与现网基线后，原子切换清单和下载入口。已分发的版本化路径继续可下载，收到旧提示的设备仍可完成下载。同一版本的重复发布可重试，修复版使用更高版本码。发布后用两个公网域名分别检查清单及 APK 摘要。

### 房间邀请唤起 Android

从 1.3.9 起，房间的「复制邀请」会生成带口令的 HTTPS 链接。首次启用时，先部署包含 `public/join.html` 和 `public/android-assetlinks.json` 的 Web 版本。在主站和直连站共用的 `/etc/listentogether/nginx-music.conf` 中合入仓库同名配置的精确路径 `location = /.well-known/assetlinks.json`，运行 `nginx -t` 后平滑 reload。常规 `upgrade-selfhost.py` 只替换应用版本，现有站点需要单独合入这段 Nginx 配置。

分别从公网请求两个域名的 `https://域名/.well-known/assetlinks.json`，两者均应直接返回 HTTP 200 和 JSON。检查其中的包名与实际分发 APK 的签名指纹。最后在安装该 APK 的 Android 设备上从聊天或浏览器点一条房间邀请，确认打开对应房间的加入弹窗，再点普通音乐网页确认仍由浏览器打开。

## Android 网页资源更新

Android 1.2.0 起可独立发布整套网页资源。发布包从 Gradle 同步后的 `tongpin-web` 目录生成，带 Android 页面标记和安全区样式。网页修订号独立于 APK 版本码。兼容范围由资源清单指定，新 APK 可通过 `-PtongpinWebBaselineRevision` 内置同一修订号。

```sh
(cd mobile/android && ./gradlew :app:syncDebugLocalWebAssets)
node scripts/prepare-android-web-update.mjs \
  mobile/android/app/build/generated/assets/syncDebugLocalWebAssets/tongpin-web \
  output/mobile/web-update-8 8 1.2.4 41 45 '网页更新说明'
```

签名私钥默认从本机 `.local/android-web-update-signing.pem` 读取，也可用 `TONGPIN_WEB_UPDATE_SIGNING_KEY` 指定。APK 固定对应公钥。将脚本生成的两个域名清单、ZIP、公钥和 `deploy/publish-android-web-update.py` 上传到服务器私有发布目录，然后运行发布脚本并传入 `--stage`。脚本验签、核对 ZIP 并原子切换 `/opt/listentogether/android-web-updates/current`，保留上一次分发的 ZIP。

准备清单时先核对线上 `webRevision` 和目标 APK 构建时的 `tongpinWebBaselineRevision`，新修订号应高于两者的最大值。仅比线上清单加一，可能与 APK 已内置的修订号相同，设备会显示“当前已是最新版本”。例如已发行 APK 1.2.4 的版本码为 45、内置网页修订号为 7，下一次网页更新使用 8。

准备清单时先核对当前线上兼容范围，在受支持的旧 APK 和最新 APK 上验证资源加载、原生桥接及本次修改涉及的功能；上例的 `41 45` 表示验证覆盖 APK 版本码 41 至 45，不应仅因最新 APK 是 45 就把最小值也填成 45。网页更新仍通过客户端提示并由用户点击确认安装，不做静默替换。

Folia 网页资源需要新版 Android 壳。包含 `folia/` 的签名包应以首个实际发行且通过验证的兼容 APK 版本码起算。发布 Web 或 APK 时，确保「关于 → 开源许可证与源码」提供此版对应的下载。Web 自托管包会生成 `/music/listentogether-source.tar.gz`，其中的 Folia 构建说明引用固定的上游提交。发布 APK 或热更新时，若对应源码与当前 Web 不同，应额外保留与该 APK 或热更新匹配的源码包并把下载链接放在该版本的发布说明中。

包含新版更新协调逻辑的 APK 在同时发现 APK 更新和兼容网页更新时，先提示并下载网页更新。启动时更新会校验并打开新版网页，运行中更新仍在下次打开时生效；后续检查跳过已下载的网页修订后，仍可提示 APK 更新。该优先级属于原生壳逻辑，网页包无法修改已安装旧壳的行为。旧壳若仍优先显示 APK 更新，本次发布需单独安排网页更新的过渡窗口，并验证旧 APK 实际能够收到、确认并应用网页包。

发布脚本默认拒绝相对当前清单提高最小 APK 版本码或降低最大 APK 版本码。以后确有原生接口变动、确认旧 APK 不兼容时，才在发布命令中明确附加 `--allow-compatibility-narrowing '原生接口变动及验证结果说明'`；空白理由无效，脚本会在标准错误输出中列出前后范围和理由。

首次部署把 `deploy/nginx-android-web-updates.conf` 安装到 `/etc/listentogether/nginx-android-updates.d/web-updates.conf`。通过 `nginx -t` 后平滑 reload，核对两个域名的 `/music/android-web-updates/manifest.json` 和清单对应的 ZIP。

## 独立数据备份与升级

代码包不备份用户数据。升级前记录 `readlink /opt/listentogether/current`，停止服务后单独备份业务数据与环境配置，再启动服务或切换版本。长期业务备份仅保存 SQLite 主文件及其 WAL、账号密钥与授权文件、环境配置。短暂停服可让 SQLite 主文件、WAL 与加密账号文件保持一致；不要只在运行中复制主 `.sqlite` 文件。

```sh
sudo systemctl stop listentogether
sudo tar -czf /var/backups/listentogether-before-upgrade.tar.gz --exclude='var/lib/listentogether/diagnostics' -C / var/lib/listentogether etc/listentogether/listentogether.env
sudo chmod 600 /var/backups/listentogether-before-upgrade.tar.gz
sudo systemctl start listentogether
```

备份名应为每次升级的唯一名称。若备份失败，应先恢复原服务并处理错误。备份包含账号加密密钥及平台会话，按私有数据保管；`accounts.enc` 与 `accounts.key` 应成对备份和恢复。

上述命令排除整个 `diagnostics/` 目录，包括 JSONL 和临时文件。在线诊断日志保留 48 小时，过期记录每小时自动清理，诊断不纳入长期备份。历史备份若已包含诊断，管理员需按日志的 48 小时期限移除旧副本；应用的清理范围为在线诊断目录，无法扫描或清理系统备份及其他外部复制品。

用户点击「我的 → Bug 反馈」后，服务器会在同一诊断目录保存一条带 `kind: "playback-feedback"` 的 JSONL 记录。每个登录账号每两分钟可提交一次，Web 和 APK 共用此限额。记录包含提交时的播放状态及可用的近期故障快照，沿用上述保留期限。

上传并校验新代码后，用新链接原子替换 `current`：

```sh
sudo ln -s /opt/listentogether/releases/listentogether-20261105-002 /opt/listentogether/current.next
sudo mv -Tf /opt/listentogether/current.next /opt/listentogether/current
sudo systemctl restart listentogether
```

验证失败时同样将 `current` 切回上一版本并重启。先确认旧代码兼容现有数据库迁移；需要回滚数据时停服恢复升级前的数据与密钥，并恢复正确属主、权限。恢复旧数据会撤销备份之后的变化。每次升级保留上一代码目录及相应数据备份，验收后再清理。

本次首次上线前发现并修复了 macOS tar 的 AppleDouble 附加文件，以及符号链接启动时入口识别的问题。R001/R002 是未公开的准备快照，不是可用回滚版本；以后从 R003 或更新版本开始保留已验收版本。`install-selfhost.py` / `promote-selfhost.py` 是本次定向操作回执对应的脚本，不应作为通用脚本盲目重放。

## 验证范围

### 多人低 I/O 后端 R024（2026-11-07）

R024 使用进程内在线状态和现有 SSE 推送。持续播放靠服务端时间锚点与浏览器时钟推进；在线心跳、SSE 周期读取不再更新 SQLite 的 `sessions.last_seen`。该列在本运行时只保留登录时刻，不能用来查询实时在线状态。每次鉴权仍查询持久会话；成员列表另用只读查询过滤已撤销和到期会话。重启后在线状态由连接和心跳重新建立，登录、歌单、收藏及房间仍从原数据库恢复。独立的通用 D1 环境未提供 `PRESENCE` 时保留原有数据库在线机制。

SQLite 在一个独立 Worker 中运行，保留 WAL 和 `synchronous=FULL`；点歌、投票、播放/暂停、跳转、歌单和收藏仍在提交完成后才确认成功。已有房间和音乐库先读取，缺少时才初始化；重复的同一历史记录不再更新。房间操作在进程内排队，跨写入者仍由 revision CAS 保护；SSE 刷新合并排队，数据库请求最多积压512项，避免慢盘时无限积压。慢盘仍可能拖延依赖数据库的接口；独立线程主要避免同步 SQLite 卡住整个 HTTP 事件循环。[SQLite WAL 说明](https://sqlite.org/wal.html)、[Node Worker 说明](https://nodejs.org/docs/latest-v24.x/api/worker_threads.html)。

验证包含12个隔离身份：多数阈值7，7个并发投票恰好切歌一次；所有会话收到一致房间状态。服务器实际 Node v24.18.0、独立 `listentogether` 用户、内存测试库下，12个 HTTP/SSE 会话也通过同样验证，未连接或更改生产房间。正式白名单仍由既有配置决定，测试身份不写入生产配置。

本机预热后对照：12个独立 SSE 页面、1秒服务端周期、15秒客户端心跳，各测20秒。旧版252次数据库行更新、WAL增长2,076,512字节；R024两者均为0。两者均为 WAL/FULL。结果只代表无点歌操作的在线场景，不能外推为业务操作不写盘或整台服务器压力清零；单次CPU/RSS样本不作为稳态优化结论。完整435项测试通过，另有写锁阻塞时静态页面仍可响应、持久化/重启、撤销授权和多人投票检查。

可复测命令：`node scripts/benchmark-local-io.mjs --clients 12 --seconds 20 --out output/local-io-benchmark.json`。加 `--baseline /absolute/path/to/old-runtime` 可按顺序比较两版。脚本仅使用临时数据库、模拟身份和本机 HTTP，不读取生产数据或调用音源。原始报告 `output/low-io-r024-benchmark.json`，测试日志 `output/low-io-r024-tests.log`；正式发布结果以 `output/selfhost/low-io-r024-*.json` 回执为准。

从可访问网站的电脑运行：

```sh
node deploy/verify-selfhost.mjs https://otisuki.xyz/music/
```

脚本只做 GET：入口、CSS、JS 及模块导入、匿名 session、受鉴权保护的 API/SSE 入口、私有文件路径不可访问。它不登录、不创建扫码流程、不改房间或歌单。对本机临时服务可传 `--allow-http`。

随后在手机与电脑实际检查登录、两人同房间、SSE 重连、歌单导入、播放与投票；扫码后的真实会员音源和设备出声同步需分别验收。匿名 GET 检查不能证明这些行为。房间身份仍是白名单用户名选择，平台会员登录是独立扫码会话；重启会取消尚未完成的二维码流程，已授权会话由独立数据目录保存。
