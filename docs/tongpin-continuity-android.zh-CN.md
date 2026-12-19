# 同频 · Android WebView 本机验收

[返回清单](tongpin-continuity-acceptance.zh-CN.md)　[桌面故障复现](tongpin-continuity-playback.zh-CN.md#source-order)　[同帧滚动对照](#cover-wrap)　[熄屏长听](#android-solo-gap)　[液态玻璃](tongpin-continuity-glass.zh-CN.md)

本轮只用独立调试包和只读 Android 16 模拟器，WebView 133.0.6943.137。与桌面同房时，另一名听众为独立的 Chrome 159 进程。使用隔离服务、不同测试账号、真实媒体元素和可解码的本地测试音。采样媒体位置与系统事件，未实测实体机、省电策略、蜂窝切换、蓝牙或扬声器输出。

### 安装包范围

应用 `44f5a59` 的[构建](../output/continuity/android/build-cancel.log)、[Lint](../output/continuity/android/lint-cancel.log)和[调试包签名检查](../output/continuity/android/cancel/signer.log)均已完成。包内 [211 份资源逐字节一致](../output/continuity/android/cancel/asset-check.json)，Android 构建处理 `music.html`、`styles.css` 并额外包含 `android-safe-area.css`。另对每个实际测试包复核文件散列与 93 份相同路径的应用资源，包括房间、播放、同步和账号脚本。没有在用户实体机安装，也未发布正式包。

<a id="source-order"></a>

## 断网时取源和心跳谁先失败

首次用 `3c507a6` 未强制顺序时，三场恢复一场。两场取源先失败，另一场先观察到房间断开，1,456 毫秒后确认恢复。`0fbf632` 相同条件下六场全部恢复，从放行至确认用了 1,007–2,449 毫秒。下面再专门控制心跳顺序，以免只在碰巧合适的时机测到成功。后续 `44f5a59` 修改了等待中的手动取消，分别重跑没有操作和主动取消。

### 强制让取源先超时

按[复现场景](../scripts/qa/android-startup-outage.mjs)重跑。桌面建房，手机入房。只拦住手机第一条媒体流和第二次解析，第 7.9 秒做一次只读确认，第 10 秒阻断控制链 20.4 秒，放行后再观察 10 秒。三版复现脚本哈希相同，每轮重新启动客户端并确认登录延续。每格时间均为毫秒。「间隔」是从取源超时到客户端首次判定房间断开。恢复时间从服务放行起算，要求连续两次同曲推进。末差取两端媒体时间的绝对差，只有已推进的场次列出。

| 回执 | 主题 | 间隔 | 取源次数 | 恢复确认 | 末段本机进度 | 末差 | 同房端暂停 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| [3c507a6 · 1](../output/continuity/priority19/mobile/matched-webqr/1-classic/result.json) | 经典 | 9047 | 2 | 未恢复 | 0 | — | 0 |
| [3c507a6 · 2](../output/continuity/priority19/mobile/matched-webqr/2-glass/result.json) | 玻璃 | 10044 | 2 | 未恢复 | 0 | — | 0 |
| [3c507a6 · 3](../output/continuity/priority19/mobile/matched-webqr/3-classic/result.json) | 经典 | 10011 | 2 | 未恢复 | 0 | — | 0 |
| [3c507a6 · 4](../output/continuity/priority19/mobile/matched-webqr/4-glass/result.json) | 玻璃 | 10049 | 2 | 未恢复 | 0 | — | 0 |
| [3c507a6 · 5](../output/continuity/priority19/mobile/matched-webqr/5-classic/result.json) | 经典 | 10017 | 2 | 未恢复 | 0 | — | 0 |
| [3c507a6 · 6](../output/continuity/priority19/mobile/matched-webqr/6-glass/result.json) | 玻璃 | 10016 | 2 | 未恢复 | 0 | — | 0 |
| [0fbf632 · 1](../output/continuity/priority19/mobile/matched-heartbeat/1-classic/result.json) | 经典 | 13 | 3 | 1168 | 40525 | 321 | 0 |
| [0fbf632 · 2](../output/continuity/priority19/mobile/matched-heartbeat/2-glass/result.json) | 玻璃 | 21 | 3 | 2114 | 40359 | 166 | 0 |
| [0fbf632 · 3](../output/continuity/priority19/mobile/matched-heartbeat/3-classic/result.json) | 经典 | 6 | 3 | 1870 | 40510 | 264 | 0 |
| [0fbf632 · 4](../output/continuity/priority19/mobile/matched-heartbeat/4-glass/result.json) | 玻璃 | 6 | 3 | 1144 | 39982 | 75 | 0 |
| [0fbf632 · 5](../output/continuity/priority19/mobile/matched-heartbeat/5-classic/result.json) | 经典 | 21 | 3 | 1803 | 40369 | 350 | 0 |
| [0fbf632 · 6](../output/continuity/priority19/mobile/matched-heartbeat/6-glass/result.json) | 玻璃 | 24 | 3 | 2154 | 40143 | 120 | 0 |
| [44f5a59 · 1](../output/continuity/priority19/mobile/matched-cancel/1-classic/result.json) | 经典 | 38 | 3 | 763 | 40233 | 355 | 0 |
| [44f5a59 · 2](../output/continuity/priority19/mobile/matched-cancel/2-glass/result.json) | 玻璃 | 16 | 3 | 5043 | 40108 | 74 | 0 |
| [44f5a59 · 3](../output/continuity/priority19/mobile/matched-cancel/3-classic/result.json) | 经典 | 332 | 3 | 1888 | 40428 | 484 | 0 |
| [44f5a59 · 4](../output/continuity/priority19/mobile/matched-cancel/4-glass/result.json) | 玻璃 | 413 | 3 | 2344 | 40130 | 576 | 0 |
| [44f5a59 · 5](../output/continuity/priority19/mobile/matched-cancel/5-classic/result.json) | 经典 | 124 | 3 | 1736 | 40272 | 375 | 0 |
| [44f5a59 · 6](../output/continuity/priority19/mobile/matched-cancel/6-glass/result.json) | 玻璃 | 63 | 3 | 2386 | 40186 | 68 | 0 |

应用 `3c507a6` 恢复 0/6，应用 `0fbf632` 恢复 6/6。成功场次从放行到两端推进 1144–2154 毫秒，末差 75–350 毫秒。房主在前两版 12 轮均未被暂停。没有新增播放操作，失败的旧版即使房间重新连通，仍然停在 0 秒。[含未控制顺序的测试与包内脚本校验](../output/continuity/evidence/mobile-recovery.json)

最新应用 `44f5a59` 复验 6/6，恢复 763–5043 毫秒，末差 68–576 毫秒，房主额外暂停 0 次。三版同一手法共 18 轮，设备端没有发出房间控制请求。

[本轮最慢的第二场](../output/continuity/priority19/mobile/matched-cancel/2-glass/result.json)从服务放行到收到新的解析请求为 2,331 毫秒，收到新的媒体请求为 4,011 毫秒，连续采样确认推进为 5,043 毫秒。其中有一次读取两端状态用了 1,131 毫秒。这个数字包含等待房间确认、加载以及采样开销，无法进一步归为某一种网络或渲染故障。

### Android 上取消和主动跟回

沿用上面的独立桌面房主和调试包。在模拟器 WebView 里切换迷你或沉浸播放器后点击界面，不调用暂停方法代替。断网时取消，放行后仍等十秒，确认本机保持暂停、房主没有被暂停。再从原按钮点「跟回房间」并观察两端进度。[复验逻辑](../output/continuity/priority19/intent-qa-android.mjs) · [桌面对照](tongpin-continuity-playback.zh-CN.md#cancel)

| 设备 | 断开后操作 | 当前版 | 记录 |
| --- | --- | --- | --- |
| Android WebView | 16.5 秒，玻璃迷你 | 3/3 | [1](../output/continuity/priority19/mobile/cancel-buttons/1-glass/result.json)、[2](../output/continuity/priority19/mobile/cancel-buttons/3-glass/result.json)、[3](../output/continuity/priority19/mobile/cancel-buttons/5-glass/result.json) |
| Android WebView | 10 秒，经典沉浸 | 3/3 | [1](../output/continuity/priority19/mobile/cancel-buttons/2-classic/result.json)、[2](../output/continuity/priority19/mobile/cancel-buttons/4-classic/result.json)、[3](../output/continuity/priority19/mobile/cancel-buttons/6-classic/result.json) |

## 同房切换、后台和熄屏

前一版三场、本轮两场。只切断模拟器控制链，房主在独立浏览器。每轮含首次起播、断开约 2.1 秒、断开约 8.2 秒、断开时房主定位、断开时投票、回到前台六个阶段。每个阶段均检查同曲同版本、时钟及控制范围。下表中确认时间与成对采样的 P95 按同一阶段顺序排列，单位为毫秒。正常切歌和显式操作另看原记录。

| 应用和主题 | 检查 | 六阶段确认时间 | 六阶段进度差 P95 | 逐次记录 |
| --- | --- | --- | --- | --- |
| 0fbf632 · 经典 | 64/64 | 322、373、431、694、465、312 | 393、389、542、110、4、6 | [第 1 场](../output/continuity/android/heartbeat/normal19/1-classic/room.json) |
| 0fbf632 · 玻璃 | 64/64 | 316、387、377、374、578、315 | 238、167、579、78、18、43 | [第 2 场](../output/continuity/android/heartbeat/normal19/2-glass/room.json) |
| 0fbf632 · 经典 | 64/64 | 313、378、434、412、418、312 | 290、283、449、105、24、23 | [第 3 场](../output/continuity/android/heartbeat/normal19/3-classic/room.json) |
| 44f5a59 · 经典 | 64/64 | 350、368、449、442、546、317 | 311、263、491、94、12、16 | [第 1 场](../output/continuity/android/cancel/normal19/1-classic/room.json) |
| 44f5a59 · 玻璃 | 64/64 | 342、398、428、509、567、352 | 294、273、448、21、3、123 | [第 2 场](../output/continuity/android/cancel/normal19/2-glass/room.json) |

本轮 2 个独立房间场次共 128 项检查通过。只统计中间四个有掉线的阶段，确认恢复 368–567 毫秒。这里的确认不等于逐样本同步，进度差见表。两场分别覆盖经典和玻璃，未对每个组合重复三次。[测试步骤](../scripts/verify-android-room.mjs) · [执行记录](../output/continuity/android/cancel/normal19/status)

### 熄屏核对

玻璃主题一场重复三次短断、三次长断。另两场用系统媒体控制分别在宽限内和宽限后暂停，保持本机暂停，等用户主动恢复。确认时间在前六次从重新放行算，后两次从主动恢复指令算，避免把用户要求的暂停计成故障等待。

| 应用和模式 | 断开 ms | 本机新增暂停 | 确认继续 ms | 通过 | 记录 |
| --- | --- | --- | --- | --- | --- |
| 0fbf632 · 交替断网 | 2100 | 0 | 334 | 通过 | [第 1 次](../output/continuity/android/heartbeat/screen19/1-cycle-glass.json) |
| 0fbf632 · 交替断网 | 7300 | 1 | 461 | 通过 | [第 2 次](../output/continuity/android/heartbeat/screen19/1-cycle-glass.json) |
| 0fbf632 · 交替断网 | 2100 | 0 | 320 | 通过 | [第 3 次](../output/continuity/android/heartbeat/screen19/1-cycle-glass.json) |
| 0fbf632 · 交替断网 | 7300 | 1 | 740 | 通过 | [第 4 次](../output/continuity/android/heartbeat/screen19/1-cycle-glass.json) |
| 0fbf632 · 交替断网 | 2100 | 0 | 323 | 通过 | [第 5 次](../output/continuity/android/heartbeat/screen19/1-cycle-glass.json) |
| 0fbf632 · 交替断网 | 7300 | 1 | 372 | 通过 | [第 6 次](../output/continuity/android/heartbeat/screen19/1-cycle-glass.json) |
| 0fbf632 · 宽限内按下 | 7300 | 1 | 296 | 通过 | [第 1 次](../output/continuity/android/heartbeat/screen19/2-pause-early-classic.json) |
| 0fbf632 · 宽限后按下 | 7300 | 1 | 303 | 通过 | [第 1 次](../output/continuity/android/heartbeat/screen19/3-pause-late-glass.json) |
| 44f5a59 · 交替断网 | 2100 | 0 | 365 | 通过 | [第 1 次](../output/continuity/android/cancel/screen19/1-cycle-glass.json) |
| 44f5a59 · 交替断网 | 7300 | 1 | 427 | 通过 | [第 2 次](../output/continuity/android/cancel/screen19/1-cycle-glass.json) |
| 44f5a59 · 交替断网 | 2100 | 0 | 345 | 通过 | [第 3 次](../output/continuity/android/cancel/screen19/1-cycle-glass.json) |
| 44f5a59 · 交替断网 | 7300 | 1 | 495 | 通过 | [第 4 次](../output/continuity/android/cancel/screen19/1-cycle-glass.json) |
| 44f5a59 · 交替断网 | 2100 | 0 | 389 | 通过 | [第 5 次](../output/continuity/android/cancel/screen19/1-cycle-glass.json) |
| 44f5a59 · 交替断网 | 7300 | 1 | 471 | 通过 | [第 6 次](../output/continuity/android/cancel/screen19/1-cycle-glass.json) |
| 44f5a59 · 宽限内按下 | 7300 | 1 | 370 | 通过 | [第 1 次](../output/continuity/android/cancel/screen19/2-pause-early-classic.json) |
| 44f5a59 · 宽限后按下 | 7300 | 1 | 306 | 通过 | [第 1 次](../output/continuity/android/cancel/screen19/3-pause-late-glass.json) |

最新一次熄屏循环中，三次 2.1 秒断连均未新增暂停，三次 7.3 秒断连均只增加一次本机暂停。放行至确认恢复 345–495 毫秒。另两次系统媒体操作从恢复指令到继续为 306–370 毫秒。[执行记录](../output/continuity/android/cancel/screen19/status) · [双端和熄屏汇总](../output/continuity/evidence/android-short.json)

## 模拟器多路压力和进程退出

另在同一个 WebView 进程执行[并发回放](../scripts/verify-weak-playback.mjs)，每组仅一名受扰者和一位同伴。四元素场同时跑优化开和关，两元素场只跑一组。先报每次进程是否完成，再列已完成的组是否恢复。未完成不补为成功。每次中途退出的四元素场都有两组无法判定。

| 应用和批次 | 元素 | 完成场次 | 进程提前退出 | 完成场中的恢复组 | 恢复 ms | 同伴暂停 | 数据 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| f71c199 | 4 | 3/3 | 0 | 0/6 | — | 0 | [1](../output/continuity/priority19/blackout/android-old/run-1.json)、[2](../output/continuity/priority19/blackout/android-old/run-2.json)、[3](../output/continuity/priority19/blackout/android-old/run-3.json) |
| 3c507a6 首批 | 4 | 2/4 | 2 | 4/4 | 324–331 | 0 | [1](../output/continuity/priority19/blackout/android/run-1.json)、[3](../output/continuity/priority19/blackout/android/run-3.json) |
| 3c507a6 复测 | 4 | 2/3 | 1 | 4/4 | 336–736 | 0 | [1](../output/continuity/priority19/blackout/android-repeat/run-1.json)、[3](../output/continuity/priority19/blackout/android-repeat/run-3.json) |
| 0fbf632 首批 | 4 | 3/3 | 0 | 6/6 | 330–340 | 0 | [1](../output/continuity/priority19/blackout/android-hb/run-1.json)、[2](../output/continuity/priority19/blackout/android-hb/run-2.json)、[3](../output/continuity/priority19/blackout/android-hb/run-3.json) |
| 0fbf632 复测 | 4 | 2/4 | 2 | 4/4 | 327–527 | 0 | [1](../output/continuity/priority19/blackout/android-hb-more/run-1.json)、[2](../output/continuity/priority19/blackout/android-hb-more/run-2.json) |
| 0fbf632 单组 | 2 | 3/3 | 0 | 3/3 | 332–453 | 0 | [1](../output/continuity/priority19/blackout/android-pair/run-1.json)、[2](../output/continuity/priority19/blackout/android-pair/run-2.json)、[3](../output/continuity/priority19/blackout/android-pair/run-3.json) |
| 44f5a59 | 4 | 2/3 | 1 | 4/4 | 300–701 | 0 | [2](../output/continuity/priority19/blackout/android-cancel/run-2.json)、[3](../output/continuity/priority19/blackout/android-cancel/run-3.json) |
| 44f5a59 单组 | 2 | 3/3 | 0 | 3/3 | 301–500 | 0 | [1](../output/continuity/priority19/blackout/android-cancel-pair/run-1.json)、[2](../output/continuity/priority19/blackout/android-cancel-pair/run-2.json)、[3](../output/continuity/priority19/blackout/android-cancel-pair/run-3.json) |

`3c507a6` 的四元素压力场中 3/7 退出，`0fbf632` 有 2/7 退出。本轮[四路首场](../output/continuity/priority19/blackout/android-cancel/system-1.txt)也记录到 Chromium 的 `Chrome_IOThread` 发生 `SIGTRAP`。调试通道随后超时，无完整媒体回执。保留为模拟器进程异常，不能据此断定 JavaScript 错误、真实手机或正常单播放器也会退出。[并发组和缺少回执的轮次](../output/continuity/evidence/startup-blackout.json)单独列出。正常 App 页面与独立桌面同房的数据见本页前半部分。

<a id="android-solo-gap"></a>

## 熄屏长听历史与保留样本

仅列以往完成的原场。每首 325 秒，11 次自然切歌，观察独听或与桌面同房。`1e5642a` 只改动了服务端曲尾逻辑，使用与 `f71c199` 一致的 WebView 页面。未给 `0fbf632` 或 `44f5a59` 计入任何长听。

| 后端 | 类型 | 实测时长 | 手机自然切歌 | 同房 P95 | 采样缺口 | 原判 |
| --- | --- | --- | --- | --- | --- | --- |
| [f71c199](../output/continuity/android/badge/asleep-solo/endurance.json) | 独听 | 3660.267 秒 | 11 | — | 0 | 通过 |
| [f71c199](../output/continuity/android/badge/asleep-room/endurance.json) | 同房 | 3660.128 秒 | 11 | 128 ms | 0 | 通过 |
| [1e5642a](../output/continuity/android/badge/decoder-solo/endurance.json) | 独听 | 3660.147 秒 | 11 | — | 1 | 未过 |
| [1e5642a](../output/continuity/android/badge/decoder-room/endurance.json) | 同房 | 3660.421 秒 | 11 | 238 ms | 0 | 通过 |

[第 7 首原场](../output/continuity/android/badge/decoder-solo/endurance.json)两次采样相隔 3,685 毫秒，媒体只前进 2,069 毫秒。期间没有暂停或断开事件。对照[模拟器音频日志](../output/continuity/evidence/android-io.html)能看到 15 条写入失败警告和一次 569 毫秒的混音写阻塞。无法据此判定整段是否有声，原判未通过。受用户本轮优先级限制，未另开一小时补测。

## 前期调试包 `f71c199` 的 Android 复验

这张表记录 `f71c199` 的独立调试包。下文硬件与软件图像对照使用此包。`4bc75a2` 是当时较早的输出修复版本，尚未调整共听收尾、独听开头和迷你音质按钮。不同版本单独统计。

[分项时间、原始记录与文件指纹](../output/continuity/evidence/android-release.json) · [任务顺序](../output/continuity/android/badge/regular/status) · [安装与资源核验](../output/continuity/android/badge/asset-check.json) · [重放脚本](../output/continuity/android/badge-regular.sh) · [复验统计](../output/continuity/badge-android.py)

下表通过数按记录文件计算，单个文件可包含多次操作或断网。时间单位为毫秒。断网时从恢复网络到观察到目标状态，主动暂停的用例要求保持暂停。双人行只列有离线注入的阶段。本机输出错误从注入开始到重新确认推进，不同阶段不能直接比较。未采集扬声器信号。


| 模拟器场景 | 严格通过 | 另计 | 计时样本 | 中位 / 最慢 |
| --- | --- | --- | --- | --- |
| 熄屏断网、暂停、媒体键与亮屏 | 18/18 | — | 36 | 329 / 1031 |
| 反复断网的单独复验 | 3/3 | — | 18 | 330 / 749 |
| 解锁后延长观察 | 6/6 | — | 9 | 712 / 781 |
| 仅轮询时自然切歌 | 3/3 | — | — | — |
| 重复启动后自然切歌 | 4/4 | — | — | — |
| 自然切歌与进度观察 | 4/4 | — | — | — |
| MP3 自然切歌 | 3/3 | — | — | — |
| 熄屏时注入本机输出错误 | 6/6 | — | 6 | 375.5 / 590 |
| 双人 AAC | 3/3 | 192 项断言 | 12 | 376 / 579 |
| 双人 8 kHz WAV | 3/3 | 192 项断言 | 12 | 390.5 / 722 |
| 双人 44.1 kHz WAV | 3/3 | 192 项断言 | 12 | 389.5 / 520 |
| 双人 MP3 | 3/3 | 192 项断言 | 12 | 401 / 527 |
| 搜索展开时自然切歌 | 9/9 | 450 个步骤 | — | — |
| 系统返回与待播菜单 | 2/2 | 12 次组操作 | — | — |
| 跨页收藏 | 1/1 | 2 次组操作 | — | — |

双人复验中，四种音频各三场，每场六个阶段。按单次取样不超过 80 毫秒、两端同曲同版本、进度连续推进的采样合并统计每阶段进度差。只在进入相应阶段后计时。

| 阶段 | 严格通过 | 确认中位 / 最慢 ms | 配对数 | P95 ms | 最大差 ms |
| --- | --- | --- | --- | --- | --- |
| 首次播放 | 12/12 | 313.5 / 1093 | 763 | 952 | 953 |
| 短断 | 12/12 | 364.5 / 398 | 747 | 951 | 953 |
| 长断 | 12/12 | 396 / 722 | 745 | 816 | 853 |
| 拖动跟回 | 12/12 | 397 / 712 | 743 | 545 | 587 |
| 投票切歌 | 12/12 | 415 / 579 | 737 | 593 | 625 |
| 亮屏返回 | 12/12 | 313 / 317 | 768 | 606 | 637 |


#### `f71c199`再测点按和播放

在同一模拟器交替安装 `4bc75a2` 和 `f71c199` 的独立调试包四轮，按相同顺序轮换玻璃与禁用 WebGL2 的玻璃。此组另加页面观察，不和上面八组混算。点击「下一首」时开始计时，观察约 1.2 秒。记录「已设为下一首」提示写入、此后第二次动画帧回调、16 毫秒定时器、媒体事件和 80 毫秒一次的媒体位置。没有人为延时修正。

| 条件 | 版本 | 提示写入 | 第二次帧回调 | 最大帧间隔 | 最大定时器间隔 | 单个最长任务 | 媒体推进 | 逐轮 |
|---|---|---:|---:|---:|---:|---:|---:|---|
| 玻璃 | 播放修复版 | 81.8–168 | 134.3–229.5 | 65.1–80.9 | 76.6–119.6 | 0–67 | 1216–1217 | [1](../output/continuity/android/saved/badge-pulse/1/1-natural-glass.json) · [2](../output/continuity/android/saved/badge-pulse/2/2-natural-glass.json) · [3](../output/continuity/android/saved/badge-pulse/3/1-natural-glass.json) · [4](../output/continuity/android/saved/badge-pulse/4/2-natural-glass.json) |
| 玻璃 | `f71c199` | 82–90.9 | 105.2–137.9 | 36.7–39.4 | 58.5–87.1 | 0–0 | 1216–1217 | [1](../output/continuity/android/badge/badge-pulse/1/1-natural-glass.json) · [2](../output/continuity/android/badge/badge-pulse/2/2-natural-glass.json) · [3](../output/continuity/android/badge/badge-pulse/3/1-natural-glass.json) · [4](../output/continuity/android/badge/badge-pulse/4/2-natural-glass.json) |
| 玻璃禁用 WebGL2 | 播放修复版 | 30.5–76.1 | 46.4–109.1 | 21.8–55.8 | 27.1–74.2 | 0–0 | 1217–1218 | [1](../output/continuity/android/saved/badge-pulse/1/2-natural-no-webgl.json) · [2](../output/continuity/android/saved/badge-pulse/2/1-natural-no-webgl.json) · [3](../output/continuity/android/saved/badge-pulse/3/2-natural-no-webgl.json) · [4](../output/continuity/android/saved/badge-pulse/4/1-natural-no-webgl.json) |
| 玻璃禁用 WebGL2 | `f71c199` | 25.3–50.4 | 40.2–65.2 | 22.3–30.7 | 23.4–48.6 | 0–0 | 1216–1218 | [1](../output/continuity/android/badge/badge-pulse/1/2-natural-no-webgl.json) · [2](../output/continuity/android/badge/badge-pulse/2/1-natural-no-webgl.json) · [3](../output/continuity/android/badge/badge-pulse/3/2-natural-no-webgl.json) · [4](../output/continuity/android/badge/badge-pulse/4/1-natural-no-webgl.json) |

各列为四轮最小到最大值，单位为毫秒。提示写入和帧回调不能确认系统合成屏幕的时刻。最大间隔从点击开始，比较相邻回调进入页面的实际时间。媒体元素的进度、就绪、声音信号与用户真正听到的输出是不同观测。此组没有采集扬声器。

[带时间戳的页面与媒体采样](../output/continuity/evidence/badge-pulse.json) · [采集实现](../output/continuity/android/pulse-search.mjs) · [装包顺序与运行](../output/continuity/android/compare-badge.sh)

<a id="cover-wrap"></a>
### 首行或第三行换行，下一行的字只剩一半

[推荐区逐像素记录](../output/continuity/evidence/android-wrap.json) · [复核脚本](../output/continuity/wrapped-report.py) · [运行用例](../scripts/verify-android-home-scroll.mjs) · [播放中第三首的重叠](../output/continuity/evidence/gallery.html#wrap-live) · [玻璃下的前后图](../output/continuity/evidence/gallery.html#wrap-glass-2)

起点的三张系统截图在下半屏检出约 107,030–153,832 个疑似错位的黄色像素。候选在有卡和本机接续后、两种渲染后端、三种显示方式各做三次，36 次中仍有 0 次检出黄色像素。还要单独检验变高的行。`3d3174b` 在普通歌名下已经没有大块残影，但第一首或第三首换行后，系统图仍会混入相邻的歌名和封面。网页截图里同一位置的文字却是完整的。没有观测到数据重复插入。

**怎样测。** 412 × 915 CSS 像素，先打开默认首页，保留「在这台继续听」或「在这台重播」。对同一推荐列表依次用短标题、第一首换行、第三首换行。35 帧内到 272 像素再返回，等待 10 帧。依次拍系统、WebView、系统图，核对可见封面仍命中本行、菜单与返回焦点。单独比较推荐区顶端至屏幕高度 77.7% 的 695,520 个像素。下表记录任一颜色通道差大于 65 的像素数量。系统与网页之间、两张系统图之间的高差异像素均须小于千分之一。此处不统计玻璃导航反射和底部播放器。

| 显示方式 | 标题 | 改前 · 软件 | 仅试改 · 软件 | 新包 · 软件 | 新包 · 宿主 | 图片 |
|---|---|---:|---:|---:|---:|---|
| 经典 | 单行 | 0 | 0 | 0 | 0 | [对照](../output/continuity/evidence/gallery.html#classic-safe) |
| 经典 | 第一首换行 | 2940 | 0 | 0 | 0 | [对照](../output/continuity/evidence/gallery.html#wrap-classic-2) |
| 经典 | 第三首换行 | 1952 | 0 | 0 | 0 | [对照](../output/continuity/evidence/gallery.html#wrap-classic-3) |
| 液态玻璃 | 单行 | 0 | 0 | 0 | 0 | [对照](../output/continuity/evidence/gallery.html#glass-safe) |
| 液态玻璃 | 第一首换行 | 2943 | 0 | 0 | 0 | [对照](../output/continuity/evidence/gallery.html#wrap-glass-2) |
| 液态玻璃 | 第三首换行 | 1952 | 0 | 0 | 0 | [对照](../output/continuity/evidence/gallery.html#wrap-glass-3) |
| 禁用 WebGL2 | 单行 | 0 | 0 | 0 | 0 | [对照](../output/continuity/evidence/gallery.html#no-webgl-safe) |
| 禁用 WebGL2 | 第一首换行 | 2943 | 0 | 0 | 0 | [对照](../output/continuity/evidence/gallery.html#wrap-no-webgl-2) |
| 禁用 WebGL2 | 第三首换行 | 1952 | 0 | 0 | 0 | [对照](../output/continuity/evidence/gallery.html#wrap-no-webgl-3) |

**取舍。** [16 组样式对照](../output/continuity/history-3d3174b/android/soft/overlap/compare.json)里，整行提升到独立图层会增加局部错位。只处理最前面三或五个封面，继续滚到 710 像素时仍有 1,784 个大色差像素。现在仅在 Android 默认首页的「为你推荐」隔离每个 52 像素封面。推荐项最多 12 个，封面式首页、发现和长歌单不受这条规则影响。另做[四个滚动位置的八次复查](../output/continuity/android/soft/offsets/compare.json)，整个滚动主体的大色差像素数量为 0–6，与上表针对推荐区的统计范围不同。

**额外检查仍有超线。** 上述八个滚动样本在屏幕高度 8.7% 至 35% 之间另作一次更敏感的比对，单通道差超过 18 的像素不多于 300 个算通过。修复前 3/8，新包首轮 6/8。相同操作再做两轮，共通过 18/24。超过阈值的记录保留在[首轮](../output/continuity/android/soft/offsets/areas.json)、[第二轮](../output/continuity/android/soft/offsets-2/areas.json)和[第三轮](../output/continuity/android/soft/offsets-3/areas.json)。[首张超线图](../output/continuity/android/soft/offsets/classic-card1-original-0-native.png)顶部 330 个，单通道最大差 64。[另一张](../output/continuity/android/soft/offsets/classic-bare3-original-354-native.png)有 809 个，横坐标 53–189，位于小封面列，整个滚动主体仅一个像素差超过 65。另有两处黄色像素与下方封面同列。系统图前后稳定，人工检查没再看到长标题和相邻歌曲互相覆盖。此次不把两种截图记为逐像素一致。

[按位置放大原图、网页图与系统复拍](../output/continuity/evidence/top-edges.html)。三轮每个位置的差异点坐标和差值逐一相同。出现 330 个差异点的一组中，搜索图标占 15 个，重播卡封面 252 个，右侧重播图标 63 个。另一组 809 个点都在封面列，第三首占 666 个。两次系统截图之间没有点超过 18，原标准保留 18/24。此分析按可见区域框选，未确定画面处理的具体环节。

使用 WebView 图层树复查，经典主题可绘制层从 11 到 23，记录的图层宽高乘积之和变化 +225,228 个像素。这里没有把面积换算成 GPU 内存。新包在软件渲染下，玻璃帧间隔 P95 为 66.7–100.1 毫秒，经典为 33.4 毫秒，宿主 GPU 玻璃为 16.8 毫秒。软件渲染流畅度仍有差距。模拟器合成与真机存在差异，尚需真机验证。

在已登录隔离调试包并出现接续卡的前提下，给脚本依次传入输出目录、模拟器标识、调试转发端口、`3 card wrapped`。只在当前页面替换合成歌名，结束后恢复。该流程不写入真实歌单。修改范围和回退点见[这一批的记录](../output/continuity/history-3d3174b/manifest.json)。

### 输入拼音、撤销，再确认中文搜索

[输入中的系统截图与提交结果](../output/continuity/evidence/gallery.html#compose-glass) · [经典主题](../output/continuity/evidence/gallery.html#compose-classic) · [采样与用例](../output/continuity/evidence/android-compose.json) · [验证脚本](../output/continuity/android/compose-device.mjs)

同一台 Android 16 模拟器只装有系统 LatinIME。在系统软键盘已显示时，通过 WebView 调试接口模拟输入法合成与提交。每步至少保留 720 毫秒，超过页面搜索等待的 350 毫秒。先输入 ting 并取消，再把 tong 改成 tongpin，确认「同频」。逐次核对选区、面板、请求、实际待播和音频时间。没有模拟真实拼音键盘选词，也没有向外部平台发请求。

| 主题 | 通过 | 确认前发出搜索 | 确认后发出搜索 | 最终行数 | 采样间媒体推进 ms | 记录 |
|---|---:|---:|---:|---:|---:|---|
| 玻璃 | 3/3 | 0 | 每场 1 次 | 12 | 4348–4372 | [1](../output/continuity/android/saved/compose-1-glass/results.json) · [2](../output/continuity/android/saved/compose-2-glass/results.json) · [3](../output/continuity/android/saved/compose-3-glass/results.json) |
| 经典 | 3/3 | 0 | 每场 1 次 | 12 | 4317–4405 | [1](../output/continuity/android/saved/compose-1-classic/results.json) · [2](../output/continuity/android/saved/compose-2-classic/results.json) · [3](../output/continuity/android/saved/compose-3-classic/results.json) |

六场均保留焦点和光标。取消未触发搜索，确认后只请求了「同频」。按系统返回关闭键盘后，面板仍打开，拖动后点选末行，两端各见同一条新增记录。播放没有额外暂停或报错。表内媒体推进只看第一个临时输入状态到确认后的采样，无法从中推算网络等待耗时。
