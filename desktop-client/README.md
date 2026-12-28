# 同频桌面端 · Windows x64 / macOS

## 2.2.0（构建 67）

在仓库根目录安装 Web 依赖，使用项目要求的 Node.js 和 Git。运行 `npm run check` 和 `npm test --prefix desktop-client`。进入 `desktop-client`，执行 `node prepare.cjs` 和 `npm run bundle:local`，使用全新输出目录构建。打包时 `renderer.mjs` 把 `renderer.patch` 应用于网页源码的独立副本，加入桌面小组件、菜单栏歌词、歌词窗口和断线重试。若网页入口结构变动导致补丁冲突，先合并相应的桌面逻辑，再运行桌面测试。

正式站账号模式只打包桌面内置界面。两个平台的安装器源码和构建步骤见 [installers](installers/README.md)。对外发布前核对安装包签名和版本。

## Mac 菜单栏歌词（0.3.4）

默认开启。登录并在本机播放后，系统菜单栏显示当前一句原文。切换应用、最小化、暂停和拖动进度时，沿用主播放器的真实播放时钟和歌词偏移。首句之前、纯音乐和无时间轴时显示曲名。长句自动缩短，悬停查看整行。单击文字返回播放器，右击可隐藏。

Mac 原生「播放」菜单 →「菜单栏歌词」或 ⌘⌥L 切换。独听时也可以从播放器的「桌面歌词」设置单独切换。退出后仅保留布尔开关。切歌、退出登录、无曲目、渲染进程退出或关闭程序会清理状态。菜单栏支持跟随一起听的本机进度，透明悬浮歌词保留原独听限制。Mac 专用的状态项不需要配对、独立音源或额外窗口。

桌面端使用 Electron 的原生窗口和同频的网页播放器。第 12 项的独听歌词时钟与第 19 项的小组件共用主窗口的登录、播放队列与音频输出。窗口布局文件只记住位置，歌词帧直接在同源窗口内写入文本。小组件是独立迷你播放器。服务器照常负责同频账号、平台播放与房间状态。没有启用私人音乐云盘，也没有引入云盘的上传、存储或带宽费用。

## 账号版 0.3.1

默认使用项目 room-invite.js 中的正式同频 HTTPS 根地址。页面、渲染模块、样式和桌面扩展随客户端安装，认证、设备会话、歌单和房间请求使用同频服务。首次启动用原账号登录。账号服务不可用时应重试，不能把密码转发至单机服务或自动注册。网页浏览器和桌面端各有自己的浏览器会话。旧单机资料保存在 userData/local-player，不自动迁移。私人音频云盘和音频上传未接入。

构建前先用原项目的静态构建生成完整播放器，再在 desktop-client 下运行 node offline-build.mjs 和 node prepare.cjs。账号包仅携带 desktop-service/public，不携带服务、数据库或用户资料。node prepare.cjs --standalone 是独立单机实验模式，需要完整 desktop-service。自有站点需在构建时指定可信 HTTPS 根地址，采用同一 API 版本。正式站不得用于本地自动化测试。

## 自动更新

启动和运行每六小时检查一次，同一时刻只做一次请求。更新菜单可手动检查，快捷键 Cmd/Ctrl + Shift + U。独立更新请求不携带账号 cookie。校验签名、站点、桌面通道、壳版本、修订号与 SHA-256 后原子切换清单，下次打开载入。失败或损坏的资源回退内置界面。覆盖范围为同频播放器静态资源，包括登录、歌词、小组件界面。应用主进程、预加载和 Chromium 内核随新的系统安装包升级。

发行操作由发布环境独立执行。在已编译且静态资源齐备的候选中，运行 node release-ui.cjs <正整数修订号> <全新输出目录>，签名材料只通过标准输入提供，公钥与项目已有 Web 更新公钥一致。按 desktop-updates/<壳版本>/ 路径先提供签名清单引用的 .gz 文件，再提供 manifest.json。不要把签名材料或用户数据带入发布目录。启动引导脚本变更须构建新壳。离线验收用一次性测试密钥和临时服务。node --test --test-concurrency=1 policy.test.cjs updates.test.cjs 运行回归。

