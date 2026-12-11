# 同频 Web 全站打磨验收

候选从 `bb92386` 开始，和 `f2b5db9` 的正式版源码及现有 4181 预览分别对照。用真实浏览器操作隔离账号、内存 SQLite、同源模拟 API、可解码的测试音频和可控网络。浏览器回执会列出已点到的控件、检查结果和截图。源码清单用来反查遗漏，界面通过状态以实测为准。

## 测试入口与证据

- `output/web-polish/source-inventory.json` 由 `inventory.mjs` 从入口、控件标记和弹窗触发点生成，包含 8 个页面入口、140 个固定控件和弹窗标记及 15 处动态插值。`control-receipt-index.json` 的 140 项均已关联到通过的浏览器用例。账号和原生分支的回执分别标明模拟边界。
- `node output/web-polish/server-fixture.mjs . 43986` 启动使用模拟平台的本机服务，测试音频的 HTTP Range 同样由夹具处理。`node output/web-polish/browser-audit.mjs http://127.0.0.1:43986 candidate chromium` 运行浏览器验收。最后一个参数可换成 `webkit`，也可以再加正则表达式来选场景。结果按名称和浏览器写入 `output/web-polish/`。
- [Liquid Glass 变更对照](web-polish-liquid-glass-delta.zh-CN.md) 逐项记录材质、共有修复和独立实验变体的归属。

## 已有回执

| 界面 | 已实测 | 继续核对 |
| --- | --- | --- |
| 登录与注册 | 320 px 注册两次密码不一致、注册成功、刷新保持会话和另一浏览器错误及正确密码。Chromium 和 WebKit 均从旧会话设密码并保留身份；搜索窗口打开时会话过期，旧弹层关闭，重新登录后可搜索。登录后继续邀请进入指定房间。 | 更少见的会话和输入组合。 |
| 首页、平台推荐和搜索 | 870×510 榜单切平台及浏览器退出。全平台、我的音乐、B 站标签的键盘切换。空搜索、临时错误、重试和结果。减少推荐，再撤销恢复。320 px 日推覆盖已授权空结果、过期、故障和重试；QQ 拒绝错误推荐密钥，授权断开后迟到回包无法复原旧内容。 | 网易云日推真实授权。 |
| 一起听 | 两独立会话创建和进房、非法和错误口令、本机暂停及跟回、成员离房。到达 72 小时自然过期阈值时清理旧房和绑定，旧邀请被拒并保留原房；同口令新邀请仍可用。两端 WAV 解码、待播和投票切歌；真实切断浏览器网络，短时继续、长时访客独自暂停、恢复时跟回房间。固定房间回顾及邀请手动复制。协作歌单覆盖新建到删除及并发编辑。 | 实体设备跨网络切换。 |
| 播放器与歌词 | 实际音频、沉浸更多、嵌入歌词跟随恢复。两种材质运行封面和歌词布局、切换选项不中断播放、睡眠定时选项、音量与音质、弱网和减少动效。 | 真实设备切网、授权实播及更长时间播放。 |
| 音乐库与待播 | 收藏、取消收藏及空状态。真实媒体结束后在最近播放重播。45 首导入、筛选、复制为自建、跨平台重复整理和删除。后台导入在刷新后继续，关闭回执会保存；打开时更新失败显示缓存，重开后成功保存新列表。长待播键盘调序、随机、循环、自动续播、保存及清空时保留当前曲。B 站无效链接、模拟收藏、搜索重试和实际解码试听，加入后试听停止。独听同曲切换音源失败时保留原音频，重新切换成功。 | 真实 B 站平台响应和断网下的歌单写入。 |
| 我的和设置 | 320 px 个人页、关于、主题、播放说明、头像保存与重置、改名保存与刷新、音质和退出。模拟 QQ 扫码成功、断开、到期、重开和取消后归还焦点。网易云在桌面提示同一次扫码、手机支持手动查询，均可取消。Bug 反馈 503 重试、实际隔离接收及跨标签 429；协议查看、撤回后同步退出及重新同意。4181 上 QQ 真实登录并实播。 | 网易云的无扩展网页授权及真实账号实播。 |
| 独立 Web 入口 | 邀请深链、离线页 503、404、真实断网、复网及本地音频，嵌入与独立歌词，开源页、本地轻量房间失败恢复。保留 320 与 1440 px 的前后截图。 | 实体设备上的离线行为。 |
| 主题和实验设置 | Chromium 默认原外观、开启与关闭玻璃、关闭后清理、刷新和跨标签同步、无 WebGL、资源失败提示与重试、进度条四组合。WebKit 验证不可写存储、五项实验切换及同一音频不中断。两种材质与两引擎完成 320 到 1440 px 的窗口检查。 | 实体设备、环境限制下未触发的异常组合。 |

