# 同频 · 本机验收清单

[打开本机预览](http://127.0.0.1:4181/)　[标准登录入口](http://localhost:4181/)　[实测对照页](../output/continuity/evidence/delivery.html)　[167 组画面](../output/continuity/evidence/gallery.html)　[控件索引](../output/continuity/evidence/controls.html)

2026 年 12 月 20 日，上海时间。应用 `1eb7273`，本地分支 `codex/tongpin-continuity`，起点为 `codex/web-polish@74b85f6`。未合并主线、推送、发布或安装正式包。回执保留在本工作树的 `output/continuity/`，只在这台电脑上打开。文档随代码保存，下载源码中不包含本轮的临时账号、测试音频和验收截图。

## 如何试用

1. 刷新旧页面，进入「我的 → 设置 → 音乐账号 → 网易云音乐」，选「免插件扫码连接」。用自己的网易云 App 扫码并确认。此前参与测试的临时账号已经断开，预览库没有带入那次连接。
2. 让同房一位已连接的会员和两位未连接网易云的账号一起听。由未连接方建房、点歌，查看三端是否都开始播放。让唯一供给方离开，再检查依赖该音源的听众。歌曲、地区和账号可用性以当次平台结果为准。
3. 在「本机播放音质」里可以开关「弱网优化」。打开后，网易云和 QQ 的自动、无损、Hi-Res 档会先尝试标准音质，缓冲充足时尝试切换。两路下载可能多用流量，保留用户原有选择。断线时，可在迷你或沉浸播放器选择「仅暂停本机」或「取消自动接续」。重新连上后点「跟回房间」。

| 验收问题 | 结论与证据 |
| --- | --- |
| 普通浏览器能否连网易云 | [真人扫码、刷新与撤销](#netease)已走通。验证码和安全挑战只做了本机模拟。 |
| 会员音源是否到达同房的另外两端 | [真实两首歌六轮短测](../output/continuity/evidence/delivery.html#rooms)中，三端媒体时间和解码字节均增长。另一账号在房外取不到同曲。 |
| 重连后会不会只恢复房间却没有音乐 | [取源超时与心跳先后顺序](tongpin-continuity-playback.zh-CN.md#source-order)能复现一种失声。另有[模拟器对照](tongpin-continuity-android.zh-CN.md#source-order)。 |
| 弱网下等待和误暂停 | [同源与分端口各三轮](tongpin-continuity-playback.zh-CN.md#network-tail)按暂停、等待、恢复、重载、另一端影响分开统计。保留弱网优化关闭时的明显落后。 |
| 日常掉线是否都解决 | [仍需现场信息](#pending)。按最新要求暂停长听，早期各版与本轮短测分开列在[时长记录](tongpin-continuity-playback.zh-CN.md#long)。 |
| 液态玻璃能否稳定使用 | [同场景对照与限制](tongpin-continuity-glass.zh-CN.md)覆盖触控、输入、设置、媒体切换和降级。[扫码窗口](../output/continuity/evidence/delivery.html#glass)两种主题各测 11 个尺寸。 |
| 拖到尚未缓冲的位置时点暂停 | [WebKit 同一份 44.1 kHz 音频](tongpin-continuity-playback.zh-CN.md#seek-delivery)等待期间点暂停，起点 12/12 连同伴一起停下，本轮 12/12 只停本机。 |
| 入口、权限、重试与持久化 | [28 组路径和条件入口](tongpin-continuity-paths.zh-CN.md)标出通过项、反例和补测范围。[Android 专项](tongpin-continuity-android.zh-CN.md)单独列模拟器结果。 |

<a id="netease"></a>

## 网易云免插件登录与房间供给

### 真实连接

[登录时间线与六轮脱敏回执](../output/continuity/priority19/auth-receipt.json)来自 12 月 19 日独立 Chrome 159，禁用扩展、静音，测试服务关闭了浏览器连接器。23:39 第一张码过期后仍未连接。23:47:14 重新取码，23:47:26 检测到已扫，23:47:28 收到授权，23:47:34 复核已连接。第四轮重新加载仍有同一连接。第六轮在房间中主动断开测试账号以检查停供。23:56:48 再查为未连接，23:56:54 清理临时环境。

- `34334b7` 在账号卡片提供网页扫码入口，一次流程固定一种扫码方式。过期、取消、重复点击及迟到的回包各自处理。身份失效、清空登录态、仅有扫码状态而账号未验证均不能显示为已连接。保留原有扫码及可用环境中的连接器。`ed62f3a` 后续整理安全验证错误分支。
- 矮屏和横屏最初裁掉图形底部 68–127 个 CSS 像素。第一次让整窗滚动后图形完整，玻璃底板仍会移开。改为固定标题和底板，把滚动留在内容区。两引擎的两主题可见率各从 16/22 到 22/22。对照[最初](../output/continuity/priority19/initial-chromium/report.json)、[滚动试改](../output/continuity/priority19/repair1-chromium/report.json)、[最终 Chromium](../output/continuity/priority19/repair2-chromium/report.json)和[最终 WebKit](../output/continuity/priority19/repair2-webkit/report.json)。
- 真实扫码由本人确认，未触发额外安全验证。以下为挑战分支的隔离模拟，见 [Chromium 玻璃](../output/continuity/priority19/mock-final/chromium-glass-summary.json)、[经典](../output/continuity/priority19/mock-final/chromium-classic-summary.json)、[WebKit 玻璃](../output/continuity/priority19/mock-final/webkit-glass-summary.json)、[经典](../output/continuity/priority19/mock-final/webkit-classic-summary.json)。真实挑战是否可完成仍待有相应平台响应时验证。
- 这次使用网页取码和手机确认。未取得第三方 H5 应用审批，也没有实现完全脱离手机的登录。平台的[厂商入驻说明](https://developer.music.163.com/st/developer/document?docId=4313d6b51e6f42e0824a3c56a628a785)、[个人开发者说明](https://developer.music.163.com/st/developer/document?docId=3b75ab8e475d41ca93d91ebd4dfd383f)和[网页授权文档](https://developer.music.163.com/st/developer/document?docId=0adf20d426564597b9219d4c12bf00f7)涉及另行申请的接入条件。扫码曾出现附加验证的[公开反馈](https://github.com/NeteaseCloudMusicApiEnhanced/api-enhanced/issues/4)仅用于确定测试范围。此次实测不构成对第三方平台许可或持续可用性的保证。

### 一名会员、两名未连接的听众与一名房外对照

会员本人获得完整音源，另外两端的播放记录标记为房间供给。前五轮用未连接的独听账号直取同曲，均返回 `422 AUDIO_UNAVAILABLE`。两首歌为孙燕姿《我不难过》（320.40 秒）和许嵩《天龙八部之宿敌》（263.34 秒）。表中三列依次为会员、听众一和听众二。前五轮统计定位后的有效观察区间，第六轮统计会员进房后的区间。各列单位为秒。

| 原始回执 | 操作 | 会员推进 | 听众一 | 听众二 | 停供检查 |
| --- | --- | --- | --- | --- | --- |
| [1](../output/continuity/priority19/live2-room1.json) | 会员建房，《我不难过》跳至 224 秒 | 6.360 | 3.404 | 7.746 | 先暂停再离开，新请求被拒 |
| [2](../output/continuity/priority19/live2-room2.json) | 未连接方建房，《天龙八部之宿敌》跳至 184 秒 | 9.958 | 12.497 | 12.892 | 会员播放中离开，两位听众停止 |
| [3](../output/continuity/priority19/live2-room3.json) | 同曲跳至 226 秒 | 11.635 | 12.945 | 11.660 | 同上 |
| [4](../output/continuity/priority19/live2-room4.json) | 刷新后同曲再跳至 184 秒 | 9.321 | 9.321 | 9.321 | 同上 |
| [5](../output/continuity/priority19/live2-room5.json) | 《我不难过》跳至 224 秒 | 10.967 | 12.872 | 10.967 | 同上 |
| [6](../output/continuity/priority19/live2-room6.json) | 先遇到无音源，会员中途进入 | 3.555 | 3.555 | 3.555 | 留在房间断开账号，三端停，新请求被拒 |

第六轮从会员加入到检测到三端在播为 1,262 毫秒。供给者播放中离开观察了 4 次，先暂停后离开 1 次，留在房间但断开账号 1 次。不能合并称为六次播放中离开。

**定位后的偏差仍有波动。** `02febab` 让播放器在原有校正窗口内继续检查目标位置是否已经可读。第 2、4 轮同曲同位置，三端都已推进时观察到的最大差值从 2,959 降到 31 毫秒。第 5 轮另一首仍有 1,858 毫秒，最后一次读取相差 191 毫秒。样本不含等待加载的时刻，不能当作整段同步保证。[按轮切换时间线](../output/continuity/evidence/delivery.html#rooms)

**实测边界。** 六轮跨越定位修复，第四轮起已加载该修复。后续心跳和取消改动没有再次要求用户扫码。真实测量用 HTML 媒体时间和 Chrome 音频解码字节增量，两项都要增长。接口报告完整、无损和 FLAC，未单独检验编码、码率或扬声器输出。没有连续听完两首、实体手机验收、真实外网长时授权、正式站部署或 QQ 会员房间的实播结论。

## 可以直接试的改动

| 操作 | 以前遇到的问题 | 当前行为与数据范围 |
| --- | --- | --- |
| 播放中本机断网，点击迷你或沉浸播放器的控制键 | 长按时恰好联网可能误停同伴，超过宽限以后必须先等自动播放 | 断开后短时间内可以仅暂停本机，超过宽限时可以取消自动接续。两者都没有全房暂停写入。共听复用原本机暂停状态，独听意图限于当前输出和会话，其他设备接管不继承 |
| 音源停止发送数据或失效 | 控制连接仍在，播放器会停在同一时刻，用户不知道何时可以重试 | 用实际媒体位置更新进度，区分等待同步、恢复音源和需要用户操作。给可恢复故障一次有界的本机取源机会。明确的拒绝授权不重复请求。原曲目和待播保留 |
| 连续收藏歌曲、视频或切到另一标签页 | 两次确认乱序会覆盖已保存的歌曲，确认丢失后重试会误取消 | 只对收藏写入排序，恢复时先核对结果。同一动作多次到达只生效一次。通知同浏览器的页面核对收藏。沿用当前收藏、数据容量和旧版请求 |
| 个人列表连续播放，重新打开最近播放 | 完播保存慢会拖住下一首，旧请求或旧回包还能打乱记录 | 仅串行保存历史。下一首独立准备。当前独听设备的真实结束事件与播放版本对应，支持原记录，不迁移表。重播、跳过和接管分别验证 |
| 从搜索中选曲、排下一首或保存歌曲 | 旧结果可能关掉新搜索，按下时发生重绘还会点错行 | 保留操作开始时的条目和当前输入，忽略已被替代的请求。重新打开列表核对顺序和焦点。沿用原有搜索和待播入口 |
| 滚到歌单末尾，音乐切到下一首时操作一首别的歌 | 旧实现重建整个列表，已打开的菜单可能消失，按住再松手没有反应，Android 一次返回直接退歌单 | 仅更新受影响的行。保留搜索词、原位置和仍有效的动作。被更新的旧按钮失效。菜单沿用图标、带歌名的读屏名称和可用状态，第一次系统返回只收菜单。沿用原歌单和待播数据 |
| 登录、换主题、打开菜单和返回 | 短屏内容遮挡、合成输入丢失、横屏菜单滚不到末项、玻璃资源挂起 | 公共布局与交互修正两种主题共享，玻璃的异常路径保留可用控件和重试入口。保留原主题、用户配色、动效选项和减少动态效果。未改玻璃引擎和生成文件 |

具体复现次数、失败样本和测量口径以各项回执为准。以上均沿用既有操作入口。没有新增用户必须配置的稳定性选项。

<a id="pending"></a>

## 仍会遇到的情况与未验收范围

- **弱网仍有等待。** 在真实媒体元素的 36 组弱网回放中，`1eb7273` 有 36/36 组达到同曲推进标准，期间仍出现停顿。宽限耗尽之外的暂停从 8 次降到 2 次。纯等待从 39 次、62.386 秒变为 85 次、216.649 秒。分端口且开启优化的六组限速与叠加场景中，首分钟总等待中位数从 44.643 秒变成 14.819 秒。更早开始也会在限速过程中遇到更多等待。关闭优化时，最慢的一组同房进度差 P95 为 15,585 毫秒。[逐组记录](tongpin-continuity-playback.zh-CN.md#network-tail)
- **同一个浏览器大量并发。** [控制连接异常时](tongpin-continuity-playback.zh-CN.md#multiplex)，有一场同房端与另一房间也各多暂停 2 次，每次约 15 秒。[另做的启动压力测试](tongpin-continuity-playback.zh-CN.md#source-order)首批 6 组中有 2 组未及时恢复，两者在同一场共享连接阻塞时发生。不能从独立客户端的通过结果推断这种情况已解决。模拟器单个 WebView 同时跑四路播放器，早期两版各有 3/7 和 2/7 次进程退出。本轮四路 1/3 次退出，两路 0/3 次退出。正常单端页面另外验证。 [模拟器记录](tongpin-continuity-android.zh-CN.md)
- **音频和时钟可能不同步。** WebKit 拖到未缓冲位置，44.1 kHz 同一音频不接分析器严格通过 22/27，接入后 15/27。接入时有 143 个时钟落后采样点，其中 0 个测到有效输出。真实会员曲拖动也存在短时偏差。[定位复查](tongpin-continuity-playback.zh-CN.md#seek-delivery)
- **画面仍有边界。** [模拟器顶部精细对照](../output/continuity/evidence/top-edges.html)仍有 6/24 未达原标准。真实软键盘、硬件合成、不同音频路由和实体设备锁屏待验。
- **长听已暂停。** 前期 61 分钟实测保留一场独听曲尾等待和一场模拟器熄屏采样异常。最新版的连续长听仍待验证。额外安全验证、第三方长期授权和所有曲目的可播范围也没有实测结论。

再次遇到听歌中断时，先记下本机时间、独听还是共听、最后一次操作、是否切网或锁屏、对方能否继续、进度是否真的向前。保留现场后再操作恢复入口。可按[播放诊断说明](playback-diagnostics.md)把用户动作和系统媒体命令、匿名曲目与播放版本、请求状态、房间连接、缓冲、媒体时钟和暂停来源对齐。[跨进程暂停样本](../output/continuity/evidence/system-timeline.json)展示这种排查方式。不要提供登录凭据、私密邀请、平台账号数据或带签名的链接。

<a id="review"></a>

## 版本、复验与回退

本轮在独立工作树 `/Users/otixyzowo/.codex/worktrees/tongpin-continuity/ListenTogether` 完成。原 `codex/web-polish` 的 `74b85f6` 已包含 `bb92386`。本地 `main` 与正式服务保持原状。对外接口和现有数据库保留兼容路径。网页证据引用本工作树内的本机回执，换机器或仅下载源码后不会自动附带这些回执。

- **构建与测试**　Node 25.8.0。应用版依次通过[玻璃构建、静态检查、测试和构建](../output/continuity/cancel-build/stages.log)。[测试 1,379 项](../output/continuity/cancel-build/test.log)和[两份玻璃资源复核](../output/continuity/cancel-build/compiled.log)。打包后核对 [223 份静态资源和源码成员](../output/continuity/cancel-build/verified-archive.json)。含验收文档的复跑见[步骤](../output/continuity/verified-heartbeat/stages.log)、[测试](../output/continuity/verified-heartbeat/test.log)、[生成资源](../output/continuity/verified-heartbeat/compiled.log)、[压缩包及逐文件校验](../output/continuity/verified-heartbeat/verified-archive.json)。
- **真实浏览器**　[两引擎执行记录](../output/continuity/priority19/browsers-cancel/status)中，账号返回、操作竞争、玻璃生命周期和恢复控件分别检查。细目见下表。账号返回脚本用本机测试服务。另一次真实手机扫码见[上文](#netease)。[可交互对照页的浏览器检查](../output/continuity/priority19/check-final/results.json)与[图库复核](../output/continuity/priority19/gallery-check-1/result.json)单独记录。
- **预览切换**　先在独立端口和临时库做[保护条件测试](../output/continuity/preview/guard-tests.json)、[带标识记录的重载](../output/continuity/preview/isolated-reload-heartbeat.json)及[双浏览器检查](../output/continuity/priority19/private-preview-2.json)。在应用 `1eb7273` 上[再测四个组合](../output/continuity/priority19/private-preview-final.json)，两域名、两种浏览器都能进入账号设置，看到可点击的「免插件扫码连接」与普通扫码入口。未再次要求本人扫码。切到 4181 的首次重载没有及时开始监听，自动回到原版。上海时间 00:26 再次切换成功。[进程与原库核对](../output/continuity/preview/observed-start.json)包括 18 张表内容、重复行、结构和完整性。用于核对的临时副本已删除。后续 `1eb7273` 更新播放器、控制脚本与测试，服务端代码未再变动。通过目录提供新脚本，保留已启动的服务进程。旧标签页需刷新。
- **状态与回退**　在下方目录运行 `python3 output/continuity/preview-switch.py verify`。逐项核对 [127.0.0.1 与 localhost 的资源和原库](../output/continuity/priority19/preview-post-final.log)。需要回退时先结束本机正在进行的收听，待空闲后执行 `python3 output/continuity/preview-switch.py previous`，可切回原来的 `web-polish`。再用 `candidate` 切回候选，最后用 `verify` 检查。切换脚本保留了本机预览库，不把账号历史还原成早期副本。

| 最新版 | 模拟账号返回 | 并发与控制 | 玻璃生命周期 | 断网和恢复按钮 |
| --- | --- | --- | --- | --- |
| chromium | [6/6](../output/continuity/priority19/browsers-cancel/account/chromium/checks.json) | [8/8](../output/continuity/priority19/browsers-cancel/chromium-races.json) | [15/15](../output/continuity/priority19/browsers-cancel/glass/chromium/lifecycle.json) | [34/34](../output/continuity/priority19/browsers-cancel/recovery/chromium/controls.json) |
| webkit | [6/6](../output/continuity/priority19/browsers-cancel/account/webkit/checks.json) | [8/8](../output/continuity/priority19/browsers-cancel/webkit-races.json) | [14/14](../output/continuity/priority19/browsers-cancel/glass/webkit/lifecycle.json) | [34/34](../output/continuity/priority19/browsers-cancel/recovery/webkit/controls.json) |

### 想复现时

使用本机项目依赖、Chrome、Playwright WebKit 和 macOS `afconvert`。命令从当前工作树读取脚本和资源，在临时目录存放新回执。故障注入使用隔离服务，无需私人账号。在同一终端按需要分组运行。完整双端故障脚本单轮需要约三分钟。

```sh
cd "$HOME/.codex/worktrees/tongpin-continuity/ListenTogether"
out="$(mktemp -d)"
printf '%s\n' "$out"
node --test tests/netease-login.test.js tests/music-account-service.test.js tests/platform-auth.test.js tests/room-source-sharing.test.js
node --test tests/client-audio.test.js tests/playback-actions.test.js tests/playback-sync.test.js tests/room-client-sync.test.js tests/weak-network-audio.test.js

TONGPIN_REPLAY_LANES=media-on,media-off TONGPIN_REPLAY_STARTUP_OUTAGE=1 \
  node scripts/verify-weak-playback.mjs "$PWD" "$out/startup.json"
TONGPIN_FOREGROUND_QA=1 TONGPIN_MEASURE_ADVANCE=1 TONGPIN_CONFIRM_SOURCE_CLOCK=1 \
  node scripts/verify-playback-recovery.mjs "$PWD" > "$out/recovery.json"
for engine in chromium webkit
do
  node scripts/verify-platform-return.mjs "$PWD" "$out/qr" "$engine"
  node scripts/verify-playback-races.mjs "$PWD" "$out/$engine.json" . "$engine"
  node scripts/verify-glass-lifecycle.mjs "$PWD" "$out/glass" "$engine"
  node scripts/verify-playback-recovery-ui.mjs "$PWD" "$out/actions" "$engine"
done
```

启动故障请同时看 `checks`、`samples` 和 `cases`。正常联网演示不能替代故障回放。通过与否按原场次独立计算，不将确认授权、得到播放地址、媒体时钟推进、音频采样和实际听感相互替代。

## 按问题审阅

所有改动都在独立候选分支。可在候选目录按下表运行 `git show 提交号` 查看代码、测试和兼容条件。部分改动有前后依赖，整体验证请使用本机预览切换命令。

| 问题 | 主要提交 | 复验入口 |
| --- | --- | --- |
| 无扩展时需要备用的网易云扫码入口，矮屏裁码 | `34334b7`、`ed62f3a` | [真实授权与模拟挑战](#netease) · [界面](../tests/platform-auth.test.js) · [服务端](../tests/music-account-service.test.js) |
| 已恢复房间但音源卡在零秒，心跳晚于取源超时 | `7add534`、`8860519`、`bcb8afa` | [不同顺序的实测](tongpin-continuity-playback.zh-CN.md#source-order) · [Android 复现](../scripts/qa/android-startup-outage.mjs) |
| 先收到定位完成，后收到目标音频数据，导致多等一次校时 | `02febab` | [实播时钟](#netease) · [两种媒体的差别](tongpin-continuity-playback.zh-CN.md#seek-delivery) |
| 音源失败后，本机无法取消等待中的自动接续 | `1eb7273` | [点按和跟回](tongpin-continuity-playback.zh-CN.md#cancel) · [播放器](../tests/client-audio.test.js) · [状态与操作](../tests/playback-actions.test.js) |
| 独听解码略早于曲库终点，服务端拒绝后切歌等数秒 | `06f8533`、`7f5e9de`、`fe63e46` | [重放曲尾偏差](../output/continuity/evidence/solo-tail.html) · [相同 41 项回归](../tests/playback-spaces.test.js) |
| Android 继续播放卡下面长歌名换行后互相遮挡 | `abfc0e1` | [原始页面和最近一次复拍](../output/continuity/evidence/top-edges.html) · [滚动复验](../scripts/verify-android-home-scroll.mjs) |
| 网易云需要额外安全验证时缺少反馈，重复查询可能没有状态变化 | `54f69d2` | [扫码操作与验证状态](../scripts/verify-platform-return.mjs) · [双端连接与解除](../output/continuity/evidence/membership.html) |
| 提示刚出现时难以辨认，横向位置随文字变化 | `0bb3d32` | [截图、动画和对比度](../scripts/verify-toast-contrast.mjs) |
| 原设备已播完，换机后仍停在尾端 | `8c0d61e` | [点击与起播时刻](#transfer-time) · [四个入口的用例](../scripts/verify-solo-transfer.mjs) |
| 共听断开时旧缓冲将尽，定位后又读到旧段 | `87f52a2` | [两个时钟与旧段对照](../output/continuity/evidence/range-recovery.html) |
| 播放脚本缺失时一直停在连接中，样式也失败时恢复入口被遮挡 | `0a486bd`、`aeeb207` | [启动失败和手动重试](../output/continuity/evidence/entry-recovery.html) · [自动化](../tests/entry-recovery.test.js) |
| 重新跟回时自动定位覆盖了本机暂停 | `19c2b89` | [断开超过宽限后的动作](../output/continuity/evidence/grace-seek.html) |
| WebKit 超过 63 次独立上下文后未注入故障 | `9eb575d` | [空白页与 108 场对照](tongpin-continuity-playback.zh-CN.md#fresh-browser) · [验证脚本](../scripts/verify-output-recovery.mjs) |
| 断网耗尽缓冲，重新定位后短暂输出旧段 | `fcd1cc2` | [音频线程和跟回操作](tongpin-continuity-playback.zh-CN.md#edge-audio) · [回归测试](../tests/client-audio.test.js) |
| 时钟已停仍发出共享暂停 | `f63791f` | [媒体按键、迷你和沉浸播放器](tongpin-continuity-playback.zh-CN.md#pause-scope) · [复验脚本](../scripts/verify-stalled-pause.mjs) |
| 熄屏重试时定位迟迟不完成 | `1b74696` | [模拟器定位顺序](tongpin-continuity-playback.zh-CN.md#hidden-ready) · [回归测试](../tests/client-audio.test.js) |
| 自动定位掩盖媒体时钟停止 | `01fc37d` | [故障前后时间轴](../output/continuity/evidence/clock-stall.html) · [双人和独听复验脚本](../scripts/verify-buffered-clock.mjs) · [定时顺序与手动操作](../tests/client-audio.test.js) |
| 共听的一端播完，另一端损失最后一段 | `5a88b18` | [头尾解码标记](../scripts/verify-room-tail.mjs) · [房间控制与截止时间](../tests/room-playback.test.js) · [两端实测](../output/continuity/evidence/room-tail.html) |
| 本机独听在开头多调速并跳转 | `9f37ffc` | [按顺序比较独听](../output/continuity/evidence/solo-start.json) · [开头与手动定位](../scripts/verify-solo-start.mjs) · [启动与接管测试](../tests/client-audio.test.js) |
| 页面忙时 Chromium 在首次校准前已播放数十毫秒，独听开头被跳过 | `3182ef5` | [首次校准逐场记录](../output/continuity/evidence/zero-guard.json) · [测试与边界](../tests/client-audio.test.js) |
| 更新播放进度时反复移除音质玻璃，手机按钮高度仅 13 像素 | `917ae60` | [播放中的音质按钮](../scripts/verify-mini-quality.mjs) · [逐帧对照](../output/continuity/evidence/mini-quality.html) |
| 熄屏换歌时音频输出启动出错，进度停在 99 毫秒 | `cec9123` | [音频输出与暂停](../scripts/verify-output-recovery.mjs) · [模拟器原始故障](../output/continuity/android/fault-output/initial/saved/timing-paired/3/2-natural-glass.json) |
| 刚拖进度样本就到期，重新校时后多调速或跳转 | `57fc39c` | [实点进度条](../scripts/verify-seek-clock.mjs) · [同步边界测试](../tests/playback-sync.test.js) |
| 第二次断网耗尽缓冲，连接恢复后仍在等旧位置 | `0e80ebd` | [双端音频和时间线](../scripts/verify-buffer-drain.mjs) · [模拟器](../scripts/verify-android-background.mjs) · [暂停与阻止播放](../tests/client-audio.test.js) |
| 独听瞬断、停在缓冲尾端、取消过期的读取 | `d216fbf`、`4d7f04b`、`17fa98d`、`58d3b01`、`c0120be` | [断流与瞬断](../scripts/verify-playback-interruptions.mjs) |
| 切品质挤占当前播放或同源控制连接 | `4743558`、`1d58d1c` | [限速对照](../scripts/verify-weak-playback.mjs) · [音源恢复](../scripts/verify-playback-recovery.mjs) |
| 快速点击、同时换歌、系统键与断线期间暂停 | `0610cbc`、`86d2e6f`、`8ac9345`、`87153e7`、`bc715e6`、`d1240e2` | [并发与接管](../scripts/verify-playback-races.mjs) · [最后一次操作](../scripts/verify-playback-intent.mjs) |
| 误停同伴、宽限后取消接续、停在旧时刻的进度条 | `5ca096b`、`8ab0943`、`297c88a` | [迷你和沉浸播放器](../scripts/verify-playback-recovery-ui.mjs) |
| 结束时回到曲首、反复自动定位、独听接歌间隔 | `faebe35`、`0ed0918`、`34a640f`、`56e29ee` | [结束事件顺序](../scripts/verify-natural-advance.mjs) · [不同解码器](../scripts/verify-decoder-drift.mjs) · [接歌与延迟](../scripts/verify-solo-ready.mjs) |
| 控制中断后多余定位和解码信号对照 | `34a640f`、`ccfa669`、`5841437`、`14a9a65` | [校时单测](../tests/playback-sync.test.js) · [各频率解码](../scripts/verify-listening-pcm.mjs) · [双端读数](../output/continuity/evidence/calibration.json) |
| 构建后的框架版重复请求不存在的房间事件流 | `933617c` | [应用与旧服务](../tests/sse-playback.test.js) · [服务端声明](../tests/api.test.js) · [双端验证](../output/continuity/worker-events.mjs) |
| 连续检查是否真的解码了目标音轨 | `548ae1c` | [合成音测量](../scripts/qa/continuity-signal.mjs) · [反例](../tests/continuity-signal.test.js) |
| 独听曲尾、慢历史请求、整秒误差 | `a5ad774`、`2aa7d17`、`98122da`、`f3812ba`、`f8b0f8f` | [延迟写入和曲尾](../scripts/verify-solo-end-history.mjs) · [客户端](../tests/client-audio.test.js) · [服务端](../tests/playback-spaces.test.js) |
| 移动端熄屏后反复暂停、前台多跳一次进度 | `d315fd4`、`cf557d8`、`bee0ed1`、`3edc13f` | [系统按键与锁屏](../scripts/verify-android-background.mjs) · [另一端同时操作](../scripts/verify-android-room.mjs) |
| Android 登录后进程重开、选歌后迟到的返回键 | `c5c933e`、`41fdf15`、`7464269` | [会话保持](../scripts/verify-android-session.mjs) · [返回顺序](../scripts/verify-android-search-return.mjs) |
| 主题切换中断输入、玻璃资源挂起、窄屏登录 | `ed8b86d`、`c05ef68`、`ba75238` | [玻璃加载与释放](../scripts/verify-glass-lifecycle.mjs) |
| 菜单被挡、列表行在手指下移动、另一端操作导致首页回顶 | `c728034`、`210b96d`、`933f5a4`、`3411a43` | [控件对照](../scripts/verify-glass-controls.mjs) · [搜索和安全区](../scripts/verify-search-safe-area.mjs) |
| 搜索响应乱序、操作后关闭了另一层、榜单更新重置状态 | `ba5e82f`、`f48b2b0`、`6615157` | [全站操作记录](tongpin-continuity-paths.zh-CN.md) |
| 点歌手柄多一块画布，键盘焦点被上边缘裁掉 | `805ef6d` | [点击、上下拖动、切换主题与末项点歌](../scripts/verify-room-search-sheet.mjs) |
| 排歌中松开搜索按钮丢操作，收藏移位后触摸排到了相邻歌曲 | `79dc659` | [按住第 18 首](../scripts/verify-search-hold.mjs) · [另一页更改收藏](../scripts/verify-search-shift.mjs) · [逐次请求与队列](../output/continuity/evidence/search-hold.json) |
| 缩小按钮画布后出现 WebView 主线程回读，排歌时卡顿 | `adcdee7` | [绘制调用对照](../output/continuity/evidence/search-copy.json) · [只改变按钮参数](../output/continuity/evidence/search-paint.json) · [输出修复版交替安装](../output/continuity/evidence/search-latency.html) |
| 合并来源后搜索计数仍是原始条数，空列表又称已找到 | `7971fae` | [独听、筛选、部分合并、空搜索、添加歌单、点歌](../scripts/verify-search-counts.mjs) |
| Android 首页反向滚动、持续存在的行尾菜单画布 | `1ea1b2f`、`118d6fe`、`97b6e93` | [首页、菜单和返回](../scripts/verify-android-home-scroll.mjs) |
| 封面未就绪时旧图串色、加载失败显示示例专辑 | `857fe5e`、`5cd85e2` | [画面索引](../output/continuity/evidence/gallery.html) |
| 房间歌曲方形底、玻璃提示空白、动效选项断行 | `5c8204c`、`0efcc28`、`fc39700` | [房间按钮](../scripts/verify-room-current-glass.mjs) · [提示对比](../scripts/verify-toast-contrast.mjs) |
| 关闭本机服务时请求仍在使用数据库 | `350f73f` | [关闭与读取并发](../tests/local-server.test.js) |
| 玻璃菜单缺图标、停用动作名称不准 | `89f4462` | [触控与键盘](../scripts/verify-collection-menu.mjs) |
| Android 一次返回连歌单一起退出 | `3799e5c` | [系统返回、保存与换歌](../scripts/verify-android-collection-back.mjs) |
| 播放或收藏更新吞掉正在点击的菜单 | `2a6cf7f` | [自然换歌、按住、搜索、失效与取消](../scripts/verify-collection-playback.mjs) |
| 媒体控制、诊断重发及撤回时两端发生了什么 | `0ee29e8` | [双端顺序与重发](../scripts/verify-media-diagnostics.mjs) |
| 锁屏换歌时重复状态更新导致系统拒绝媒体服务 | `e42d83d` | [同一播放状态重发](../scripts/verify-android-background.mjs) · [判定单测](../tests/media-session.test.js) |
| Android 锁屏的独听和共听能否连续跨曲 | `ce314db` | [锁屏长听采样](../scripts/qa/android-endurance.mjs) |
| 迟到回包覆盖收藏、重试误删、两个页面相互抵消 | `89cfbfb` | [连续收藏、丢确认、同账号与视频交错](../scripts/verify-favorites-continuity.mjs) |
| 首个房间时钟样本未定导致稳定的解码差被反复纠正 | `45b9edc` | [启动期、失信与跳变](../tests/playback-sync.test.js) |
| 拖到缺少数据的位置显示正在播，点暂停影响同伴，恢复后先重放过时片段 | `f39f6ec` | [两端真实触控](../scripts/verify-late-seek.mjs) · [过期定位与取消](../tests/client-audio.test.js) |
| 定位时仍解码旧片段、早到的定位事件和晚到的缓冲范围 | `8c64192` | [按位置变调的信号](../scripts/qa/seek-signal.mjs) · [本机音量、丢事件和中断恢复](../tests/client-audio.test.js) |
| AAC 位置差在 270 毫秒附近抖动，触发多余调速 | `43e6fa8` | [边界与真实漂移](../tests/playback-sync.test.js) · [同房断网和延迟重连](../output/continuity/jitter-pair.mjs) |
| 有缓冲时，时钟样本到期后自行加速跳转 | `ec310aa` | [74 秒复验](../scripts/verify-listening-continuity.mjs) · [每次时钟判断](../output/continuity/evidence/clock-expiry.json) |
| WebKit 榜单或每日首行空白，回包后其他歌曲菜单丢失 | `258f6dc` | [双端点歌](../scripts/verify-home-menu-continuity.mjs) · [截图与逐次记录](../output/continuity/evidence/home-rows.json) |
| 手机松手误删邻曲，短列表的关闭键移动 | `47c80dc` | [触摸与鼠标](../scripts/verify-queue-press.mjs) |
| 按住切歌时自然换歌造成连跳，同时暂停反而恢复播放 | `e388a2c`、`cd74818` | [按住到松手](../scripts/verify-held-transport.mjs) · [重连期间的本机暂停](../scripts/verify-playback-recovery-ui.mjs) |
| WebKit 跟回房间后仍短暂播放暂停前的片段 | `87f0fba` | [变调信号和时间线](../output/continuity/evidence/rejoin.html) · [双人房间对照](../scripts/verify-room-rejoin-sound.mjs) |
| 断连时切歌，新曲开头又自动调速和定位 | `50bf9bc` | [首次定位回归](../tests/playback-sync.test.js) · [三轮曲尾断连](../output/continuity/evidence/room-start.json) |
| 页面暂时忙碌或回前台后播放自行跳进度 | `d1ad483` | [逐场对照](../output/continuity/evidence/clock-gap.html) · [调速代价](../output/continuity/evidence/decoder-rate.json) |
| 听众在后台失联，投票换歌后首次定位被丢弃 | `d1ad483` | [双端与待播顺序](../scripts/verify-playback-page-gaps.mjs) · [断网期间的操作](../output/continuity/evidence/hidden-intent.json) |
| 定位到未缓冲的位置，旧片段在时钟推进后仍有信号 | `e1f815a` | [恢复信号分段](../output/continuity/evidence/seek-output.json) · [跨段、停止与音量](../tests/client-audio.test.js) |
| 进房后首次读取失败，恢复先返回空状态 | `6c399e7` | [进房和重试](../scripts/verify-room-entry.mjs) · [断开记录](../output/continuity/evidence/entry.json) |
| 搜索弹窗为被裁掉的阴影分配位图，禁用 WebGL2 仍有空画布 | `beb186a` | [搜索范围键盘与触摸](../scripts/verify-glass-search.mjs) · [画布和截图](../output/continuity/evidence/search-glass.json) |
| 熄屏期间客户端完播请求少于实际换歌次数 | `7a3e512` | [隔离库与双端版本比对](../scripts/qa/android-transitions.mjs) · [验证断言](../tests/android-continuity.test.js) |

这些脚本使用隔离环境。启动参数和需要的设备见各脚本开头或对应专项回执。不要对日常使用的账号、手机和 4181 运行故障注入。

<a id="transfer-review"></a>
## 前期改进 · 换设备重播、提示首帧和扫码反馈

[24 组前后图](../output/continuity/evidence/transfer.html) · [逐次结果和文件指纹](../output/continuity/evidence/transfer.json) · [复核脚本](../output/continuity/finish-report.py) · [旧版改动范围](../output/continuity/history-87f52a2/manifest.json)

**另一台已经播完。** 原来点击「在这台继续听」能把播放权拿过来，曲目仍停在结尾。安卓两次原始记录都到第 90 秒，接管返回成功，媒体一直是暂停和已结束。新版只在自然结束且由别处输出时给出「在这台重播」。点一次，服务端同时核对曲目、版本、自然结束和接管方，再从头播。手动暂停、睡眠定时、旧请求、重复接管和只是靠近曲尾单独测试。旧客户端不带重播意图时仍沿用原行为。无表结构改动。

| 可复现步骤 | `87f52a2` | `abfc0e1` | 对照 |
|---|---:|---:|---|
| 两独立会话登录同一隔离账号。桌面将 90 秒 WAV 拖到 88.35 秒，等自然结束。在 Android 16 模拟器轻点迷你播放 | 0/6 | 5/6 | [旧](../output/continuity/android/pre-transfer/pair-replay/1/glass.json) · [新](../output/continuity/android/badge/pair-replay/1/glass.json) · [方法](../output/continuity/android/finished-compare.mjs) |
| 同一浏览器的两个播放页面，12 秒音频播到结尾。迷你、沉浸、默认首页和封面首页各按一次 | 0/16 | 48/48 | 经典和玻璃各测，旧版各一轮，新版各三轮。[Chromium](../output/continuity/transfer/screens/delivery/chromium/summary.json) · [WebKit](../output/continuity/transfer/screens/delivery/webkit/summary.json) · [方法](../scripts/verify-solo-transfer.mjs) |
| 保留入场动画，触发反馈提交失败、重试成功和重复提交限制 | 0/18 | 18/18 | [早期画面](../output/continuity/transfer/motion-before/webkit/checks.json) · [复验](../output/continuity/transfer/motion-done/webkit/checks.json) · [方法](../scripts/verify-toast-contrast.mjs) |
| 无浏览器扩展，模拟无验证入口、有官方入口、查询中和待确认，授权后取消重新连接 | 0/12 | 12/12 | [Chromium](../output/continuity/platform-review/final/chromium/checks.json) · [WebKit](../output/continuity/platform-review/final/webkit/checks.json) · [方法](../scripts/verify-platform-return.mjs) |

安卓两版使用同一模拟器和相同的六次操作，经典和玻璃各三次。旧版六次都换了设备却没播，媒体停在 90 秒。新版六次只各提交一次接管，进度从开头推进到 0.55–1.24 秒，原设备均已停下。按首个有效样本后约 1.12 秒要再走过 0.55 秒的标准，首次只有 5/6 通过。[第二轮经典](../output/continuity/android/badge/pair-replay/2/classic.json)在 1130 毫秒内仅从 0.123 秒走到 0.549 秒，期间已可播放，没有暂停或错误。原样本没有更晚的记录，无法确定之后是否恢复。在同一安装包[另跑六次并延长观察](../output/continuity/android/badge/pair-clock/status)，保留原判据，截图后再等 4.5 秒，两次采样实际相隔 4.73–4.77 秒，6/6 通过，后段各推进 4.73–4.77 秒。[加测脚本](../output/continuity/android/finished-clock.mjs)与[逐次数据](../output/continuity/evidence/transfer.json)可回查。另做[指定重播按钮的六次复验](../output/continuity/android/badge/transfer/1/glass.json)和[歌单末项操作](../output/continuity/android/badge/menu-1/glass.json)，后者先拒绝远端写入，主动接管后实际入列一首。最初两次试跑用本地 HTTP，桌面没能起播，未进入接管步骤。[准备阶段一](../output/continuity/history-54f69d2/android/badge/pilot-finish/1/glass.json) · [二](../output/continuity/history-54f69d2/android/badge/pilot-check/1/glass.json) · [同一隔离 HTTPS 服务的试跑](../output/continuity/history-54f69d2/android/badge/pilot-https/1/glass.json)。模拟音频与静音解码只用于核对时钟、媒体事件和控制范围。

**提示文字出现太晚。** 旧版按元素宽度居中又同时改变透明度和位移，内容刚切换时首张截图可能几乎空白。安卓旧版三轮共 9 组通过 6/9，另录动画时三个模式的首个透明度都是 0。桌面 18 组有 16 组首张画面中至少一张对比估值低于 3。改由布局居中，入场只做垂直位移，保留退出和减少动效。宿主渲染三轮 9/9，最小系统截图对比估值 12.61。另测软件渲染 3/3。判定包括至少 24 个像素达到 3 倍对比、提示在屏内和保留状态语义。首张指检测到文本后能取到的第一张图，逐帧另查样式，截图估值不等同于完整无障碍认证。[对照](../output/continuity/evidence/transfer.html#10) · [逐帧记录](../output/continuity/android/badge/motion-1/glass.json)

<a id="transfer-time"></a>
### 服务端修复后再次检查换机和连接账号

重复同样的操作。在另一台设备已自然播完后，从迷你播放器、沉浸页、默认首页和封面首页分别点「在这台重播」。每个入口两种主题各三次。下面列点击到接管成功，以及点击到第一次观察到媒体位置超过 0.1 秒的时间，单位为毫秒。接管响应、媒体时间向前和实际扬声器声音是三个不同的时刻。

| 应用 | 浏览器与记录 | 正确重播 | 确认接管 | 确认媒体推进 | 扫码反馈 |
| --- | --- | ---: | ---: | ---: | ---: |
| 界面定版 `abfc0e1` | [Chromium](../output/continuity/transfer/screens/delivery/chromium/summary.json) | 24/24 | 74–103 | 3,702–3,750 | [模拟 6/6](../output/continuity/platform-review/final/chromium/checks.json) |
| 界面定版 `abfc0e1` | [WebKit](../output/continuity/transfer/screens/delivery/webkit/summary.json) | 24/24 | 35–361 | 3,855–4,130 | [模拟 6/6](../output/continuity/platform-review/final/webkit/checks.json) |
| 曲尾修复后 `fe63e46` | [Chromium](../output/continuity/transfer/screens/tail/chromium/summary.json) | 24/24 | 74–142 | 3,673–3,783 | [模拟 6/6](../output/continuity/platform-review/tail/chromium/checks.json) |
| 曲尾修复后 `fe63e46` | [WebKit](../output/continuity/transfer/screens/tail/webkit/summary.json) | 24/24 | 39–998 | 3,826–4,441 | [模拟 6/6](../output/continuity/platform-review/tail/webkit/checks.json) |

两版每次只提交一次重播接管，旧端都已停下。两版共 96 次接管均沿用 3,500 毫秒的换机等待，即使上一台设备已经报告自然结束。复验没有将接管请求成功直接计成起播。两版的网易云反馈都使用本地模拟，不代表真实授权成功。