### 整包更新

native-updates.cjs 同时处理正式桌面应用。Mac 要求 /Applications 中具备 Developer ID 有效签名的 .app，Windows 要求 Squirrel 安装路径及 Update.exe。内置系统更新器按 desktop-updates/native/<platform>-<arch>/ 查询对应的 Squirrel 发行源，Mac 带当前 version 查询参数。下载后随正常退出安装，手动菜单可选择立即重启。正式打包需另配身份签名和对应的安装格式。当前 Mac 本机临时签名和 Windows 便携目录自动使用静态资源通道。

## 使用

- 播放菜单 → 桌面小组件（Ctrl/⌘ + Shift + J）。也可点播放器底栏小组件图标。拖动顶部状态文字移动窗口。支持隐私、亮暗、展开和紧凑、播放、前后切歌、收藏。一起听时沿用切歌投票及本机静音逻辑。主窗口继续管理播放器。
- 本机独听时，播放菜单 → 桌面歌词设置（Ctrl/⌘ + Shift + K）→ 开启透明悬浮窗。也可从播放器「更多」打开。支持双语、逐字、字号、颜色、置顶、锁定与穿透。只有行时间时按字数估算。切换房间、账号、断连或结束会话时关闭歌词。
- 恢复鼠标可在歌词设置中恢复并解锁，或在主窗口「窗口」菜单使用 Ctrl/⌘ + Shift + L 关闭歌词。Ctrl/⌘ + Shift + M 返回主窗口。快捷键在应用内有效。关闭主窗口退出，关闭小组件不关闭歌词。
- 应用沙盒禁用网页 Node、任意弹窗、系统权限和下载。外部授权、第三方登录、系统媒体键和其他窗口流程仍待按平台实测。

## 构建

使用 package.json 固定的 Electron 和 electron-builder。运行 npm run package:win 在 Windows 构建 x64 portable，npm run package:mac 在 Mac 构建应用目录。配置禁止自动上传。正式分发前需升级并复测受支持的运行时，完成签名和平台验收。

已备离线 SDK 时可直接打包，先验证官方运行时来源和完整性。Windows 用 node package-windows.mjs 解压的Windows运行时目录 新的输出目录，生成包含 EXE、DLL、运行时许可和 resources/app 的目录，保持整个目录一起使用。macOS 用 python3 package-mac.py 解压的Mac运行时目录 新的输出目录，需 macOS 上的 ditto、codesign。本地临时签名适合开发机测试，无开发者签名或公证。

## 离线回归

在完整同频副本根目录执行 node --test --test-concurrency=1 desktop-client/policy.test.cjs。对集成候选执行 node desktop-client/verify.mjs 本机Electron可执行文件路径 可选截图目录。此入口仅供独立测试环境，使用随机回环端口、临时数据、隐藏窗口和静音 WAV。测试代码只注入临时拷贝，应用打包清单不含验证脚本。macOS SDK 传入 Electron.app/Contents/MacOS/Electron，Windows 传 electron.exe。

离线 Windows 开发套件另带 Build-Windows.cmd，使用本地准备的匹配 Electron x64 官方 ZIP，核对 SHA256 后组装应用目录，无需安装 Node。


## 本地构建的验证与目录

- node test-host.mjs <Electron 可执行文件> 验证内置服务、临时注册与登录、未授权进程拒绝访问和关闭。node verify.mjs <Electron 可执行文件> 使用独立本机模拟账号、静音 WAV 和测试歌词，检查三个窗口、暂停、隐私、尺寸及歌词高亮。二者只在本机临时用户目录内运行，不包含真实服务登录。测试需 Node 22.13 以上，按项目约定使用限流脚本。
- 选配酷狗组件缺失时相关功能遵循项目原有降级逻辑。当前固定运行时用于本地试验，未验证所有厂商的在线登录及授权回调。正式发行前需检查运行时版本、证书、隐私、安装与版本迁移。