已复现并修复离线列表键盘焦点及长歌名超宽、嵌入歌词键盘滚动被播放进度拉回、独立歌词关闭后未归还焦点、本地房间加载失败的重试、歌单搜索的 Escape，以及同伴编辑房间歌单时刷新覆盖改名草稿。最后一项在 Chromium 和 WebKit 实测第三首歌从另一台浏览器加入，正在编辑的名字、选区和焦点保留。

玻璃模式下音乐账号主按钮实测最低对比度由 1.12:1 提高到 6.28:1，在 Chromium 和 WebKit 的 320 px 五种配色中复验。740×390 和 560×330 横屏播放点歌曲目时保留房间名；桌面同时打开待播侧栏和沉浸播放器待播弹窗时，关闭操作先关闭前台弹窗，键盘焦点归还。切换两种外观时播放、队列顺序和滚动位置保留，行高变化可使桌面首个可见条目相差一行。

短窗口的全平台搜索可从 30 条结果滚到末项并操作。B 站收藏的标题和操作在窄屏分行，试听打开后末项仍可收藏和加入待播；关闭搜索归还到原入口。歌词重试、返回当前歌词、历史点歌和建议点歌在原按钮消失后保留键盘焦点。两端用实际 WAV 验证从房间歌单开播，640×320 展开的点歌列表可滚到第 40 项并入队。

实测 WebGL 上下文丢失后，Glass 歌曲菜单重开时原来会透明。修复后由 CSS 表面显示菜单，尺寸保持 150×174，加入待播成功；切回 Glass 后重新绘制。桌面和 390 px 开关在上下文丢失及恢复后各有 9 个采样点可点击，125% 缩放无横向溢出。

WebKit 本地音频导入原先在数据库写入 File 失败后卡住。新版直接保存音频字节，读取时仍兼容已有 Blob。普通 WAV 和 159 MiB WAV 均完成保存、播放及重开。Chromium 断网重开后使用新版缓存播放；WebKit 通过真实 HTTP 503 降级和缓存播放，强制断网的浏览器模拟重开仍报引擎内部错误。

Chromium 以旧版页面导入 Blob 音频，升级 Service Worker 后离线重开，旧音轨仍能播放和移除。榜单失败重试、关闭房间歌单及账号推荐状态刷新在入口重绘时保留键盘焦点。从设置启动的网易云安全验证会释放底层模态，完成或取消后恢复原弹层。误输房间邀请口令时不会显示邀请，正确验证后可在剪贴板受限时手动复制。撤销成员资格后，在途歌单修改被服务拒绝。

390×760 播放中滚动 500 首歌单，Glass 修复前的帧间隔 p95 在 Chromium 为 33.4 ms、WebKit 为 132 ms，最后一次分开运行的本机采样分别为 16.7 ms 和 19 ms。超过 100 行的歌单或待播列表使用主题的 CSS 配色和边框，避免逐行挂载玻璃画布。修正内在占位高度后，两引擎的起止滚动长度一致，均可操作 500 首歌单和 499 首待播的末项，切页及播放时钟连续。320 px 夜间主题下，密集操作改为第二行，普通曲名完整显示，超长曲名获得 198 px 展示宽度，收藏按钮保留键盘焦点和九点命中。

按用户反馈调整窄屏歌曲行。首页和音乐库的密集操作移到歌名下方，图标缩到 16 px，按钮仍有 44×44 px 命中区。长歌名最多显示两行，320 px 下同一首页样本的歌名宽度从 72 px 增至 224 px。常驻播放器的歌名在 320 px 下从 11 px 加到 13 px 并增加字重。Chromium 和 WebKit 分别用经典与玻璃模式核对 320 和 412 px；`title-*/browser-checks.json` 及相邻图片记录同一曲目的前后变化。

519、520、521 px 分别核对首页和歌单的标题与操作排列。Chromium 和 WebKit 的两种外观通过 24 项边缘用例。519–521×229 的房间入口为口令和提交按钮留出完整滚动区域，独听音频继续播放。520×220 的歌单导入缩小粘性标题栏，表单使用主题底色，消除导航透影，提交、复选框与关闭按钮通过。注册确认密码在 521×205 仍可聚焦、滚动及修正。模拟安全区和缩小视口的记录见 `boundary-receipt.zh-CN.md`，实体软键盘待验。

共听回顾首次读取和旧页读取分别模拟 HTTP 503 后重试。刷新、翻页、点播和关闭保留键盘焦点，在等待中移到另一个历史条目也能留在该条目。双会话复点按历史序列加入目标歌曲，当时的歌曲时钟连续，两票切歌后双方从 0 秒实际解码播放历史歌曲。见 `room-recaps-{chromium,webkit}/checks.json` 和同名 `-focus-move` 回执。

播放动效选择器的 19 个选项逐项点击、验证预览图解码与选择保存。经典的鼓点、立体运镜的漂浮、群唱的表情包三个条件开关通过，开关和选择期间音频继续，刷新后保留保存项。多次进入动效设置后按 Escape 曾直接关闭整个播放设置，修复后在 Chromium 和 WebKit 均逐级返回。见 `playback-choices-*-checks.json`。沉浸页另有既定的时计、模糊、返回及实际播放回执。

Android SwiftShader 的系统截屏在快速往返滚动后仍可出现首页旧内容残影，「在这台继续听」卡片能使经典、Liquid Glass 和无 WebGL 回退都复现。对应 WebView 渲染器截图的标题、封面、列表和控件完整。试过改画布输出、跳过滚动区的玻璃渲染和禁用 WebGL，残影仍可复现，因此撤销渲染试改。实机视觉待验。见 `android/compositor-replay/continued-listening-surfaces.png` 及 `checks.json`。

## 动态入口核对

| 动态插值 | 实测回执 |
| --- | --- |
| 搜索按用途显示「加入待播」或「加入歌单」，歌单和房间包含各自的范围和 ID | `final-control-cases-*` 的搜索加入歌单、下一首、删除与素材确认，`room-hidden-controls-*` 的在途改名失权，`hidden-room-actions-*` 的房间设置及房间歌单。 |
| 资料选项、页头按钮、房间操作和空状态引导根据页面生成 | `final-control-cases-*` 的导入、关于、播放说明、头像和改名，`candidate-combined-*` 的空收藏、历史、房间进入和搜索，`room-hidden-controls-*` 的房间信息与听歌页。 |
| 歌曲行根据播放范围生成单曲播放、打开播放器、从该曲播放和加入或移除待播 | `final-control-cases-*` 的歌单、收藏和待播操作，`hidden-room-actions-*` 的点歌建议、历史重加及横屏末项，`scroll-playback-*.json` 的长歌单滚动和待播。 |
| 共听回顾按历史播放序列生成复点按钮 | `room-recaps-{chromium,webkit}/checks.json` 记录序列 1 的实际入队和两端播放，`-focus-move` 记录序列 3 在更新时保留焦点。 |
| 重新查找被渲染替换的搜索、资料、房间切页、收藏及离线播放按钮 | `nested-edge-receipt.zh-CN.md` 的搜索关闭后回焦，`final-control-cases-*` 的资料弹层与我的歌单，`room-hidden-controls-*` 的房间切页和提示，`standalone/after/checks.json` 的离线播放与移除。 |

## 构建与浏览器证据

- `output/web-polish/candidate-combined-chromium/browser-checks.json` 和 `output/web-polish/candidate-combined-webkit/browser-checks.json` 记录主流程和五种窗口尺寸。`layout-*-checks.json` 和 `playback-*-checks.json` 记录布局与播放设置专项。`theme-browser.json`、`theme-continuity-webkit.json`、`theme-nested-*.json` 记录玻璃卸载、重试、播放和焦点。
- `output/web-polish/standalone/full/checks.json` 记录独立 Web 入口。`android/webview-checks.json` 和 `android/asset-hashes.json` 记录隔离 Android 16／WebView 133 的登录、主题、进度条、音频、返回、扫码焦点及 APK 内容。使用最后候选的 Web 资源重新组装隔离调试包，Lint 和验签通过。实体设备待验。
- `candidate-room-draft-fixed-*` 记录协作歌单并发编辑。`source-versions-chromium.json` 和 `bilibili-extra-*-checks.json` 记录音源版本、点播限制和 B 站试听。`feedback-consent-*-checks.json` 记录反馈和协议。`standalone/edges/checks.json` 记录邀请深链、HTTP 503、HTTP 404 及复网恢复。
- `candidate-rare-*/browser-checks.json` 记录过期会话和真实浏览器断网。`room-expiry*/checks.json` 记录准确的自然过期边界、途中失效的邀请和同口令新房。`candidate-import-*/browser-checks.json` 记录刷新时继续后台导入与上游更新失败后的缓存回退和恢复。`daily-*-checks.json` 记录授权状态、空数据、重试与迟到回包。
- `pa-contrast-receipt-pixels.json` 记录音乐账号按钮对比度。`nested-appearance-*.json` 记录横屏房间、前台待播弹窗的关闭顺序，以及播放中切换主题时的队列和焦点。`candidate-qr-*/browser-checks.json` 记录桌面和手机的网易云扫码界面及 QQ 扫码取消。
- `focus-fixed-*/browser-checks.json` 记录沉浸播放器及歌词恢复。`hidden-room-actions-chromium-window/checks.json` 和 `hidden-room-actions-webkit/checks.json` 记录房间歌单真实开播、历史点歌、房间设置及横屏 40 项。`search-landscape-*/browser-checks.json` 记录短窗口全平台搜索、迟到回包、存到歌单及下一首。`nested-edge-receipt.zh-CN.md` 汇总 32 项窄屏和横屏验收及截图。
- `runtime-glass-loss-fixed.json` 记录真实上下文中断与重建。`offline-final-*/browser-checks.json`、`offline-159mb-webkit/browser-checks.json`、`offline-cache-v4-chromium/browser-checks.json` 和 `offline-cache-server-webkit/browser-checks.json` 记录导入、重开及缓存播放。
- `final-control-cases-*/browser-checks.json`、`invite-keyboard-*/browser-checks.json`、`room-hidden-controls-*/checks.json` 和 `platform-card-receipt.zh-CN.md` 记录余下的控件、错误恢复及权限切换。`material-delta-inventory.zh-CN.md` 记录 14 类差异和五项开关，配套截图包含两种浏览器与两种外观。`offline-legacy-upgrade-checks.json` 记录旧版离线数据升级。`scroll-playback-*.json` 及前后截图记录长列表采样。
- `npm test` 808 项通过，`npm run check`、`npm run build` 和 `git diff --check` 通过。构建根页的脚本、样式与对话框结构回执在 `output/web-polish/built-root-check.json`。
- WebKit 刷新时曾伴有听歌统计请求错误。离开页面仅在需要上传时发保活请求，跳过无待上传数据的读取。注册刷新复测无错误，Node 回归验证前台仍读取，后台仍上传待同步间隔。

## 本地预览与回退

4181 由 `local.tongpin.web-polish-preview` 从候选工作树启动。匿名会话和两个入口的账号表单通过 Chromium 检查。以候选代码 `8f0ee44` 在两种地址核对 20 项静态资源，预览库 inode `37922156` 且完整性检查通过。启动与浏览器回执分别在 `output/web-polish/preview-4181-checks.json` 和 `output/web-polish/preview-4181-browser.json`。

回退时移除 `local.tongpin.web-polish-preview`，等 4181 释放后，以 `local.tongpin.liquid-glass-ui-preview` 和原 `TONGPIN_PREVIEW_SOURCE=/Users/otixyzowo/Documents/ListenTogether/web/work/liquid-glass-ui` 重启项目的 `web/.local/shared-preview/serve.mjs`。继续使用同一份预览库，核对两个入口、源文件哈希、数据库 inode 与 `PRAGMA quick_check`。

## 真实平台授权

- 用户在手机确认 QQ 后，4181 显示已连接。《我不难过》实际加载约 298.1 秒的音轨，浏览器媒体时钟从 0.43 秒走到 6.58 秒，音质显示 FLAC 无损，验证后暂停。
- 网易云现有两种扫码传输都从二维码授权开始。桌面链接的文案改为「打开官方扫码页面」，标明是同一次扫码请求。现有浏览器扩展入口明示依赖扩展。当前浏览器工具未能打开网易云官方登录页核对后续。4181 的网易云连接状态仍未授权。
- 已找到的无扩展路线是网易云批准应用的官方 H5 授权。授权页回到已登记的地址，应用服务端换令牌。合作 OpenAPI 令牌和同频现有解析器的网页登录会话是两类凭据。用户确认目前没有获批 H5 应用，网页登录及实播留待取得客户端配置、回调与播放权限后验收。 [网易云信 H5 授权说明](https://doc.commsease.com/hardware-agent/server-apis/Dk1NTEyNzQ?platform=server) · [网易云开放平台接入说明](https://github.com/NetEase/skills/blob/master/README.md#前置条件)

## 周额度

开工时整周已使用 5%，首轮为 6%，浏览器合并检查为 7%，扩展至房间歌单和个人资料保存为 8%，真实 QQ 播放与网易云 H5 核对为 9%，补验会话、断网、日推和歌单导入时为 10%，修复玻璃降级、本地导入后为 12%，核对余下控件及长列表后为 13%，调整歌曲行层级时为 14%，补验短屏、回顾和播放动效后为 15%，收尾核对为 16%。同一窗口于北京时间 12 月 18 日 00:12 重置。账户总用量包含同期工作，按总用量差计算可核实的保守消耗为 11 个百分点。
