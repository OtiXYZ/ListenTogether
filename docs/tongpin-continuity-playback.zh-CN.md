# 同频 · 连续播放与故障回放

[返回验收清单](tongpin-continuity-acceptance.zh-CN.md)　[看可交互对照](../output/continuity/evidence/delivery.html)　[启动故障](#source-order)　[取消接续](#cancel)　[弱网开关](#network-tail)　[拖进度](#seek-delivery)　[长听范围](#long)　[模拟器](tongpin-continuity-android.zh-CN.md)

应用版本 `1eb7273`。本文所用房间和音频均在隔离环境中。只有[网易云专项](tongpin-continuity-acceptance.zh-CN.md#netease)使用真实平台授权和两首会员曲。本文的恢复要求媒体时间实际向前，能测量声音的场次另测解码后的信号。设备最终输出静音，未验收扬声器或耳机听感。

<a id="source-order"></a>

## 网络恢复后仍停在零秒

在 `fe63e46` 的[首轮音频限速](../output/continuity/candidate-tail-1/media.json)中，同一浏览器、同一个 HTTP/2 连接的多个请求被阻塞。服务端观察到对端的可用窗口在第 4.431–34.592 秒降为零，持续 30.161 秒。两个受扰端分别在 18.534、19.532 秒报取源恢复超时，约 34.6 秒重获房间状态，却都要等明确换歌后才出现首次 `playing`，当时已到 185.334 秒。同源三轮共 16/18 组达到双端同曲推进要求。沿这次失败复查时，分别测试了以下时序和操作。

1. **房间状态先失效。** 每首歌的一次音源恢复可能刚好碰上房间也断线。原来断线期间耗尽的请求不会再发，重连后空有一条仍在播放的房间时间线。`7add534` 记录中断时的曲目、版本、播放范围与音质，在房间再次确认且时间线仍有效时追加一次新解析。用掉后保留原限额，反复上线不会循环取源。
2. **音源请求先超时。** 首次修补在 Android 未控制两者顺序时只恢复 1/3。失败两场取源先报错，此时心跳还认为房间正常。`8860519` 在这种情况下复用一次有超时的房间读取。只有同次失联才能接续。健康答复、明确权限拒绝、切歌、暂停、离开、设备接管或版本变化均可使这次意图失效。下方的两端测试故意让取源先超时。
3. **用户想取消。** 再次补测发现，音源错误提示与自动恢复同时存在时，原有取消键会变成禁用状态。`1eb7273` 的[按钮复验](#cancel)与无操作自动恢复独立计数。

[应用代码](../public/audio-player.js)　[房间状态](../public/room-client.js)　[动作与文案](../public/playback-actions.js)　[音源恢复回归](../tests/client-audio.test.js)　[取源与心跳顺序的隔离回放](../scripts/qa/android-startup-outage.mjs)　[原始失败和并发对照](../output/continuity/evidence/startup-blackout.json)

这解释了可控环境中一种会失声的顺序。用户日常的那次掉线仍缺少两端同一时间的记录。未将其直接归入此类。

### 两个独立桌面进程

同一[取源超时场景](../scripts/qa/android-startup-outage.mjs)改用[浏览器客户端](../output/continuity/priority19/duo-run.mjs)。每版 Chromium 和 WebKit 各受扰三次，房主为另一个 Chromium 进程。前两版交替测试，第三版在同一套脚本上复测。放行后观察十秒，连续两次同曲推进才计恢复。末差是最后两端媒体位置相差的绝对值。失败时仍停在零秒，末差不与恢复场次混算。

| 受扰端与应用 | 恢复 | 放行至确认 ms | 末差 ms | 房主额外暂停 | 原记录 |
| --- | --- | --- | --- | --- | --- |
| chromium · `02febab` | 0/3 | — | — | 0 | [1](../output/continuity/priority19/desktop-test/matched/1-chromium-classic-02febab.json)、[2](../output/continuity/priority19/desktop-test/matched/3-chromium-glass-02febab.json)、[3](../output/continuity/priority19/desktop-test/matched/5-chromium-classic-02febab.json) |
| webkit · `02febab` | 0/3 | — | — | 0 | [1](../output/continuity/priority19/desktop-test/matched/2-webkit-glass-02febab.json)、[2](../output/continuity/priority19/desktop-test/matched/4-webkit-classic-02febab.json)、[3](../output/continuity/priority19/desktop-test/matched/6-webkit-glass-02febab.json) |
| chromium · `8860519` | 3/3 | 1126–1563 | 76–226 | 0 | [1](../output/continuity/priority19/desktop-test/matched/1-chromium-classic-8860519.json)、[2](../output/continuity/priority19/desktop-test/matched/3-chromium-glass-8860519.json)、[3](../output/continuity/priority19/desktop-test/matched/5-chromium-classic-8860519.json) |
| webkit · `8860519` | 3/3 | 943–1226 | 62–348 | 0 | [1](../output/continuity/priority19/desktop-test/matched/2-webkit-glass-8860519.json)、[2](../output/continuity/priority19/desktop-test/matched/4-webkit-classic-8860519.json)、[3](../output/continuity/priority19/desktop-test/matched/6-webkit-glass-8860519.json) |
| chromium · `1eb7273` | 3/3 | 1167–2545 | 460–1095 | 0 | [1](../output/continuity/priority19/desktop-test/final/1-chromium-classic-cancellable.json)、[2](../output/continuity/priority19/desktop-test/final/3-chromium-glass-cancellable.json)、[3](../output/continuity/priority19/desktop-test/final/5-chromium-classic-cancellable.json) |
| webkit · `1eb7273` | 3/3 | 1152–3010 | 74–357 | 0 | [1](../output/continuity/priority19/desktop-test/final/2-webkit-glass-cancellable.json)、[2](../output/continuity/priority19/desktop-test/final/4-webkit-classic-cancellable.json)、[3](../output/continuity/priority19/desktop-test/final/6-webkit-glass-cancellable.json) |

<a id="cancel"></a>

### 断网期间改变主意

在上面的时序下，`8860519` 已能自动救回中断的请求，但等候重连时播放器只给出不可点的「等待重连」。首次尝试在迷你播放器和沉浸播放器各失败一次，恢复网络以后两端继续播放。`1eb7273` 让这段等待也能取消。仅当确有一条可接续的请求时提供操作，取消后保留本机暂停。重新联网并主动点「跟回房间」才取源。沿用原来的房间状态、设备输出权限和播放版本，无需新建设置或迁移账号数据。

| 受扰端 | 断开后操作 | 旧版 | 当前版 | 验证 |
| --- | --- | --- | --- | --- |
| chromium | 16.5 秒，玻璃迷你 | 0/1 [1](../output/continuity/priority19/desktop-test/before-intent/1-chromium-glass-late-8860519.json) | 3/3 | [1](../output/continuity/priority19/desktop-test/after-intent/1-chromium-glass-late-cancellable.json)、[2](../output/continuity/priority19/desktop-test/after-intent/7-chromium-glass-late-cancellable.json)、[3](../output/continuity/priority19/desktop-test/after-intent/11-chromium-glass-late-cancellable.json) |
| chromium | 10 秒，经典沉浸 | 未测 | 3/3 | [1](../output/continuity/priority19/desktop-test/after-intent/5-chromium-classic-early-cancellable.json)、[2](../output/continuity/priority19/desktop-test/after-intent/9-chromium-classic-early-cancellable.json)、[3](../output/continuity/priority19/desktop-test/after-intent/13-chromium-classic-early-cancellable.json) |
| webkit | 16.5 秒，玻璃迷你 | 未测 | 3/3 | [1](../output/continuity/priority19/desktop-test/after-intent/6-webkit-glass-late-cancellable.json)、[2](../output/continuity/priority19/desktop-test/after-intent/10-webkit-glass-late-cancellable.json)、[3](../output/continuity/priority19/desktop-test/after-intent/14-webkit-glass-late-cancellable.json) |
| webkit | 10 秒，经典沉浸 | 0/1 [1](../output/continuity/priority19/desktop-test/before-intent/2-webkit-classic-early-8860519.json) | 3/3 | [1](../output/continuity/priority19/desktop-test/after-intent/2-webkit-classic-early-cancellable.json)、[2](../output/continuity/priority19/desktop-test/after-intent/8-webkit-classic-early-cancellable.json)、[3](../output/continuity/priority19/desktop-test/after-intent/12-webkit-classic-early-cancellable.json) |

实际点击取消后等待联网，继续观察十秒，要求本机仍为零秒、没有主动向房间提交控制、房主不停。再点跟回，观察约 4.4 秒，确认两人都在原曲，媒体时钟都在推进。恢复后主动跟回的样本不算作自动恢复。[复查步骤](../output/continuity/priority19/intent-qa.mjs)和[各场失败断言](../output/continuity/evidence/follow-room.json)。

另测房主在网络中断时[按暂停](../output/continuity/priority19/desktop-test/after-intent/3-chromium-classic-host-cancellable.json)和[拖至 74 秒](../output/continuity/priority19/desktop-test/after-intent/4-webkit-glass-seek-cancellable.json)各一次。前者双方保持暂停，后者本机看到新版本，原音源不复活，呈现「重试播放」。这两项在修补前也成立。它们只验证迟到的恢复不会覆盖房主意图，尚未覆盖所有操作排列。新增的 10 个代码用例中，[修复前](../output/continuity/priority19/cancel-first.log)有 8 个失败，[修复后](../output/continuity/priority19/cancel-verified.log)与相关用例一起通过 383 个。

### 同一浏览器的并发压力

[原脚本](../scripts/verify-weak-playback.mjs)在开始播放时挂起第一个音频和第二次解析，从第 10 秒起中断受扰端的房间读取约 20.4 秒。放行后约 10 秒再下达明确的暂停和切歌。要求在显式操作前观察到两端同曲、版本一致、连续向前的样本。表中给出从放行到确认的时间范围，未恢复的组不计耗时。健康端暂停不含最后主动发送的共享暂停。每次八个元素同时运行优化开和关，各含受扰端、同房同伴、另一房和静止的独听。四元素试验每次只测一个开关状态。

| 应用与条件 | 元素数 | 恢复组 | 放行至推进 ms | 同房端 / 另一房暂停次数 | 连接窗口连续为零的最久观测 ms | 逐次回执 |
| --- | --- | --- | --- | --- | --- | --- |
| 74b85f6 · 同源 | 8 | 6/6 | 322–338 | 2 / 2 | 29856 | [1](../output/continuity/priority19/blackout/base/run-1.json)、[2](../output/continuity/priority19/blackout/base/run-2.json)、[3](../output/continuity/priority19/blackout/base/run-3.json) |
| fe63e46 · 同源 | 8 | 0/6 | — | 0 / 0 | 0 | [1](../output/continuity/priority19/blackout/original/run-1.json)、[2](../output/continuity/priority19/blackout/original/run-2.json)、[3](../output/continuity/priority19/blackout/original/run-3.json) |
| 02febab · 同源 | 8 | 6/6 | 331–336 | 0 / 0 | 8527 | [1](../output/continuity/priority19/blackout/final/run-1.json)、[2](../output/continuity/priority19/blackout/final/run-2.json)、[3](../output/continuity/priority19/blackout/final/run-3.json) |
| 8860519 · 同源 | 8 | 6/6 | 329–345 | 0 / 0 | 4768 | [1](../output/continuity/priority19/blackout/heartbeat/run-1.json)、[2](../output/continuity/priority19/blackout/heartbeat/run-2.json)、[3](../output/continuity/priority19/blackout/heartbeat/run-3.json) |
| 1eb7273 · 首批同源 | 8 | 4/6 | 290–368 | 2 / 2 | 29685 | [1](../output/continuity/priority19/blackout/cancel/run-1.json)、[2](../output/continuity/priority19/blackout/cancel/run-2.json)、[3](../output/continuity/priority19/blackout/cancel/run-3.json) |
| 1eb7273 · 同源复查 | 8 | 6/6 | 277–315 | 0 / 0 | 4802 | [1](../output/continuity/priority19/blackout/cancel-repeat/run-1.json)、[2](../output/continuity/priority19/blackout/cancel-repeat/run-2.json)、[3](../output/continuity/priority19/blackout/cancel-repeat/run-3.json) |
| 1eb7273 · 分端口 | 8 | 6/6 | 277–303 | 0 / 0 | 6041 | [1](../output/continuity/priority19/blackout/cancel-split/run-1.json)、[2](../output/continuity/priority19/blackout/cancel-split/run-2.json)、[3](../output/continuity/priority19/blackout/cancel-split/run-3.json) |
| 1eb7273 · 同源，优化开 | 4 | 3/3 | 253–291 | 0 / 0 | 0 | [1](../output/continuity/priority19/blackout/cancel-single/run-1.json)、[2](../output/continuity/priority19/blackout/cancel-single/run-2.json)、[3](../output/continuity/priority19/blackout/cancel-single/run-3.json) |
| 1eb7273 · 同源，优化关 | 4 | 3/3 | 281–439 | 0 / 0 | 0 | [1](../output/continuity/priority19/blackout/cancel-off/run-1.json)、[2](../output/continuity/priority19/blackout/cancel-off/run-2.json)、[3](../output/continuity/priority19/blackout/cancel-off/run-3.json) |
| 1eb7273 · 同源，选标准音质 | 8 | 6/6 | 285–305 | 0 / 0 | 0 | [1](../output/continuity/priority19/blackout/cancel-standard/run-1.json)、[2](../output/continuity/priority19/blackout/cancel-standard/run-2.json)、[3](../output/continuity/priority19/blackout/cancel-standard/run-3.json) |

**保留未过的第二场。** `1eb7273` 首批 6 组中有 2 组未在规定时间内恢复，均来自同一场。第 14.496–44.181 秒，服务端采样记录到对端的 HTTP/2 连接窗口为零，持续 29.685 秒。房间服务在第 31.304 秒已经放行。两位同房对照和两位另一房听众也先失去心跳，约 29.36 秒出现本机暂停。约 44.37 秒才收到房间恢复，已越过 41.733 秒的显式暂停与 43.045 秒的换歌，不能计为恢复原曲。没有观察到受扰端写入共享控制。此场与起点阶段都出现过共享连接阻塞，在单设备播放时是否也会触发仍待确认。

[同源复查、分端口与四元素单组](../output/continuity/evidence/startup-blackout.json)分别改变媒体是否共用房间连接、同时下载的数量。[只改选择音质的对照](../output/continuity/priority19/standard-only.patch)保留开关和两组八个元素，让各端使用已存在的「标准」选项。同一配置追加 6 组均恢复，分端口恢复 6/6，减少到四个元素后优化开关各恢复 3/3，八元素均选标准音质恢复 6/6。最初的两组失败仍保留。每个连接约 250 毫秒采样一次，表中 0 表示未采到连续窗口为零的时段。基于同机测试服务的结果无法确定线上平台的协议和用户当时的网络。未延长权限失联后的宽限期来掩盖这个现象。[本机 4181 服务](../server/local-server.js)使用 Node HTTP，与压力场景所用的 HTTP/2 多路复用不同。

## 两名听众、真实房间服务与受控音源

用[双页面恢复脚本](../scripts/verify-playback-recovery.mjs)在同机启动隔离 HTTP、SSE、SQLite 和播放器。三版本每类各跑三轮。用媒体时钟推进确认恢复。控制行从网络恢复开始计时，音源行从新响应到媒体继续推进计时，单位为毫秒。最后两种故障应停止，只报请求次数。

`74b85f6` 的第 [1](../output/continuity/adv-base-1/recovery.json)、[2](../output/continuity/adv-base-2/recovery.json)、[3](../output/continuity/adv-base-3/recovery.json) 轮　`abfc0e1` 的第 [1](../output/continuity/adv-packaged-1/recovery.json)、[2](../output/continuity/adv-packaged-2/recovery.json)、[3](../output/continuity/adv-packaged-3/recovery.json) 轮　`1eb7273` 的第 [1](../output/continuity/adv-cancel-1/recovery.json)、[2](../output/continuity/adv-cancel-2/recovery.json)、[3](../output/continuity/adv-cancel-3/recovery.json) 轮。[逐项数据](../output/continuity/evidence/faults-browser.json)

| 故障 | 起点 74b85f6 | 界面修复后 abfc0e1 | 本次 1eb7273 |
| --- | --- | --- | --- |
| 连接断开 | 100、114、94 | 85、87、88 | 87、97、112 |
| 读取到错误 JSON | 89、88、95 | 87、88、87 | 85、90、89 |
| 房间返回 503 | 88、87、91 | 90、85、86 | 85、98、91 |
| 房间延迟 800 毫秒 | 90、88、88 | 86、85、86 | 85、93、86 |
| 失联 4.85 秒 | 99、88、95 | 86、87、92 | 86、91、91 |
| 失联 7.2 秒 | 95、87、104 | 87、86、88 | 86、89、87 |
| 临时 503 | 137、148、127 | 110、123、135 | 164、131、112 |
| 临时 502 | 128、150、168 | 126、120、129 | 107、120、178 |
| 临时 504 | 103、155、173 | 118、130、119 | 109、107、98 |
| 请求受限 429 | 132、111、134 | 128、133、124 | 113、194、136 |
| 地址失效 404 | 330、344、344 | 331、330、329 | 327、329、363 |
| 持续 503，列请求次数 | 2、2、2 | 2、2、2 | 2、2、2 |
| 授权被拒，列请求次数 | 1、1、1 | 1、1、1 | 1、1、1 |

本次 18 次控制异常都重新推进，恢复确认用时 85–112 毫秒。仅 3 次 7.2 秒失联超过宽限触发本机暂停，同伴新增暂停 0 次，受扰端写入播放操作 0 次。15 次音源故障从触发开始计为 335–2337 毫秒，收到有效响应后用时 98–363 毫秒。权限撤销仅停止本端，刷新保留本机暂停，投票和自然换曲没有重复。三轮各持续至少 180 秒的同曲对照记录 329、330、332 个采样，各轮 P95 为 23、28、71 毫秒。这里的错误码与受限音源由测试服务返回。

<a id="network-tail"></a>

## 三轮配对弱网回放

在同一台电脑上用 [Chromium 脚本](../scripts/verify-weak-playback.mjs)回放 WAV 128 kb/s 和 FLAC。每轮控制、音频、叠加各测优化开和关。每条连接配置重复三轮，两种配置合计每版 36 组。每场两组并行，共有 8 个真实媒体元素。每组含受扰端、同房健康端、另一房间和保持暂停的独听。它们共享浏览器进程。同源模式下，一个 HTTP/2 连接阻塞也会影响其他元素。分端口重跑用于区分这种情况，不能当作四台独立手机。

控制场景包含延迟、时钟偏差和失败重试。音频场景加入限速和停供。所有场景尾声都注入一次超过宽限的失联，之后明确暂停再切歌。起点、两版中间修复和交付应用分别保留原始回执。

- `74b85f6`　[同源 18 组](../output/continuity/paired-base-metrics.json) · [分端口 18 组](../output/continuity/paired-origins-base-metrics.json)。停供窗口 4557–4577 毫秒，失联窗口 6508–6636 毫秒。
- `02febab`　[同源 18 组](../output/continuity/candidate-webqr-metrics.json) · [分端口 18 组](../output/continuity/candidate-webqr-split-metrics.json)。停供窗口 4557–4585 毫秒，失联窗口 6510–6562 毫秒。
- `8860519`　[同源 18 组](../output/continuity/candidate-heartbeat-metrics.json) · [分端口 18 组](../output/continuity/candidate-heartbeat-split-metrics.json)。停供窗口 4556–4587 毫秒，失联窗口 6510–6535 毫秒。
- `1eb7273`　[同源 18 组](../output/continuity/candidate-cancel-metrics.json) · [分端口 18 组](../output/continuity/candidate-cancel-split-metrics.json)。停供窗口 4556–4567 毫秒，失联窗口 6512–6558 毫秒。

[逐组数据和文件校验](../output/continuity/evidence/network-delivery.json) · [冻结的运行输入](../output/continuity/priority19/all-snapshots.json) · [统计脚本](../scripts/summarize-listening-replays.mjs)

### 停顿和波及范围

下表的持续时间均为受影响端的累计毫秒。暂停与等待格为「次数 / 累计毫秒」。首次 `playing` 前的时间另列。把相邻 `waiting` 和 `pause` 合并直到下一次 `playing`。失联后宽限耗尽引发的本机暂停单列。纯等待只计 ≥100 毫秒，拆为从明确停供窗口开始的等待与其余等待。其余等待包括带宽不足、间歇供数等时段，不能全部归为程序异常。明确的全房暂停和切歌排除在这些数字之外。

| 版本 | 同曲推进 / 36 | 接受暂停与换歌 / 36 | 宽限耗尽 | 其余暂停 | 停供中开始等待 | 其余等待 | 同房端暂停 | 另一房暂停 | 两对照端等待 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 74b85f6 | 36 | 36 | 36 / 54907 | 8 / 78583 | 6 / 9272 | 33 / 53114 | 2 / 30037 | 2 / 30037 | 0 |
| 02febab | 36 | 36 | 36 / 54514 | 0 | 12 / 15480 | 72 / 200529 | 0 | 0 | 0 |
| 8860519 | 36 | 36 | 36 / 54432 | 0 | 12 / 16284 | 72 / 201360 | 0 | 0 | 0 |
| 1eb7273 | 36 | 36 | 36 / 54852 | 2 / 30063 | 9 / 13509 | 76 / 203140 | 2 / 30057 | 2 / 30062 | 4 / 2130 |

| 版本 | 实际定位 / 其中硬校时 | 源重载 / 备用请求 | 错曲采样 / 多余写入 / 误起播 | 控制恢复 | 媒体恢复 | 成对进度样本 | 36 组 P95 的中位数 / 最慢 | 未闭合区间 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 74b85f6 | 88 / 88 | 0 / 30 | 0 / 0 / 0 | 36 / 412 | 36 / 1086 | 28613 | 177 / 15423 | 0 |
| 02febab | 90 / 90 | 0 / 18 | 0 / 0 / 0 | 36 / 400 | 36 / 1002 | 30129 | 447.5 / 15405 | 0 |
| 8860519 | 90 / 90 | 0 / 18 | 0 / 0 / 0 | 36 / 392 | 36 / 1002 | 30134 | 459 / 15470 | 0 |
| 1eb7273 | 98 / 98 | 0 / 21 | 0 / 0 / 0 | 36 / 396 | 36 / 1109 | 29999 | 433.5 / 15585 | 0 |

恢复格为「确认数 / 最慢毫秒」，从各自恢复事件至连续两个采样确认向前推进。若窗口内本来就在播，也会有采样开销。进度差只统计两端同曲、同版本、同时推进的时刻。P95 按每组单独求值，不能代表所有停顿。硬校时和实际定位分别由诊断事件和媒体事件计数，备用请求不必然造成源重载。

### 开关效果

只看带有限速的音频和叠加场景，每行 6 组。开关同时改变起播、缓冲和跟房表现。

| 版本 | 连接 | 弱网优化 | 起播范围 | 其余暂停 | 全部等待 | 进度差 P95 中位数 / 最慢 | 稳定阶段 P95 最慢 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 74b85f6 | 同源 | 开 | 12818–12898 | 0 | 15 / 13446 | 329.5 / 450 | 240 |
| 74b85f6 | 同源 | 关 | 11000–11067 | 6 / 48555 | 24 / 48940 | 15316.5 / 15423 | 204 |
| 74b85f6 | 分端口 | 开 | 43532–44671 | 0 | 0 | 204 / 258 | 258 |
| 74b85f6 | 分端口 | 关 | 43531–44670 | 0 | 0 | 197 / 221 | 220 |
| 02febab | 同源 | 开 | 12803–12968 | 0 | 12 / 10644 | 447.5 / 477 | 313 |
| 02febab | 同源 | 关 | 10985–11154 | 0 | 30 / 96775 | 15291 / 15405 | 217 |
| 02febab | 分端口 | 开 | 12809–12874 | 0 | 12 / 11243 | 442 / 470 | 325 |
| 02febab | 分端口 | 关 | 10989–11056 | 0 | 30 / 97347 | 15304 / 15325 | 327 |
| 8860519 | 同源 | 开 | 12808–12821 | 0 | 12 / 11326 | 459 / 473 | 179 |
| 8860519 | 同源 | 关 | 10990–11005 | 0 | 30 / 97500 | 15294.5 / 15415 | 180 |
| 8860519 | 分端口 | 开 | 12807–12920 | 0 | 12 / 11389 | 454.5 / 481 | 197 |
| 8860519 | 分端口 | 关 | 10989–11097 | 0 | 30 / 97429 | 15373.5 / 15470 | 214 |
| 1eb7273 | 同源 | 开 | 12822–13041 | 0 | 12 / 10852 | 391 / 760 | 760 |
| 1eb7273 | 同源 | 关 | 10994–11284 | 0 | 30 / 96879 | 15395.5 / 15585 | 367 |
| 1eb7273 | 分端口 | 开 | 12816–13010 | 0 | 12 / 11340 | 433.5 / 843 | 843 |
| 1eb7273 | 分端口 | 关 | 11003–11245 | 0 | 30 / 97293 | 15399 / 15473 | 868 |

在交付应用的同源限速组，优化打开时最差一轮 P95 为 760 毫秒，关闭时为 15585 毫秒。分端口后分别为 843、15473 毫秒。不能据此保证任意网络都能连续供数。按同一浏览器和脚本比较，调度、流量窗口和解码起点仍可能改变结果。

### 对照到每种故障

每行三轮。P95 按运行顺序列出，空缺表示没有可计算样本。

| 版本 | 连接 | 故障与优化 | 起播 | 宽限耗尽 | 其余暂停 | 等待 | 控制恢复 | 媒体恢复 | 定位 / 重载 | 三轮进度差 P95 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 74b85f6 | 同源 | 控制 · 开 | 145–225 | 3 / 4537 | 1 / 15014 | 0 | 3 / 318 | 3 / 388 | 5 / 0 | 2、3、110 |
| 74b85f6 | 同源 | 控制 · 关 | 7–9 | 3 / 4536 | 1 / 15014 | 0 | 3 / 318 | 3 / 388 | 5 / 0 | 5、0、0 |
| 74b85f6 | 同源 | 音频 · 开 | 12824–12898 | 3 / 4532 | 0 | 9 / 7198 | 3 / 390 | 3 / 996 | 12 / 0 | 270、175、176 |
| 74b85f6 | 同源 | 音频 · 关 | 11005–11067 | 3 / 4531 | 3 / 24304 | 12 / 24389 | 3 / 390 | 3 / 996 | 9 / 0 | 15348、15308、15325 |
| 74b85f6 | 同源 | 叠加 · 开 | 12818–12846 | 3 / 4543 | 0 | 6 / 6248 | 3 / 381 | 3 / 990 | 12 / 0 | 450、389、389 |
| 74b85f6 | 同源 | 叠加 · 关 | 11000–11025 | 3 / 4542 | 3 / 24251 | 12 / 24551 | 3 / 381 | 3 / 990 | 9 / 0 | 15303、15301、15423 |
| 74b85f6 | 分端口 | 控制 · 开 | 209–274 | 3 / 4573 | 0 | 0 | 3 / 290 | 3 / 385 | 3 / 0 | 0、0、1 |
| 74b85f6 | 分端口 | 控制 · 关 | 13–23 | 3 / 4573 | 0 | 0 | 3 / 290 | 3 / 386 | 3 / 0 | 0、0、1 |
| 74b85f6 | 分端口 | 音频 · 开 | 44607–44648 | 3 / 4673 | 0 | 0 | 3 / 379 | 3 / 1086 | 6 / 0 | 178、230、258 |
| 74b85f6 | 分端口 | 音频 · 关 | 44610–44654 | 3 / 4671 | 0 | 0 | 3 / 379 | 3 / 1086 | 9 / 0 | 195、172、199 |
| 74b85f6 | 分端口 | 叠加 · 开 | 43532–44671 | 3 / 4598 | 0 | 0 | 3 / 412 | 3 / 1056 | 6 / 0 | 258、18、149 |
| 74b85f6 | 分端口 | 叠加 · 关 | 43531–44670 | 3 / 4598 | 0 | 0 | 3 / 412 | 3 / 1056 | 9 / 0 | 212、16、221 |
| 1eb7273 | 同源 | 控制 · 开 | 350–955 | 3 / 4619 | 1 / 15027 | 0 | 3 / 379 | 3 / 326 | 7 / 0 | 79、197、791 |
| 1eb7273 | 同源 | 控制 · 关 | 17–185 | 3 / 4617 | 1 / 15036 | 1 / 285 | 3 / 379 | 3 / 326 | 7 / 0 | 115、168、0 |
| 1eb7273 | 同源 | 音频 · 开 | 12897–13041 | 3 / 4552 | 0 | 6 / 3834 | 3 / 291 | 3 / 939 | 9 / 0 | 760、392、372 |
| 1eb7273 | 同源 | 音频 · 关 | 11077–11284 | 3 / 4549 | 0 | 15 / 47654 | 3 / 291 | 3 / 939 | 9 / 0 | 15562、15400、15295 |
| 1eb7273 | 同源 | 叠加 · 开 | 12822–12881 | 3 / 4592 | 0 | 6 / 7018 | 3 / 396 | 3 / 1066 | 12 / 0 | 346、390、717 |
| 1eb7273 | 同源 | 叠加 · 关 | 10994–11065 | 3 / 4592 | 0 | 15 / 49225 | 3 / 396 | 3 / 1066 | 9 / 0 | 15091、15391、15585 |
| 1eb7273 | 分端口 | 控制 · 开 | 159–362 | 3 / 4551 | 0 | 0 | 3 / 384 | 3 / 379 | 3 / 0 | 136、190、80 |
| 1eb7273 | 分端口 | 控制 · 关 | 17–68 | 3 / 4550 | 0 | 0 | 3 / 384 | 3 / 379 | 3 / 0 | 75、171、0 |
| 1eb7273 | 分端口 | 音频 · 开 | 12884–13010 | 3 / 4567 | 0 | 6 / 4813 | 3 / 395 | 3 / 944 | 9 / 0 | 843、370、469 |
| 1eb7273 | 分端口 | 音频 · 关 | 11064–11245 | 3 / 4565 | 0 | 15 / 48385 | 3 / 395 | 3 / 944 | 9 / 0 | 14870、15407、15473 |
| 1eb7273 | 分端口 | 叠加 · 开 | 12816–12876 | 3 / 4550 | 0 | 6 / 6527 | 3 / 376 | 3 / 1109 | 12 / 0 | 436、377、431 |
| 1eb7273 | 分端口 | 叠加 · 关 | 11003–11055 | 3 / 4548 | 0 | 15 / 48908 | 3 / 376 | 3 / 1109 | 9 / 0 | 15263、15404、15394 |

### 第一回合要等多久

分端口时，起点的播放器很晚才开始，起播以后几乎不再出现等待。把两版放在同一个时间窗口内复查，才看得出等待发生在什么时候。下表只取音频限速和叠加故障，从正常阶段开始的前 60 秒，每一行每版六场，尚未进入尾部的长断连。各格单位为秒。

| 连接 | 弱网优化 | 起点首播 | 本轮首播 | 起点播后停顿 | 本轮播后停顿 | 起点总等待 | 本轮总等待 | 播后停顿次数合计，起点 → 本轮 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 同源 | 开 | 12.839 | 12.889 | 2.243 | 1.903 | 15.078 | 14.774 | 20 → 15 |
| 同源 | 关 | 11.021 | 11.071 | 16.241 | 16.244 | 27.264 | 27.314 | 30 → 35 |
| 分端口 | 开 | 44.643 | 12.880 | 0.000 | 1.947 | 44.643 | 14.819 | 0 → 12 |
| 分端口 | 关 | 44.627 | 11.059 | 0.001 | 16.276 | 44.627 | 27.340 | 3 → 32 |

首播从同一轮开始算到首次 `playing`。播后停顿累计第一次播放后从 `waiting` 或 `pause` 到再次 `playing` 的区间，相互重叠只计一次，包含不足 100 毫秒的区间和明确停供。每场先求两段之和，表中时长各自取中位数。总等待不能用表中两列的中位数直接相加，也不能从这项指标反推扬声器有声时间。完整时长和排除短等待的统计见上表。[六场一组的逐条计算](../output/continuity/evidence/startup-balance.json)

<a id="multiplex"></a>

### 为什么同房另一端和对照房也停了

36 组完整回放里，受扰端超出宽限规定的额外暂停共 2 次，同房端和另一房间也各暂停 2 次。这六个播放器都在[同一场控制故障](../output/continuity/candidate-cancel-1/control.json)。第 46.257–76.419 秒，服务器观察到 HTTP/2 连接的接收窗口降至零，持续约 30.162 秒。第 56.5 秒各端开始报告读取超时，第 61.5 秒宽限用尽，第 76.5 秒房间确认恢复。两个受扰端暂停约 15.03 秒。这段早于末尾明确注入的 6.5 秒失联。没有共享播放写入，所有对照仍可能被同一连接的阻塞波及。

为分开观察音频下载和控制请求，保留同一浏览器里的八个元素，再运行两组各三轮。两组都只干扰房间消息，一组用原音质策略，一组只改成标准音质，保留每组中优化开关的差别。附加组将脚本目标时长从 181 秒缩到 100 秒，控制注入顺序不变。观察窗口从开播指令到长断连之前。下列暂停按原生事件计数，排除后续断连与显式暂停。与上方的 36 组分开。零窗口的最长持续时间按约 250 毫秒采样估算。

| 条件和回执 | 观察区间 ms | 无损解析请求数 | 最长零窗口 ms | 受扰 / 同伴 / 另一房暂停次数 |
| --- | --- | --- | --- | --- |
| [完整回放 · 1](../output/continuity/candidate-cancel-1/control.json) | 172385 | 7 | 30162 | 2 / 2 / 2 |
| [完整回放 · 2](../output/continuity/candidate-cancel-2/control.json) | 172307 | 7 | 0 | 0 / 0 / 0 |
| [完整回放 · 3](../output/continuity/candidate-cancel-3/control.json) | 172357 | 7 | 8277 | 0 / 0 / 0 |
| [追加原策略 · 1](../output/continuity/priority19/congestion-auto/1.json) | 91406 | 7 | 0 | 0 / 0 / 0 |
| [追加原策略 · 2](../output/continuity/priority19/congestion-auto/2.json) | 91432 | 7 | 0 | 0 / 0 / 0 |
| [追加原策略 · 3](../output/continuity/priority19/congestion-auto/3.json) | 91440 | 7 | 0 | 0 / 0 / 0 |
| [追加标准 · 1](../output/continuity/priority19/congestion-standard/1.json) | 91433 | 0 | 0 | 0 / 0 / 0 |
| [追加标准 · 2](../output/continuity/priority19/congestion-standard/2.json) | 91419 | 0 | 0 | 0 / 0 / 0 |
| [追加标准 · 3](../output/continuity/priority19/congestion-standard/3.json) | 91445 | 0 | 0 | 0 / 0 / 0 |

两套追加试验各三轮，长断连前均未出现额外暂停。原配置也没有再次触发，无法认定手动选标准音质能消除这一问题。单一连接和多路媒体都在本机，服务器的连接窗口为零时，无法区分全部未读数据属于哪个播放器。没有证据将所有掉线归到某个音质或某个请求。保持原有权限超时，未把额外等待写成持续有声。参见[原始事件摘录](../output/continuity/evidence/multiplex.json)。

### 回放输入与可比性

每一版用相同的媒体、脚本、开关和时序。最初的版本依次运行，最新一版在三套不同的本地进程轮换次序并行执行，每套单独启动浏览器与临时服务。本机负载、连接窗口、缓存和采样时机均有差别。这些数据用于定位故障，不能当作线上性能排名。

[`02febab` 末尾日志](../output/continuity/priority19/matrix.log)与[`8860519` 末尾日志](../output/continuity/priority19/matrix-hb.log)分别记录两段回放完成及随后对磁盘文件的检查。启动两次回放后，独立工作树仍在开发。两次旧任务结尾比对当前目录时检测到文件已经变化，外层命令返回非零。每轮实际从各自的 Git 快照提供网页。[逐文件核验](../output/continuity/priority19/all-snapshots.json)使用[同一校验脚本](../output/continuity/priority19/all-snapshots.py)重新核对了三版各 104 份受控网页文件和各自的 11、11、12 项输入。故障回放是否完成另以两段脚本的退出码、媒体记录和双端校验判定。最新一版[全部 12 项输入](../output/continuity/priority19/cancel-post.log)在结束后均未改变。

<a id="seek-delivery"></a>

## 拖到尚未缓冲的位置

[实测脚本](../scripts/verify-late-seek.mjs)用两个真实页面在 250 或 2,560 毫秒后提供目标字节，在迷你与沉浸控制键上分别测试等待、暂停、跟回。常规无探针组用低采样率音频。单列「相同音频」的无探针组使用与带探针组完全相同的 44.1 kHz WAV、定位点与限速。带探针组改用 44.1 kHz 分段 WAV，旧段 220 Hz，新位置为 440 Hz，34 秒后 660 Hz。输出在分析器之后静音。常规组与带探针组的媒体和采样条件不同，不能把差别全归给测量器。

「继续推进」按恢复后的媒体时钟和状态计。严格通过还要求没有落后两秒仍推进的读数，带探针时另查音量、波形和同伴。时钟与信号用时均从放行或手动跟回起算。信号列为首次目标频段，落后 / 有声是采样点数。每行单列，不合并重复场次。[原始输入校验和逐场失败](../output/continuity/evidence/seek-delivery.json)

| 应用与引擎 | 探针 | 严格通过 | 继续推进 | 时钟 ms | 信号 ms | 落后 / 有声 | 回执 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 8860519 · chromium | 关 | 27/27 | 27/27 | 42–324 | — | 0 / — | [1](../output/continuity/priority19/normal-seek-cr/chromium/checks.json)、[2](../output/continuity/priority19/seek-rounds-chromium-0/chromium/checks.json) |
| 8860519 · chromium | 开 | 27/27 | 27/27 | 18–149 | 7–149 | 0 / 0 | [1](../output/continuity/priority19/browsers/late-chromium/chromium/checks.json)、[2](../output/continuity/priority19/seek-rounds-chromium-1/chromium/checks.json) |
| 8860519 · webkit | 关 | 27/27 | 27/27 | 142–271 | — | 0 / — | [1](../output/continuity/priority19/normal-seek/webkit/checks.json)、[2](../output/continuity/priority19/seek-rounds-webkit-0/webkit/checks.json) |
| 8860519 · webkit | 开 | 13/27 | 27/27 | 49–223 | 1745–2611 | 176 / 0 | [1](../output/continuity/priority19/browsers/late-webkit/webkit/checks.json)、[2](../output/continuity/priority19/seek-rounds-webkit-1/webkit/checks.json) |
| 8860519 补查 · webkit | 开 | 3/6 | 6/6 | 64–116 | 1751–2304 | 16 / 0 | [1](../output/continuity/priority19/extra-seek/webkit/checks.json) |
| 74b85f6 短等待 · webkit | 开 | 0/2 | 2/2 | 60–73 | 626–1549 | 0 / 0 | [1](../output/continuity/priority19/base-seek/webkit/checks.json) |
| 1eb7273 · chromium | 关 | 27/27 | 27/27 | 38–201 | — | 0 / — | [1](../output/continuity/priority19/new-seek-chromium-0/chromium/checks.json)、[2](../output/continuity/priority19/recheck-chromium-normal/chromium/checks.json) |
| 1eb7273 · chromium | 开 | 27/27 | 27/27 | 13–104 | 7–99 | 0 / 0 | [1](../output/continuity/priority19/new-seek-chromium-1/chromium/checks.json)、[2](../output/continuity/priority19/recheck-chromium-measured/chromium/checks.json) |
| 1eb7273 · webkit | 关 | 27/27 | 27/27 | 162–288 | — | 0 / — | [1](../output/continuity/priority19/new-seek-webkit-0/webkit/checks.json)、[2](../output/continuity/priority19/recheck-webkit-normal/webkit/checks.json) |
| 1eb7273 · webkit | 开 | 15/27 | 27/27 | 55–233 | 1740–2391 | 143 / 0 | [1](../output/continuity/priority19/new-seek-webkit-1/webkit/checks.json)、[2](../output/continuity/priority19/recheck-webkit-measured/webkit/checks.json) |
| 74b85f6 相同音频 · webkit | 关 | 0/27 | 15/27 | 87–354 | — | 186 / — | [1](../output/continuity/priority19/seek-44-base/webkit/checks.json) |
| 1eb7273 相同音频 · webkit | 关 | 22/27 | 27/27 | 65–348 | — | 38 / — | [1](../output/continuity/priority19/recheck-webkit-noMeter/webkit/checks.json) |

**WebKit 仍有未过项。** `8860519` 接入探针的 27 场中，11 场出现 176 个落后但推进的时钟点。它们都显示加载中、音量为零，分析器未测到有效输出。另有 3 场短等待未过。2 场在要求至少 80 个 660 Hz 有效样本时只取得 65 个，末尾 25 个均已到达正确频段。2 场在 250 毫秒等待中，同伴有声比例低于 90%，其中 1 场和前者重叠。保留原判，没有删除这些空档或延长判定时间。

起点的两次短等待复查，重新供数后仍测到 88 个旧段读数。`8860519` 的 27 场在放行后读到 220 Hz 的次数为 0，长等待测到过时 440 Hz 的场次为 0。额外 6 场 WebKit 定向复验严格通过 3 场。时间推进和耳机中有声仍须分别验证。早期对照、失败与保护窗口详见[信号对照](../output/continuity/evidence/seek-sound.html)。

### 最新网页的对照

`1eb7273` 常规 WebKit 严格通过 27/27。在相同的 44.1 kHz 数据、32 秒定位点和等待时间下，再[只撤掉音频分析器](../output/continuity/priority19/late-seek-44.patch)复验，保留原本的时钟和控制要求。WebKit 通过 22/27，最终 27/27 恢复。5 场未过都在等待约 2.56 秒后自动接续，合计 38 个进度落后两秒以上却向前移动的采样点。这五场在等待中都没有声称正在播放，最终进度差的绝对值为 3–91 毫秒。撤掉分析器后仍能观察到这种现象。这里无法测量落后期间的输出。

起点 `74b85f6` 用同一 44.1 kHz 文件、同一台机器和相同步骤，在没有分析器的情况下完成 27 场，严格通过 0/27，时钟恢复 15/27。等待期间声称在播的样本从 737 个变为 0 个。其中 12 场在等候时点暂停。起点发出了 12 次全房暂停，对方 12 次都被停下。本轮 12 次都只暂停本机，没有全房暂停写入，对方 12 次都保持播放。详见表中原始记录的 `checks`、`writes` 与 `traces`。每次重新取样，不能逐帧配对。

`1eb7273` WebKit 接入分析器后严格通过 15/27，时钟恢复 27/27。首次目标频段出现于放行或主动跟回后 1740–2391 毫秒。共 9 场出现落后的时钟点，合计 143 点。其中加载期间静音的点数 143，分析器同时读到有效音量的点数 0。未达到 660 Hz 样本量要求的有 3 场，同伴有声比例不达标的有 1 场，部分场次可能重叠。放行后仍测到先前 220 Hz 的样本数为 0，长等待后仍有 440 Hz 的场次为 0。

<a id="long"></a>

## 正常网络连续收听的实际范围

**按 12 月 19 日的优先级已暂停长听。** `8860519` 和 `1eb7273` 只做短场和故障回放。以下记录对应此前的应用版本。三端共用同一时段，不能把三端时间相加。每组含一个独听账号，以及同一房间的一位房主和一名听众，每首 220 秒。格式后的「测」表示另接 Web Audio 采样，输出静音。顺序均为房主、听众、独听。「经」为经典，「玻」为液态玻璃。中停是曲中暂停，最长间隔按相邻采样时间扣除前曲剩余和新曲已播时间来估算，进度差读原始回执的整数毫秒。

| 版本与原始记录 | 浏览器与格式 | 主题 | 实测秒数 | 每端自然切歌 | 中停合计 | 最长估算间隔 ms | 同房 P95 ms | 原判 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| [74b85f6 · 1](../output/continuity/base/endurance/report.json) | Chromium WAV | 经玻玻 | 3660.22 | 16 | 0 | 1034 | 4 | 通过 |
| [abfc0e1 · 2](../output/continuity/whole/endurance/report.json) | Chromium WAV | 经玻玻 | 3660.15 | 16 | 0 | 1020 | 0 | 通过 |
| [abfc0e1 · 3](../output/continuity/whole-webkit/endurance/report.json) | WebKit WAV | 经玻玻 | 3660.06 | 16 | 0 | 1696 | 171 | 通过 |
| [abfc0e1 · 4](../output/continuity/whole-invert/endurance/report.json) | Chromium MP3 | 玻经经 | 3660.16 | 16 | 0 | 1000 | 23 | 通过 |
| [abfc0e1 · 5](../output/continuity/whole-aac/endurance/report.json) | 混合 AAC | 玻经经 | 3660.24 | 16 | 0 | 1149 | 256 | 通过 |
| [abfc0e1 · 6](../output/continuity/meter-wav/endurance/report.json) | 混合 WAV · 测 | 经玻玻 | 3660.29 | 16 | 0 | 3356 | 413 | 未过 |
| [abfc0e1 · 7](../output/continuity/meter-mp3/endurance/report.json) | 混合 MP3 · 测 | 玻经经 | 3660.38 | 16 | 0 | 1296 | 421 | 通过 |
| [abfc0e1 · 8](../output/continuity/meter-aac/endurance/report.json) | WebKit AAC · 测 | 经玻玻 | 3660.18 | 16 | 0 | 1106 | 26 | 通过 |
| [fe63e46 · 9](../output/continuity/whole-tail/endurance/report.json) | Chromium WAV | 经玻玻 | 3660.28 | 16 | 0 | 971 | 21 | 通过 |
| [fe63e46 · 10](../output/continuity/whole-tail-webkit/endurance/report.json) | WebKit WAV | 经玻玻 | 3660.23 | 16 | 0 | 1526 | 86 | 通过 |
| [fe63e46 · 11](../output/continuity/whole-tail-invert/endurance/report.json) | Chromium MP3 | 玻经经 | 3660.20 | 16 | 0 | 1008 | 0 | 通过 |
| [fe63e46 · 12](../output/continuity/meter-tail-wav/endurance/report.json) | 混合 WAV · 测 | 经玻玻 | 3660.08 | 16 | 0 | 1593 | 417 | 通过 |

- 起点的常规长听也通过了。改进依据主要来自下面可重复的故障。`abfc0e1` 的 4 组无探针长听通过，另 3 组带探针的 2 组通过。独听第 8 首切至第 9 首按 `ended` 至 `playing` 事件计算实际等待 3,353 毫秒，采样估算为 3,356 毫秒。原场缺少结束请求的响应，保留未过。`fe63e46` 4 组完成，同一独听切换的事件间隔为 793 毫秒，采样估算为 794 毫秒。[按原始记录复核的汇总](../output/continuity/evidence/long-delivery.json)
- 报表里 0 毫秒涉及取整。[高精度复算](../output/continuity/evidence/precise-clock.json)中 `abfc0e1` 首两组共 15,968 个同曲样本，P95 分别为 0.16 和 170.65 毫秒。不能据此认定设备完全同步。
- 12 月 19 日 23:27 [停止的三组](../output/continuity/pause-dec19/paused.txt)只列最后一次落盘时长。[whole-tail-aac · 227.15 秒](../output/continuity/whole-tail-aac/endurance/progress.json)，[meter-tail-mp3 · 225.15 秒](../output/continuity/meter-tail-mp3/endurance/progress.json)，[meter-tail-aac · 226.16 秒](../output/continuity/meter-tail-aac/endurance/progress.json)，各端各过一首，均不计入完整验收。另见[Android 熄屏结果](tongpin-continuity-android.zh-CN.md#android-solo-gap)。

<a id="tail"></a>

## 独听曲尾要等数秒

在一场 61 分钟独听中，第八首的 `ended` 与第九首的 `playing` 之间有 3,353 毫秒。原场缺少完整的服务端回包，不能把回放中的根因强行归给当次停顿。复现时发现，当实际解码位置比服务端快一点，播放器已经不再校正微小偏差，服务端仍按较慢的时钟拒绝结束。

`06f8533`、`7f5e9de`、`fe63e46` 让服务端在独听结束时按截止时刻再次核对，最多覆盖播放器不会再定位的 550 毫秒。等待放在释放写入权限之后。重新核对当前曲、设备和播放版本，保留原有共听、主动暂停、跳歌、队末和历史记录规则。超出允许范围仍会拒绝。

- [交互对照](../output/continuity/evidence/solo-tail.html)中，同条件的 69 对样本从 3,034–3,882 毫秒改为 228–1,302 毫秒，中位数从 3,354 到 898 毫秒。覆盖更宽条件时，旧版严格通过 31/104，新版 101/104，三场失败保留在[完整原记录索引](../output/continuity/evidence/solo-tail.json)。此处版本为 `abfc0e1` 与 `fe63e46`。
- 在 `fe63e46` 再跑[时长取整](../output/continuity/duration-tail/status) 12/12 和[最近播放与曲尾](../output/continuity/history-list/tail/status) 18/18。[独听权限、结束、接管与历史](../tests/playback-spaces.test.js)单独复核。共听则查看[另一端仍有曲尾时](../output/continuity/evidence/room-tail.html)和[双人解码信号](../output/continuity/evidence/peer-signal.html)。

## 前期故障的复现入口

以下记录保留每一轮的实际代码和判定。重放用的合成音频、浏览器探针和模拟器均有局限。先查阅对应的场景和失败，再判断与当次掉线是否一致。

| 现象 | 分辨方法 |
| --- | --- |
| 启动时一直显示连接中 | [启动脚本或样式缺失](../output/continuity/evidence/entry-recovery.html)时先检查恢复入口能否点击，再看房间事件流。 |
| 媒体时间在跳动，片段不再正常推进 | [媒体时钟与自动定位](../output/continuity/evidence/clock-stall.html)区分自然推进和反复定位。 |
| 拖动时先读到旧片段 | [定位和缓冲顺序](../output/continuity/evidence/range-recovery.html)核对目标范围和输出频段。 |
| 一人断线另一人也停 | [两端断连](../output/continuity/evidence/paired-disconnect.html)与[系统暂停时间线](../output/continuity/evidence/system-timeline.json)区分共享控制、设备命令与同一连接受阻。 |
| 缓冲宽限耗尽后点击暂停 | [主动操作和晚到定位](../output/continuity/evidence/grace-seek.html)单独验证停留与跟回。历史样本中仍有额外定位和重载。 |
| 换机后卡在上一首结尾 | [重播接管](tongpin-continuity-acceptance.zh-CN.md#transfer-review)对照接管成功与媒体真正推进的时间。 |

下列旧版章节为了定位历史问题保留当时的限制与失败。最新网页的弱网和接续数据以上文 `1eb7273` 为准。

### 并发与最后一次操作的早期复现

用两个独立浏览器上下文、真实请求和本地音频。以下列通过次数。起点首次还未加入成功切音质这一项，所以这一项为两轮。服务重启计时从重新监听到两端都恢复，再留 350 毫秒观测，含这一等待。

| 插入故障或操作 | 检验点 | 起点 | 候选 | 候选观测耗时 |
|---|---|---|---|---|
| 甲断网、乙切歌，甲先取新快照，最后放回旧响应 | 甲只跟随最新曲目和版本，旧回包无效 | 0 / 3 | 3 / 3 | 56 / 93 / 50 |
| 同时投下一首 | 双方只前进一首，待播一致 | 3 / 3 | 3 / 3 | — |
| 切音质遇 503 | 保留已缓冲旧音源，不先停再重试 | 0 / 3 | 3 / 3 | — |
| 可用的新音质就绪 | 在同曲位置切换，旧源退出 | 2 / 2 | 3 / 3 | — |
| 本机音源失败时系统暂停 | 只停本机，不发全房暂停 | 0 / 3 | 3 / 3 | — |
| 服务停约 1.25 秒再开 | 两端重连，曲目、版本和队列不变，不暂停 | 3 / 3 | 3 / 3 | 1107 / 2307 / 1631 |
| 服务停约 7.1 秒再开 | 允许超宽限本机暂停，恢复原房间、版本与队列 | 3 / 3 | 3 / 3 | 1481 / 1235 / 1725 |
| 下一首第一次预载失败 | 当前缓冲仍能播，结束后再切歌 | 3 / 3 | 3 / 3 | — |

起点切网遇到旧请求悬挂时的首次对齐耗时为 3602 / 3606 / 3666。恢复时只替换过期的只读请求，不重复发送写操作。

[起点 1](../output/continuity/base/races.json) · [起点 2](../output/continuity/base/races-2.json) · [起点 3](../output/continuity/base/races-3.json) · [候选 1](../output/continuity/review/races-1.json) · [候选 2](../output/continuity/review/races-2.json) · [候选 3](../output/continuity/review/races-3.json) · [复验脚本](../scripts/verify-playback-races.mjs)

| 主动操作 | 候选通过次数 |
|---|---|
| 离线时独听按暂停 | 3 / 3 |
| 断开时房间按暂停 | 3 / 3 |
| 离线时系统暂停 | 3 / 3 |
| 断开时睡眠定时到点 | 3 / 3 |
| 失败后用系统媒体键暂停 | 3 / 3 |
| 重试中暂停 | 3 / 3 |
| 重试中离房 | 3 / 3 |
| 重试中切歌 | 3 / 3 |
| 重试中仅暂停本机 | 3 / 3 |
| 断开时另一端切歌再回来 | 3 / 3 |
| 另一台设备接管 | 3 / 3 |

[候选 1](../output/continuity/review/intent-1.json) · [候选 2](../output/continuity/review/intent-2.json) · [候选 3](../output/continuity/review/intent-3.json) · [用户意图脚本](../scripts/verify-playback-intent.mjs)


最新应用又分别执行了[Chromium](../output/continuity/priority19/browsers-cancel/chromium-races.json)和[WebKit](../output/continuity/priority19/browsers-cancel/webkit-races.json)各八项。两端将旧读取延迟到乙切歌后的场景均通过。

<a id="clock-stall"></a>
## 历史附录 · 进度间歇往前跳，音乐还在播吗？

[双端时间线](../output/continuity/evidence/clock-stall.html) · [原始文件索引和散列](../output/continuity/evidence/clock-stall.json) · [可复跑的浏览器脚本](../scripts/verify-buffered-clock.mjs) · [自动回归](../tests/client-audio.test.js)

### 睡眠唤醒期间的四场失败

[前一版的 201 项结果](../output/continuity/history-3182ef5/evidence/release-player.json)里有 187 场严格通过。耗尽缓冲的组别严格通过 34/48，45/48 在恢复后测到目标频段。其余 153 场全部通过。以下四场同属 Chromium 的一批 12 场。机器在这段时间出现过睡眠和唤醒。[系统记录](../output/continuity/wake-study/power.txt)只保留时间和类型。无法断言四次异常同源，也不能据此认定用户设备曾发生同样的情况。

- [21:25:41.774 · 1-classic-hung](../output/continuity/history-3182ef5/release-playback/buffer-0-chromium/1-classic-hung.json)　房主 23.039 秒内只读到 8 个媒体位置，最长采样间隔仅 45 毫秒。定位之间时钟不动，整段音频分析读数也不变，没有触发停滞恢复。中间一次主动定位来自测试脚本。
- [21:25:06.201 · 1-classic-open](../output/continuity/history-3182ef5/release-playback/buffer-0-chromium/1-classic-open.json)　房主在 21:25:17.614 收到系统媒体暂停命令。两端最后都已暂停。系统记录随后出现睡眠和唤醒，不能确认是谁触发暂停。应用不会为了让测试通过而改写主动暂停。
- [21:26:12.895 · 1-glass-open](../output/continuity/history-3182ef5/release-playback/buffer-0-chromium/1-glass-open.json)　两端采样都中断超过 8 秒。听众在脚本准备断开控制连接前就已超时。没有进行后面的恢复动作，这一场记为失败。
- [21:26:32.448 · 2-glass-hung](../output/continuity/history-3182ef5/release-playback/buffer-0-chromium/2-glass-hung.json)　听众在断连前已经定位过两次。恢复后测到了正确的目标频段，但总定位次数超过一次，没有满足全部条件。

同样的 Chromium、双人隔离房间及解码音频。让听众用完缓冲，房主把进度拖到第 35 秒，再恢复控制连接。按原脚本保持已准备好和仍在等待旧请求这两种次序。各批单列，重新通过不抵消上面的失败。

| 运行批次 | 严格通过 | 恢复后读到 660 Hz | 最慢确认目标音（毫秒） | 失败记录 |
| --- | --- | --- | --- | --- |
| 3182ef5 首次 | 8/12 | 9/12 | 2116 | [1-classic-hung](../output/continuity/history-3182ef5/release-playback/buffer-0-chromium/1-classic-hung.json)、[1-classic-open](../output/continuity/history-3182ef5/release-playback/buffer-0-chromium/1-classic-open.json)、[1-glass-open](../output/continuity/history-3182ef5/release-playback/buffer-0-chromium/1-glass-open.json)、[2-glass-hung](../output/continuity/history-3182ef5/release-playback/buffer-0-chromium/2-glass-hung.json) |
| 3182ef5 原样重测 | 12/12 | 12/12 | 681 | 无 |
| abfc0e1 复测 | 12/12 | 12/12 | 682 | 无 |

### 可以重复的错误

每秒采样一次，播放器要看到 5 秒没有推进，才触发本机恢复。若已有数据却不再解码，自动校时可能约每 4 秒定位一次。旧实现把每次定位都算成恢复，重新开始计时。即使媒体从不自行前进，也可能一直等不到报警。

修复后，只有同一首歌、同一次播放、同一输出上的自动校时会保留停滞计时。一次跳转之后，先等至少一个采样周期，看时钟能不能继续走。确认了自然进展才允许再次自动校时。主动拖动、切歌、暂停和更换设备仍按新意图处理。保持原有的本机重试上限。已有缓冲时不再把错误直接归因于网络。

- 单元测试复用同一份新测试文件，15 个子场景从 [6/15](../output/continuity/wake-study/old-unit.log) 到 [15/15](../output/continuity/wake-study/new-unit.log)。覆盖取整、延迟、拒绝定位、缺事件、计时抖动、恢复、主动操作、离线和换曲。这里不重复计外层测试。
- 第一个试验版保留了起算时间，但[一次定时回调](../output/continuity/wake-study/a-study-3.json)距首次采样只有 4,999 毫秒。下一次定位又把检查拖到第 8,741 毫秒。第二版仍有两次自动跳转。交付实现的 6 次独立计时试验均只跳了一次，5754–6817 毫秒识别。[原始文件索引和散列](../output/continuity/evidence/clock-stall.json)同时保留三轮试验。停滞计时测试直接对照 3182ef5 与 01fc37d，两个版本沿用同一份测试，后续改动在最后的整套自动测试中复跑。

### Chromium 与真实媒体元素

在隔离测试页暂停合成音的处理节点，页面、时钟采样和控制连接继续工作。只把媒体时间在两次定位之间确实停止的样本当作复现。两主题各 3 次。每场用 44.1 kHz WAV 和 392 Hz 测试音，统计新解码窗口及连续 5 次推进。共听时还要求同伴不暂停、不进定位、继续读到目标频段，受扰端不写入房间控制操作。

- 3.5 秒是短干扰，不应触发重试。8.5 秒时将本机音源请求延至处理节点恢复再放行。恢复中暂停组要先点“仅暂停本机”，确认放行后仍暂停，再主动跟回。
- 17.8 秒组提前放行重试请求，保留输出故障直到重试失败，核对错误和“重试播放”。恢复确认从放行时算。需要手动操作的两组从实际点击时算。表中“定位”计停滞检测前的自动跳转，每格是一场或一组的范围。末差为目标减实播。正数表示落后。

| 场景与版本 | 严格通过 | 定位次数 | 检测（毫秒） | 自动尝试合计 | 恢复确认（毫秒） | 末差（毫秒） |
| --- | --- | --- | --- | --- | --- | --- |
| 共听 · 3.5 秒 · 74b85f6 | 6/6 | 1 | — | 0 | 231–245 | 0 至 3 |
| 共听 · 8.5 秒 · 74b85f6 | 0/6 | 2 | — | 0 | 225–242 | -2 至 4 |
| 独听 · 8.5 秒 · 74b85f6 | 0/6 | 2 | — | 0 | 234–245 | -1 至 4 |
| 共听 · 17.8 秒 · 74b85f6 | 0/6 | 4–5 | — | 0 | 235–339 | 3 至 422 |
| 共听 · 3.5 秒 · 3182ef5 | 6/6 | 1 | — | 0 | 243–248 | 830 至 984 |
| 共听 · 8.5 秒 · 3182ef5 | 0/6 | 2 | — | 0 | 236–246 | 4 至 1980 |
| 独听 · 8.5 秒 · 3182ef5 | 0/6 | 2 | — | 0 | 239–245 | 1859 至 1939 |
| 共听 · 17.8 秒 · 3182ef5 | 0/6 | 4 | — | 0 | 238–244 | -1 至 5 |
| 共听 · 3.5 秒 · 01fc37d | 5/6 | 0–1 | — | 0 | 245–247 · 5/6 | 0 至 928 |
| 共听 · 8.5 秒 · 01fc37d | 5/6 | 0–1 | 4923–6724 | 5 | 344–394 · 5/6 | -2 至 4 |
| 独听 · 8.5 秒 · 01fc37d | 6/6 | 1 | 5133–6217 | 6 | 236–396 | -1 至 33 |
| 共听 · 17.8 秒 · 01fc37d | 5/6 | 1 | 4965–6009 | 6 | 387–838 · 5/6 | 0 至 458 |
| 恢复中点暂停 · 01fc37d | 5/6 | 1 | 4976–6004 | 5 | 388–393 · 5/6 | -2 至 3 |
| 共听 · 3.5 秒 · abfc0e1 | 6/6 | 1 | — | 0 | 239–247 | 812 至 975 |
| 共听 · 8.5 秒 · abfc0e1 | 6/6 | 1 | 4928–6773 | 6 | 384–395 | -1 至 4 |
| 独听 · 8.5 秒 · abfc0e1 | 6/6 | 1 | 5116–5176 | 6 | 234–435 | 7 至 17 |
| 共听 · 17.8 秒 · abfc0e1 | 6/6 | 1 | 4902–6879 | 6 | 373–484 | -13 至 16 |
| 恢复中点暂停 · abfc0e1 | 6/6 | 1 | 4916–4965 | 6 | 374–390 | -3 至 5 |

起点在处理恢复或主动重试后，225–339 毫秒测到连续推进，18/18 达到末段信号与进度要求。上版在处理恢复或主动重试后，236–246 毫秒测到连续推进，7/18 达到末段信号与进度要求。前期版本在处理恢复或主动重试后，234–484 毫秒测到连续推进，18/18 达到末段信号与进度要求。即使没有触发停滞恢复，旧版也可能在节点恢复后自行继续。**这项修改让应用能识别和处理长时间无进展。无法据此说所有中断都会更快恢复。** 持续不可用时，本次验证中有 6/6 需要主动点重试。代价是处理稍后自行恢复也可能需要这一步。

主动暂停 6/6 保持到点击跟回，短干扰共发出 0 次重试请求。在前期版本 Chromium 的上述测试中，受扰端向房间提交控制动作 0 次，共听同伴暂停诊断 0 次。[查看受扰端和同伴的时间线](../output/continuity/evidence/clock-stall.html)。前期版本 Chromium 全部通过。

### 对照 WebKit

在本机 WebKit 暂停处理节点时，已有声音的媒体元素仍能自行前进。这些场次只核对有没有误触发重试。表中“开始有效”要求暂停处理前最后一个窗口就含目标音。“继续推进”要求处理节点暂停时媒体时间前进超过 7 秒。“恢复达标”还要求末尾连续 8 个窗口都是正确频段、时钟差小于 1.4 秒。共听同伴进入定位也会记为严格未通过。

| 版本 | 开始有效 | 继续推进 | 自动尝试合计 | 恢复达标 | 共听同伴进定位 | 严格通过 |
| --- | --- | --- | --- | --- | --- | --- |
| `74b85f6` | 7/12 | 11/12 | 0 | 6/12 | 5/6 | 0/12 |
| `01fc37d` | 12/12 | 12/12 | 0 | 12/12 | 0/6 | 12/12 |
| `abfc0e1` | 12/12 | 12/12 | 0 | 12/12 | 0/6 | 12/12 |

测试最初读到播放后，还会等待 1.6 秒才开始测量。以下样本在干扰前已暂停，无法判断由谁触发，也不能当成处理暂停导致的错误，保留严格失败。[room-glass-1](../output/continuity/wake-study/base-wk/room-glass-1.json)。[原始文件索引和散列](../output/continuity/evidence/clock-stall.json)列有每场未达到的条件和原始记录。

### Android 16 模拟器

[同一页面操作](../output/continuity/android/clock-mobile.mjs)使用隔离调试包、WebView 133.0.6943.137 和 180 秒 MP3，按曲目核对 220 或 262 Hz。每组经典和玻璃各 3 场。熄屏组先退到主屏再熄屏，恢复音频节点后继续观察 4 秒，记录播放服务，再点亮屏幕。这里没有额外拦截重取音源的请求。确认时间从处理节点恢复到连续 3 次前进且有新的目标频段窗口，含持续故障组的手动操作。

| 场景与版本 | 暂停处理（毫秒） | 检测（毫秒） | 自动尝试合计 | 手动重试 | 恢复确认（毫秒） | 严格通过 |
| --- | --- | --- | --- | --- | --- | --- |
| 前台 · 3.5 秒 · 3182ef5 | 3518–3649 | — | 0 | 0 | 205–379 | 6/6 |
| 前台 · 8.5 秒 · 3182ef5 | 8573–8633 | — | 0 | 0 | 206–229 | 0/6 |
| 熄屏 · 8.5 秒 · 3182ef5 | 8518–8616 | 4912–6500 | 6 | 0 | 207–293 · 5/6 | 5/6 |
| 前台 · 17.8 秒 · 3182ef5 | 17829–17920 | — | 0 | 0 | 208–215 | 0/6 |
| 前台 · 3.5 秒 · 01fc37d | 3513–3551 | — | 0 | 0 | 207–385 | 6/6 |
| 前台 · 8.5 秒 · 01fc37d | 8524–8640 | 4984–6802 | 6 | 0 | 206–390 | 6/6 |
| 熄屏 · 8.5 秒 · 01fc37d | 8515–8612 | 4942–6273 | 6 | 0 | 205–215 | 6/6 |
| 前台 · 17.8 秒 · 01fc37d | 17828–17922 | 5458–6656 | 6 | 6 | 1037–1440 | 6/6 |
| 前台 · 3.5 秒 · abfc0e1 | 3522–3574 | — | 0 | 0 | 211–387 | 6/6 |
| 前台 · 8.5 秒 · abfc0e1 | 8536–8633 | 5020–6140 | 6 | 0 | 207–226 | 6/6 |
| 熄屏 · 8.5 秒 · abfc0e1 | 8518–8640 | 5669–6262 | 6 | 0 | 208–226 | 6/6 |
| 前台 · 17.8 秒 · abfc0e1 | 17829–17884 | 4861–7415 | 6 | 6 | 1028–1324 | 6/6 |

`3182ef5` 在熄屏期间 5/6 达到恢复条件，亮屏后再次读到目标音的有 6/6。[14-hidden-classic](../output/continuity/wake-study/phone-prior/14-hidden-classic.json) 未满足完整要求。`01fc37d` 在熄屏期间 6/6 达到恢复条件，亮屏后再次读到目标音的有 6/6。无 失败。`abfc0e1` 在熄屏期间 6/6 达到恢复条件，亮屏后再次读到目标音的有 6/6。无 失败。

上版的[一次熄屏定位等待](../output/continuity/wake-study/phone-prior/14-hidden-classic.json)在干扰开始 5,336 毫秒后进入定位。已收到解析结果，缓冲读数约 169.5 秒，之后仍停在 10.502 秒，采样时播放服务始终在运行。放行后 4 秒未继续。12,843 毫秒页面恢复可见，12,909 毫秒才收到定位完成，12,928 毫秒收到播放事件。不能只看服务是否存在。

这是模拟器内特意暂停合成音处理的结果。普通听歌没有这个测量节点。前两次试接入用来排除测试脚本作用域冲突并核对动作，未计入正式两组。原始试跑和正式测试分开保存。

<a id="pause-scope"></a>
### 本机时钟停住后，谁会收到暂停？

系统暂停有时会比停滞检测更早到。`01fc37d` 有 26/30 场符合 Chromium 的所有条件。[双端回放](../output/continuity/evidence/clock-stall.html)保留了其余四场。

- [brief-glass-3](../output/continuity/wake-study/candidate/brief-glass-3.json)　正式测量前已经暂停，未捕获触发动作。
- [pause-classic-3](../output/continuity/wake-study/candidate/pause-classic-3.json)　22:33:32.284，干扰后第 4853 毫秒，时钟已停的听众收到浏览器系统暂停。目标位置 6658 毫秒，本机位置 4388 毫秒。仍按正在播放提交了共享暂停。
- [persistent-glass-3](../output/continuity/wake-study/candidate/persistent-glass-3.json)　22:34:32.423，干扰后第 5221 毫秒，同伴收到浏览器系统暂停。目标位置 6969 毫秒，本机位置 6473 毫秒。受扰端没写房间。同伴提交的暂停得到了执行。
- [room-glass-3](../output/continuity/wake-study/candidate/room-glass-3.json)　22:34:00.105，干扰后第 1515 毫秒，时钟已停的听众收到浏览器系统暂停。目标位置 3323 毫秒，本机位置 1715 毫秒。仍按正在播放提交了共享暂停。

这四场没有安排系统按键，触发方仍未知。为验证同频能控制的部分，[在隔离页面重放同一回调](../scripts/verify-stalled-pause.mjs)。不发送电脑全局媒体键。另测停止键、迷你播放器、沉浸播放器、按下后时钟恢复再松手。每场两名听众，暂停后恢复测试节点，等本机操作落实，最后用播放键继续。保持正常播放或操作前已经恢复时，暂停应当共享，只提交一次。其余受扰组要求只有本机暂停、同伴持续播放，手动跟回后两边读取正确频段。

同一首、同一播放版本和同一解码器的输出位置持续一个采样周期没有变化，按钮和系统媒体命令就改为只暂停本机。自动校时的跳转不会解除这种保护。暂停后由用户决定何时跟回。操作时若尚未观察到足够长的停顿，仍按当前播放状态处理。这个观察窗口是 1 秒，实际更新还取决于浏览器调度。

| 操作 | 01fc37d 提交共享暂停 / 严格通过 | abfc0e1 提交共享暂停 / 严格通过 | 前期版本未通过记录 |
| --- | --- | --- | --- |
| 系统暂停 · 1.515 秒 | 6/6 / 0/6 | 0/6 / 6/6 | 无 |
| 系统暂停 · 4.853 秒 | 6/6 / 0/6 | 0/6 / 6/6 | 无 |
| 系统停止 | 6/6 / 0/6 | 0/6 / 6/6 | 无 |
| 点迷你播放器 | 6/6 / 0/6 | 0/6 / 6/6 | 无 |
| 点沉浸播放器 | 6/6 / 0/6 | 0/6 / 6/6 | 无 |
| 按下后恢复再松手 | 6/6 / 0/6 | 0/6 / 6/6 | 无 |
| 正常播放时暂停 | 6/6 / 6/6 | 6/6 / 6/6 | 无 |
| 恢复后再暂停 | 6/6 / 6/6 | 6/6 / 6/6 | 无 |

在 36 场本机暂停测试中，前期版本 36/36 在输出恢复后仍保持本机暂停，36/36 在主动跟回后重新达到目标音与进度要求。正常或已恢复的 12 场另计。[完整操作与写入](../output/continuity/evidence/clock-stall.json)按 `pauseScope` 分组。

### 操作时看见的界面

[前后画面与各组截图](../output/continuity/evidence/clock-stall.html#clock-controls)包含 320 × 568、390 × 844、760 × 500、761 × 500、844 × 320、1280 × 640。经典、玻璃对照。小屏另测独听。测量标签是否被裁切、暂停控件中心点是否命中、按钮说明与动作是否一致、本机暂停与手动继续是否正确。严格通过 0/16 → 16/16。修改前有些按钮实际可点，但仍显示共享暂停。前期版本未通过的画面为 无。

<a id="hidden-ready"></a>
### 熄屏时有缓冲，为什么还卡住

延长熄屏观察，暴露了上面 4 秒短测可能漏掉的错误。干扰时长仍为 8.5 秒，放行后至少 12 秒保持熄屏。两版使用相同配置的隔离服务与测试音频，轮换安装。服务端的差异是 8c0d61e 加入了独听自然结束后的明确重播请求和相应提示。本组未请求换机重播。自然通知组只观察实际的解码和页面事件，未改变顺序。另做同序回放。如果元数据来得早，只在测试页把这次通知延迟到首次可播。仍由 WebView 读取本机字节，进行实际定位和播放，没有改写媒体就绪状态、缓冲、位置或房间版本。[按时间回看](../output/continuity/evidence/clock-stall.html#hidden-ready) · [自然事件](../output/continuity/android/hidden-extended.mjs) · [通知顺序对照](../output/continuity/android/hidden-cached.mjs)

- [1-hidden-classic](../output/continuity/wake-study/visibility/test-1-candidate/1-hidden-classic.json)　在 5761 毫秒收到元数据时，音频已经可播。5761 毫秒进入定位。一直未收到播放事件，14750 毫秒恢复超时，直到亮屏后 21214 毫秒才读到定位完成。
- [6-hidden-glass](../output/continuity/wake-study/visibility/test-4-candidate/6-hidden-glass.json)　在 6207 毫秒收到元数据时，音频已经可播。6208 毫秒进入定位。一直未收到播放事件，15173 毫秒恢复超时，直到亮屏后 21618 毫秒才读到定位完成。

在 `1b74696` 里，隐藏页面已经能播且仍需播放的完整音源，经过时长、当前音源、播放意图和连接状态检查后，直接走现有的可播流程。这样可以在定位导致媒体重新等待期间发起播放。保持超时与重试限制，暂停、离房等操作仍优先。模拟器先用隔离副本复验，播放器字节及其指纹已核对到该提交。前期版本随后用自己的安装包再次实测。11 个相同的代码级场景由 [7/11](../output/continuity/wake-study/visibility/before.log) 到 [11/11](../output/continuity/wake-study/visibility/cached.log)，包括不同音源、时长不符、数据尚未到达、主动暂停、断连与播放被拒。

| 事件顺序与版本 | 通知时已可播 | 定位等待超时 | 严格通过 | 恢复确认（毫秒） | 失败记录 |
| --- | --- | --- | --- | --- | --- |
| 自然通知 · `01fc37d` | 2/12 | 2 | 10/12 | 203–256 · 10/12 | [1-hidden-classic](../output/continuity/wake-study/visibility/test-1-candidate/1-hidden-classic.json)、[6-hidden-glass](../output/continuity/wake-study/visibility/test-4-candidate/6-hidden-glass.json) |
| 自然通知 · `1b74696` | 2/12 | 0 | 12/12 | 204–415 | 无 |
| 自然通知 · `abfc0e1` | 0/6 | 0 | 6/6 | 211–223 | 无 |
| 同序回放 · `01fc37d` | 8/8 | 8 | 0/8 | — | [1-hidden-classic](../output/continuity/wake-study/visibility/relay-1-candidate/1-hidden-classic.json)、[2-hidden-glass](../output/continuity/wake-study/visibility/relay-1-candidate/2-hidden-glass.json)、[3-hidden-glass](../output/continuity/wake-study/visibility/relay-1-candidate/3-hidden-glass.json)、[4-hidden-classic](../output/continuity/wake-study/visibility/relay-1-candidate/4-hidden-classic.json)、[1-hidden-classic](../output/continuity/wake-study/visibility/relay-4-candidate/1-hidden-classic.json)、[2-hidden-glass](../output/continuity/wake-study/visibility/relay-4-candidate/2-hidden-glass.json)、[3-hidden-glass](../output/continuity/wake-study/visibility/relay-4-candidate/3-hidden-glass.json)、[4-hidden-classic](../output/continuity/wake-study/visibility/relay-4-candidate/4-hidden-classic.json) |
| 同序回放 · `1b74696` | 8/8 | 0 | 8/8 | 210–300 | 无 |
| 同序回放 · `abfc0e1` | 6/6 | 0 | 6/6 | 205–222 | 无 |

恢复确认只统计放行后进入有效窗口的场次。横线表示整组未获确认。表中“通知时已可播”描述测试触发条件，和严格通过数分列。熄屏与亮屏以各轮的系统状态、页面可见性及服务采样为准，常驻调试连接可能改变系统调度。不能据此估计真机发生概率。

<a id="output-switch"></a>
### 23:43 的三端暂停

中间版 `f63791f` 在 12 月 14 日的 [第一轮 85 秒 AAC](../output/continuity/shared-tail/release-first/release-aac-85-0-glass/review.json) 没有按计划播到第四首。第一首已正常切换，第二首播到约 15 秒，两个共听页面和独听对照先后都发出了暂停请求。测试脚本没有安排暂停，三端之后都保持暂停，直到试验结束，至少持续 353 秒。此次严格失败。[查看三端时间线](../output/continuity/evidence/clock-stall.html#route-change)。

[本机系统记录](../output/continuity/shared-tail/output-switch.json)只保留时间和事件类别。23:43:09.769，有 WebKit 进程报告音频路由不可用。23:43:09.770，系统默认输出变化。23:43:09.782，系统音频服务记录切到内置输出。过了 94 毫秒，测试里的第一端记录到本机暂停。

| 播放端 | 本机暂停时刻 | 页面发出暂停 | 暂停前媒体位置（毫秒） | 至缓冲末端（毫秒） | 暂停前 350 Hz 采样数 |
| --- | --- | --- | --- | --- | --- |
| 房主 · Chromium | 23:43:09.878 | 23:43:09.881 | 15046 | 70009 | 14 |
| 听众 · WebKit | 23:43:09.876 | 23:43:09.880 | 14615 | 70440 | 13 |
| 独听 · WebKit | 23:43:10.038 | 23:43:10.039 | 15256 | 69799 | 14 |

暂停前取开始后 100.000–101.425 秒内送到页面的分析窗，41 个窗都命中第二首。每端的控制连接都在，没记录媒体错误、等待或事件流错误。三条请求从第一条到最后一条相差 159 毫秒，房间和独听各自只从版本 3 变成 4。原脚本记录了应用内暂停和发出的请求，没有直接记录媒体会话回调。系统日志没有页面标识，时间相近只能作为线索。不能断定由系统自动触发、是谁操作了设备，或据此解释用户此前的掉线。

[原脚本](../output/continuity/shared-tail/tagged.mjs)使用相同音频字节和应用版本重跑，[这次 85 秒一首的三次自然切歌](../output/continuity/history-f63791f/shared-tail/release/release-aac-85-0-glass/review.json)都完成了。三个 12 秒一首的场景在两轮都播到第四首。两轮合计完成 7/8 组。首轮失败单列保留，不把未做完的切歌算作通过。下文前期版本的曲尾复验独立计数。

#### 三个页面都收到暂停以后

另在隔离浏览器中重放媒体会话回调。沿用相同的 AAC、两种浏览器、两人共听和一个独听对照，等到第二首。先向共听听众和房主各发一次暂停，再向独听发一次。以听众为零点，房主和独听分别晚 2 和 162 毫秒。这里在页面内重放回调，未改变系统输出设备和全局媒体键，不代表能复现上面的硬件条件。

保持约两秒后，在共听听众的迷你播放器点一次播放。核对共听双方的状态和声音，确认独听仍暂停。再从独听迷你播放器点一次播放。另做只暂停独听和全程不操作的对照。每次都记录点击前后的版本、曲号、暂停状态、请求及音频处理节点的解码信号。恢复时间从开始点击算到连续至少 5 次媒体时钟前进且覆盖 4 个不同的目标音频窗。窗口约为 100 毫秒。无暂停的场景不计恢复时间。

| 试验 | 每首秒数 | 三端回调时间差 ms | 共享暂停请求 | 共享生效 / 返回 409 | 恢复确认 ms | 通过场数 | 逐次记录 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 三端暂停 | 85 | 162–163 | 6 | 3 / 3 | 486–972 | 3/3 | [1](../output/continuity/shared-tail/route-review/all-85-1.json) · [2](../output/continuity/shared-tail/route-review/all-85-2.json) · [3](../output/continuity/shared-tail/route-review/all-85-3.json) |
| 三端暂停 | 12 | 160–162 | 6 | 3 / 3 | 459–1011 | 3/3 | [1](../output/continuity/shared-tail/route-review/all-12-1.json) · [2](../output/continuity/shared-tail/route-review/all-12-2.json) · [3](../output/continuity/shared-tail/route-review/all-12-3.json) |
| 只暂停独听 | 12 | — | 0 | 0 / 0 | 933–1698 | 3/3 | [1](../output/continuity/shared-tail/route-review/alone-12-1.json) · [2](../output/continuity/shared-tail/route-review/alone-12-2.json) · [3](../output/continuity/shared-tail/route-review/alone-12-3.json) |
| 不发按键 | 12 | — | 0 | 0 / 0 | — | 3/3 | [1](../output/continuity/shared-tail/route-review/passive-12-1.json) · [2](../output/continuity/shared-tail/route-review/passive-12-2.json) · [3](../output/continuity/shared-tail/route-review/passive-12-3.json) |

实测 12/12 场符合条件。三端暂停的 6/6 场里，房间从版本 3 到 4 只变化一次，恢复后到 5。共听双方都发出同一版本的暂停时，其中一次成功，重复的请求返回 409。独听不受房间恢复影响。共 21 次独立输出达到上述推进和信号要求。未观察到自动反向播放。主动按键和系统通知可能进入同一回调，不能只凭时间接近就反向执行播放。

[回调重放脚本](../output/continuity/shared-tail/route-check.mjs) · [逐场统计口径](../output/continuity/shared-tail/route-scores.py) · [时间与版本索引](../output/continuity/evidence/route-actions.json)。另有[时序试跑](../output/continuity/shared-tail/route-trial/all-12-0.json)，不计入 12 场。

<a id="release-playback"></a>
## 历史附录 · `abfc0e1` 的桌面播放复验

输出修复版 `cec9123` 之后，补齐共听收尾、起播校时和独听开头保护，修正了迷你播放器的音质文字和可点范围，并防止重复自动定位掩盖本机停播。另修复了熄屏恢复期间的定位等待和停滞时的暂停范围。下表的断连组要求缓冲耗尽。若五秒宽限先到而缓冲还有余量，请查看[单列的失败和复验](#grace-seek)。下表单列 `abfc0e1` 上的重测。切歌时为已缓冲且能稳定推进的共听输出保留最多 500 毫秒的收尾时间，下一首的 750 毫秒准备时间保持不变。所有样本独立保留，不与前面批次的分母合并。[逐场索引及失败条件](../output/continuity/evidence/release-player.json) · [运行脚本](../output/continuity/final-player.sh) · [统计脚本](../output/continuity/release-player.py)

| 场景 | 严格通过 | 恢复检查 | 未过项目及次数 |
| --- | --- | --- | --- |
| 本机输出报错，独听或共听 | 24/24 | 允许重试的请求放行后，连续三个样本确认推进 100–739 毫秒 | 无 |
| 暂停、拒绝、连续两次输出失败、普通解码失败 | 48/48 | 全 72 场中，72 场到达故障注入。符合请求上限 72/72。没有额外写入或页面错误 72/72 | 无 |
| 进房后第一次读状态失败和手动再试 | 12/12 | Chromium 与 WebKit，自动与手动各 6 场 | 无 |
| 模拟不可见，期间阻塞、等待、拖动、暂停或投票 | 45/45 | Chromium 双端、WebKit 双端、两者混用。返回后确认最慢 850 毫秒 | 无 |
| 断连或本机暂停后跟回 | 12/12 | 放行到测到新段最慢 2909 毫秒。旧段样本 0 个 | 无 |
| 先断开控制，再消耗缓冲 | 22/24 | 符合目标音频检查 24/24，房主正常 24/24 | underrun 2、actions 1 |
| 先出现等待，再断开控制 | 24/24 | 符合目标音频检查 24/24，房主正常 24/24 | 无 |
| 诊断队列提前到期或主动发送 | 12/12 组 | 每组分别跑经典和玻璃，合计 24/24 场通过。仅 AAC | 无 |

48 场缓冲消耗中，48 场读到完整统计，缺少的按失败保留。可统计场次放行后媒体时间恢复确认最慢 6537 毫秒，连续 3 点命中 660 Hz 最慢 6581 毫秒。确认后又测到低于 500 Hz 的有效样本共 0 个，房主暂停 0 次，听众重载 1 次。`underrun` 要求媒体等待事件、剩余就绪等级、暂停和断网次序同时符合预设。未命中预设也计入严格失败，不能用恢复成功冲销。具体事件见逐场索引指向的原始记录。

上述输出故障由测试脚本向真实播放页注入，入口故障、媒体请求与事件流均在本机服务中制造。页面可见性为模拟。测量新旧音调的两项使用浏览器内部信号，其余按媒体事件、时钟、曲序和控制结果判断。没有验证真机外放。

<a id="drain-order"></a>
#### 先暂停还是先等到缓冲耗尽

控制断开后，旧音频请求可能仍在等数据。一次测量先把听众能读到的内容限制在前 12 秒，断网约 8.5 秒。期间房主跳到 35 秒。服务恢复时，所有新范围请求都可正常读取。旧连接按设定继续挂起或释放。媒体定位到达新位置不能证明已经输出目标音。这里从恢复供数起分别计到连续 3 次媒体推进、连续 3 次 660 Hz。单位为毫秒。

原条件 WebKit 先断控制再跑 12 场。另有 24 场把断开控制的触发位置从距边界 3.3 秒前移到 3.6 秒，观察尚余约 150 毫秒音频时，播放器是否在等待事件到来之前就已本机暂停。这样可以专门观察等待事件缺席的情况。严格条件原样保留，缺少等待同样算未通过。三组各有独立分母。[逐场统计](../output/continuity/evidence/drain-order.json) · [原条件](../scripts/verify-buffer-drain.mjs) · [提前断开](../output/continuity/gap-analysis/early.mjs)

| 条件 | 场 | 严格通过 | 先有等待事件¹ | 发生重载 | 多次定位 | 有旧段读数² | 新段符合 | 房主正常 | 确认推进最慢 | 确认新段最慢 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| chromium 原组，先断控制 | 12 | 12 | 12 | 0 | 0 | 0 | 12 | 12 | 682 | 682 |
| chromium 原组，先等再断 | 12 | 12 | 12 | 0 | 0 | 0 | 12 | 12 | 1552 | 1552 |
| webkit 原组，先断控制 | 12 | 10 | 10 | 1 | 1 | 0 | 12 | 12 | 6537 | 6581 |
| webkit 原组，先等再断 | 12 | 12 | 12 | 0 | 0 | 0 | 12 | 12 | 2198 | 3915 |
| WebKit 原条件再测 | 12 | 11 | 11 | 1 | 1 | 0 | 12 | 12 | 6680 | 6723 |
| 提前断开，旧流立即放行 | 6 | 5 | 5 | 0 | 0 | 0 | 6 | 6 | 2074 | 3852 |
| 提前断开，旧流2.8 秒后放行 | 6 | 4 | 4 | 0 | 2 | 0 | 6 | 6 | 2976 | 4694 |
| 提前断开，旧流4.6 秒后放行 | 6 | 3 | 3 | 0 | 2 | 0 | 6 | 6 | 4842 | 6666 |
| 提前断开，旧流保持挂起 | 6 | 4 | 4 | 2 | 2 | 0 | 6 | 6 | 7020 | 7064 |

¹ 统计服务恢复之前有等待事件的场次。断开控制时，[播放器](../public/audio-player.js)继续解码需要在五秒宽限内，并有超过 150 毫秒可用缓冲。两条件任一失效都可以先在本机暂停。严格条件还检查它与断开控制的先后、暂停和准备状态。² 服务恢复后扩大观察到首个目标音之前，统计至少读到一次 220 Hz 附近信号的场次。读数采用 1024 点频谱，峰值与 220 Hz 相差小于 55 Hz，均方根超过 0.0001。浏览器内的读数不能证明扬声器发出的声音。

下列各场有重载、检测到进度停滞、未能确认或确认超过 5 秒。时间相对服务恢复，负数表示更早。第一次读取指服务器收到这个媒体流的新请求。若旧连接继续给数据，不一定需要另发请求。

| 场次 | 暂停 | 离线末缓冲余量 | 房间恢复 | 定位 | 首个读取 | 检测停滞 | 重载 | 定位完成 | 确认推进 | 确认新段 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| first [2-glass-hung](../output/continuity/release-playback/buffer-0-webkit/2-glass-hung.json) | -5343 | 128 | 1273 | 1273 | 6352 | 6326 | 6346 | 6394 | 6537 | 6581 |
| repeat [2-glass-hung](../output/continuity/gap-analysis/plain/2-glass-hung.json) | -5293 | 134 | 1429 | 1429 | 6503 | 6479 | 6499 | 6538 | 6680 | 6723 |
| early [1-glass-hung](../output/continuity/gap-analysis/early/1-glass-hung.json) | -5039 | 146 | 1668 | 1668 | 6738 | 6719 | 6735 | 6772 | 6948 | 6993 |
| early [2-glass-hung](../output/continuity/gap-analysis/early/2-glass-hung.json) | -4998 | 129 | 1744 | 1744 | 6817 | 6799 | 6814 | 6834 | 7020 | 7064 |

其中 4 场发出定位后，在播放器判定停滞前没有观察到新请求。保留单次限量重取音源，继续检查旧连接延迟返回时是否会被提前中止。严格统计包含所有未通过的场次。

<a id="edge-audio"></a>
### 在新位置短暂听到旧段的风险

[逐格比较 20 毫秒的声音与进度](../output/continuity/evidence/edge-audio.html) · [84 场和原始文件指纹](../output/continuity/evidence/edge-audio.json) · [重连、进度与暂停脚本](../output/continuity/edge-proof/second.mjs) · [取样方法](../output/continuity/edge-proof/crossings.mjs) · [单元回归](../tests/client-audio.test.js)

在 `f63791f` 的 [48 场断网测试](../output/continuity/history-f63791f/evidence/release-player.json)中，每场都重新测到目标音，之后没有读到旧段。把窗口往前移，11 场在听众重连后、确认新段前读到了 220 Hz，全部来自 WebKit 的旧连接挂起组。此时房主已经把同一首从前段跳到 35 秒以后。只从第一次新段出现开始检查会遗漏这段风险。展开[原始样本](../output/continuity/history-f63791f/release-playback/buffer-0-webkit/1-classic-hung.json)可看到媒体位置、音频读数与缓冲区。

**播放器的判断改在哪里。** 断网时听众已经等完缓冲并暂停。先切换到“加载中”会丢掉原先的断连状态，无法识别这是在同一个暂停的解码器上跟回。WebKit 的定位完成事件可能只带回目标时间戳，此时目标后只缓冲了约 0.01 毫秒，甚至没有对应区间。`abfc0e1` 先让播放器核对断连状态、同一首歌、房间和解码器。若从等待恢复时浏览器已经报告定位完成，但已知缓冲不足 30 毫秒，就沿用原有的旧输出保护。界面显示跟回中，这时点暂停只影响自己。没有增加取源次数。代码没有采集用户音频。

先把测试音分给频谱分析器与音频处理节点。每 20 毫秒数过零次数，还需连续三格接近 220 Hz 才计入下表第二列。第三列只需一次有效频谱读数。末两列从浏览器报告定位完成计到连续三格符合 660 Hz，单位为毫秒。每格含不同主题各三场。试改来自隔离副本，核对了 [281 个相同文件和单个播放器差异](../output/continuity/edge-proof/isolated.json)，其播放器文件与中间版 `fcd1cc2` 逐字节一致。准备试版时缺少迁移目录导致一次启动中止，补齐后还有六场缺少生成资源，在进入测试步骤前超时。已保留[这批准备失败](../output/continuity/edge-proof/pilot/results.json)，未用它们判断播放结果。

| 条件 | 连续旧音场次 | 频谱读到旧音 | 试改前 | 试改后 |
|---|---:|---:|---:|---:|
| WebKit，开播后接入，旧流挂起 | 6/6 → 0/6 | 6/6 → 0/6 | 1655–1666 | 1734–1791 |
| WebKit，开播前接入，旧流挂起 | 0/6 → 0/6 | 0/6 → 0/6 | 1661–1670 | 1724–1811 |
| WebKit，旧流立即放行 | 0/6 → 0/6 | 0/6 → 0/6 | 1715–1872 | 1720–1830 |
| Chromium，旧流挂起 | 0/6 → 0/6 | 0/6 → 0/6 | 66–75 | 60–78 |

再用修复前的 `f63791f` 和`abfc0e1` `abfc0e1` 按相同音频、时序和操作复验。两次都使用各自完整的应用。除播放器外，`abfc0e1`本的入口、播放操作与房间客户端也包含独听曲尾换机重播等更改。逐一比对了各版本代码和未改动的测试程序。中间版 `fcd1cc2` 的[相同测试](../output/continuity/history-fcd1cc2/evidence/edge-audio.json)独立保留。为解决单个起音窗口只有部分时间有声、按整格过零次数可能低估频率的问题，改用同格内至少三个上升沿的实际周期估算。均方根高于 0.0001 且与标记频率相差小于 30 Hz 才分类。补充的严格检查覆盖放行后的整个区间，并检查连续窗口是否缺失。下表最后两列从服务放行计到连中三个新段窗口。测量接入时间会改变现象。此处只能推断受控路径，仍需用实际耳机和真机确认。

| WebKit，两版各六场 | 有旧段的场次 | 频谱读到旧段 | 严格通过 | 修复前 ms | 修复后 ms |
|---|---:|---:|---:|---:|---:|
| 开播后接入 | 6/6 → 0/6 | 6/6 → 0/6 | 0/6 → 6/6 | 1677–3636 | 1765–3770 |
| 开播前接入 | 0/6 → 0/6 | 0/6 → 0/6 | 6/6 → 6/6 | 2203–2368 | 2267–2454 |

两种主题再分别操作迷你与沉浸播放器。每次都在跟回房间的提示出现后点暂停，隔约两秒再点跟回。另查这段时间是否真正安静、同伴有无暂停、重入后当前音量是否恢复。预期为一次断连暂停、一次手动暂停、两次定位，禁止重载或写入共享控制。算恢复时间时扣除主动停留，起点为再次点击。

| 操作入口 | 严格通过 | 主动停留 ms | 房主暂停 | 听众写入共享控制 | 确认新段 ms |
|---|---:|---:|---:|---:|---:|
| 迷你播放器 | 6/6 | 2002–2116 | 0 | 0 | 1833–2055 |
| 沉浸播放器 | 6/6 | 2002–2079 | 0 | 0 | 1835–1988 |

修复后 24 场增加周期检查的记录里，用整格过零次数计算时有 4 个单格读数落在旧频率附近。按实际周期，有 0 场读到旧段，按频谱有 0 场。不能把仪器的局限当成音频故障，也不能从这一组推断所有设备的听感。保护是有成本的，浏览器提前报告定位完成且新位置没缓存时，原来的保护期最长 1.65 秒，到期后还需等待事件或下一次检查。缓冲已就绪的正常定位和独听不套用这个新条件。

<a id="grace-seek"></a>
### 已经暂停，旧缓冲还剩不到一秒

[比较暂停范围、操作截图与每场的时间线](../output/continuity/evidence/grace-seek.html) · [全部读数与文件指纹](../output/continuity/evidence/grace-seek.json) · [点按脚本](../output/continuity/edge-proof/grace-touch.mjs) · [回归测试](../tests/client-audio.test.js)

**复现。** 上一组即使把断开控制的时机前移到距边界 3.6 秒，也可能先收到等待事件。这里让房间控制在距边界 5.7 秒左右断开，经过五秒宽限后本机暂停，旧位置仍有约 0.7 秒可以播放。断网共约 8.5 秒，房主在此期间把同曲拖到 35 秒。用前段 220 Hz、后段 660 Hz 的合成音区分旧段和新段。听众恢复后新请求一律可用，原来的音频请求再晚 4.6 秒返回。浏览器完成定位时，房间已经继续播放了几秒，播放器需要再向前校正一次。

**错误发生的位置。** 第一次定位时，播放器会压低旧输出并保持本机暂停入口。第二次定位已经能读到目标的缓冲，原来只按普通定位处理，丢了正在跟回房间的标记。在 [修复前的经典第 2 轮](../output/continuity/edge-proof/grace-last/2-classic-last.json)，界面和时钟已经到了新位置，浏览器音频线程仍在放行后 6139 至 6197 毫秒读到旧段，共 4 个 20 毫秒窗口。设备的实际听感未知。[`abfc0e1`同条件](../output/continuity/edge-proof/grace-final-last/2-classic-last.json)的旧段读数为 0 个窗口。

**改动。** 播放器在 `19c2b89` 修复。`abfc0e1` `abfc0e1` 随后还处理了启动页和缓冲即将消耗完、尚未收到等待事件的情况。本组重新运行`abfc0e1`，[上一批 84 场复验](../output/continuity/history-19c2b89/evidence/grace-seek.json)保留。播放器只在同一媒体元素、同一加载代次、同一播放版本的跟回过程中沿用第一次落点的保护时间。二次校正保留原先的暂停范围和用户最新音量。新指令、手动重新跟回、切歌或更换解码器会重新判断。若每次校正都再等完整 1.65 秒，在旧流晚 2.8 秒恢复的试验中，确认目标信号要 5657–5927 毫秒。保留第一次落点的计时后，本次`abfc0e1`为 4616–4709 毫秒。原来的普通定位检查继续生效。

#### 目标音还没到时，按钮会影响谁

WebKit 390 像素触屏。供数恢复约 5.4 秒后读按钮并点一次暂停，约两秒后再点一次。两种主题各三轮。修复前 12/12 场、`abfc0e1` 12/12 场符合点按前的时间、两次定位且尚未收到目标音三个条件。修复前主按钮过早切换到「共享暂停」时，按下会按共享规则执行。这里统计了主动点击造成的同伴暂停，没有点击的情形另计。

| 入口 | 版本 | 严格通过 | 点前读到「仅暂停本机」 | 两次点击中曾写入共享控制 | 房主暂停场次 | 旧段场次 | 再点后确认新段 ms |
|---|---|---:|---:|---:|---:|---:|---:|
| 迷你 | 修复前 | 0/6 | 0 | 6 | 6 | 1 | 837–1029 |
| 迷你 | `abfc0e1` | 6/6 | 6 | 0 | 0 | 0 | 1832–2078 |
| 沉浸 | 修复前 | 0/6 | 1 | 5 | 5 | 2 | 109–1820 |
| 沉浸 | `abfc0e1` | 6/6 | 6 | 0 | 0 | 0 | 1801–2036 |

严格检查要求在指定窗口点到仍处于跟回状态的按钮，本机实际暂停，读到「跟回房间」，房主未暂停，全程没有共享写入、错误、重载或旧段。两次自动定位和手动跟回时的一次定位合计三次。另检查等待期间的低电平、再次播放时的音量、目标音、身份、曲序及双方播放状态。共听播放版本在这两次点击中不应变化。`abfc0e1`有 12/12 场按下后保持本机暂停，12/12 场跟回后恢复正常操作。一次未通过可能同时有多项不符。

#### 同一时序下，不点按钮会怎样

[原请求持续挂起或稍后放行](../output/continuity/edge-proof/grace.mjs) · [不接音频测量器](../output/continuity/edge-proof/grace-bare.mjs) · [没有人拖动进度](../output/continuity/edge-proof/grace-straight.mjs)

每行两版各 6 场。默认是 WebKit 在开播后接入测量，房主拖动进度。房主不操作组在同一首第 12 秒从旧段切到目标段，额外检查房主没有定位。无测量组把相同长度的 WAV 内容填零，音频线程无读数。下表的时长为`abfc0e1`从服务放行到连续三个样本确认推进或命中目标频率的毫秒数。时钟采样约 40 毫秒一次，音频线程每 20 毫秒一格，两列可以不同。旧段详细判定同上文的完整周期测量。

| 条件 | 严格通过 | 至少两次定位 | 重载过 | 有旧段 | `abfc0e1`确认推进 ms | `abfc0e1`确认新段 ms |
|---|---:|---:|---:|---:|---:|---:|
| 旧请求一直挂起 | 0 → 0 | 6 → 6 | 6 → 6 | 0 → 0 | 6911–7264 | 6891–7224 |
| 旧请求立即放行 | 6 → 6 | 0 → 0 | 0 → 0 | 0 → 0 | 1925–2265 | 3681–3886 |
| 旧请求晚 2.8 秒放行 | 0 → 0 | 6 → 6 | 0 → 0 | 0 → 0 | 2956–2993 | 4616–4709 |
| 旧请求晚 4.6 秒放行 | 0 → 0 | 6 → 6 | 0 → 0 | 2 → 0 | 4759–4845 | 6422–6534 |
| 开播前测量，挂起 | 0 → 0 | 6 → 6 | 6 → 6 | 0 → 0 | 5416–5549 | 5406–5521 |
| 开播前测量，晚 4.6 秒 | 0 → 0 | 6 → 6 | 0 → 0 | 0 → 0 | 4800–4974 | 6476–6610 |
| 不测音频，挂起 | 0 → 0 | 6 → 6 | 6 → 6 | — | 5608–5966 | — |
| 不测音频，晚 4.6 秒 | 0 → 0 | 6 → 6 | 0 → 0 | — | 5035–5095 | — |
| Chromium，挂起 | 6 → 6 | 0 → 0 | 0 → 0 | 0 → 0 | 785–1047 | 732–1015 |
| 房主不操作，挂起 | 0 → 0 | 6 → 6 | 6 → 6 | 0 → 0 | 7095–7285 | 7067–7260 |
| 房主不操作，立即放行 | 6 → 6 | 0 → 0 | 0 → 0 | 0 → 0 | 149–2267 | 1848–3892 |
| 房主不操作，晚 4.6 秒 | 0 → 0 | 6 → 6 | 0 → 0 | 0 → 0 | 4805–4900 | 6443–6566 |

**严格检查仍有未通过。** 不点按钮时，原判只允许一次断连暂停、一次定位、零重载。修复前 18/72 场、`abfc0e1` 18/72 场严格通过。晚到的定位可能落后两秒以上，需要一次额外校正。原连接一直挂起时，WebKit 可能用掉一次限量重取。两种情况都保留原判。`abfc0e1`有 54 场多次定位，24 场重载，0 场重载超过一次。没有点击时，房主暂停共 0 次，听众执行共享指令 0 次。严格不符项按脚本字段分别为 {"landed": 11, "actions": 54}。其中 `actions` 同时约束暂停、定位、重载、共享操作和页面错误，`landed` 包含七秒内确认及偏差限制，`fresh` 检查旧段和目标窗口数量。

`abfc0e1` 72/72 场结束时两人仍在同房同曲、同版本、原媒体元素上播放。确认推进的最慢场次为 [7285 毫秒](../output/continuity/edge-proof/grace-final-straight-hung/1-classic-hung.json)，0 场没有确认到连续推进。60 场接入测量器的记录中，0 场读到旧段，60 场连续三格符合新段。以上独立于先耗尽缓冲的 48 场及其 36 场补测。表中的失败仍计在自动跟回组。

#### 为什么没有缩短五秒的停滞判断

在 [原连接一直挂起的一次记录](../output/continuity/edge-proof/grace-hung/2-classic-hung.json)中，放行后 1954 毫秒控制恢复，1966 毫秒开始定位。浏览器一直报告正在定位，直到 7005 毫秒播放器判定停滞。服务端在 7029 毫秒才见到新的读取，7217 毫秒确认推进。另用[网络事件观察](../output/continuity/edge-proof/grace-meta-hung/1-glass-hung.json)确认定位之前已有加载停滞，定位时报告准备就绪，但新位置无缓冲。修复前不接入音频处理节点的 6 场也有 6 场重载。

在隔离副本中调整了预加载、先请求播放、快速定位、再次定位和四种短暂等待方式。每种双主题各一次，共 16 场，16 场仍重载。随后仅在旧请求已报告停滞、定位未完成、目标处无缓冲并且未收到进度时尝试提前重取，其他情况保持原逻辑。以下两组都未并入`abfc0e1`。

- 将特例等待缩至约三秒，旧流一直挂起时确认推进由 6874–7217 缩短到 4832–5191 毫秒。但在旧流晚 4.6 秒恢复的 [一场慢请求](../output/continuity/edge-proof/grace-kept-last/3-glass-last.json)中，脚本放行约 3 毫秒后播放器就放弃了这条连接。供数已经恢复，页面的进度事件还没到。
- 将特例改成约四秒，开播前接入测量时，晚 4.6 秒恢复的 6 场中有 6 场提前重载，不接测量器的 6 场中也有 5 场。相同条件的`abfc0e1`分别为 0、0 场。保留原来的等待会让完全挂起的连接恢复得慢些，但可少打断本来能恢复的请求。

第一次增加房主不操作的对照时，脚本还留有拖动到第 35 秒的条件。18 场的推进判断无法生效。保留[原脚本](../output/continuity/edge-proof/grace-natural.mjs)和原始记录，另起一组按[第 12 秒变音后的实际位置与房间目标](../output/continuity/edge-proof/grace-straight.mjs)复跑，表内两版均用修正后的同一脚本。

[独立副本试验代码](../output/continuity/try-grace.py) · [修复前的回归失败](../output/continuity/edge-proof/grace-unit-guard-ref.log) · [独立副本复验](../output/continuity/edge-proof/grace-unit-guard.log) · [19c2b89 播放器 314 项自动测试](../output/continuity/edge-proof/grace-unit-ship.log)


<a id="near-range"></a>
### 只剩 0.1 秒旧缓冲，定位先于新数据完成

[对照两版的信号、媒体位置和按钮](../output/continuity/evidence/range-recovery.html) · [各场结果与原始文件指纹](../output/continuity/evidence/range-recovery.json) · [实际播放页回放](../output/continuity/range-probe/check.mjs) · [播放器回归测试](../tests/client-audio.test.js)

中间版 `aeeb207` 的[首次 48 场](../output/continuity/history-aeeb207/evidence/drain-order.json)在服务恢复后没有测到旧段。补测的 36 场里，两次液态玻璃回放仍有旧段读数，[一次在原时序](../output/continuity/history-aeeb207/gap-analysis/plain/3-glass-hung.json)测到 1 个采样点，[一次把断开提前 0.3 秒](../output/continuity/history-aeeb207/gap-analysis/early/3-glass-last.json)测到 4 个点。两次的旧缓冲只剩 101 和 99 毫秒。播放器在尚未收到 `waiting` 时已先暂停。恢复控制后，WebKit 一边报告定位完成，一边仍只缓存着最初的 12 秒，浏览器的新位置已经超过 37 秒。单靠媒体时间会漏掉这个问题。

**修复。** 原来只有先收到等待事件的解码器才会在定位完成时检查新位置的缓冲。这两场的等待事件来自后来的定位，播放器过早恢复了音量和共享控制。现在同一房间、同一曲目、同一解码器从断开或本机暂停跟回时，只要可读的缓冲区表明新位置不足 30 毫秒，就沿用现有的旧音保护。这段时间本机音量保持为零，按钮只暂停本机。没有另加等待定时器，也不新增取源次数。目标数据已经就绪、缓冲区不可读、独听或换曲按原有规则处理。保护的代价是部分场次需要稍晚才能听到新段。

**如何对照。** 房主拖到 35 秒，听众网络中断约 8.5 秒。给测试页现有音量滑杆发送输入，在剩余约 103 毫秒时把本机音量调为 62%，借此重复触发真实播放状态更新，不直接改媒体事件或缓冲区。未改变系统音量。主组在边界前 3.3 秒断开，旧请求持续挂起。另一组在 3.6 秒前断开，恢复后再等 4.6 秒放行旧请求。每版两组、两种主题各 3 次。脚本没有按是否触发目标条件筛掉样本。时序以实际到达的定位完成事件为准。

| 自动跟回 | 定位完成时新缓冲不足 | 旧音 · 音频线程 | 旧音 · 频谱 | 重新加载 | 房主也暂停 | 严格通过 | 确认进度 ms | 确认新段 ms |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| aeeb207 | 11/12 | 11/12 | 11/12 | 1/12 | 0 | 0/12 | 1482–6898 | 2443–6868 |
| 隔离试改 | 12/12 | 0/12 | 0/12 | 0/12 | 0 | 12/12 | 1391–2132 | 2942–3676 |
| abfc0e1 | 8/12 | 0/12 | 0/12 | 1/12 | 0 | 8/12 | 1647–6891 | 3215–6861 |

旧段用前文相同的 220 Hz 音频标记。音频线程按 20 毫秒分格，使用相邻上升沿估算频率，至少 3 个上升沿，均方根须超过 0.0001，允许偏差小于 30 Hz。频谱按原脚本另计。确认新段从服务恢复到音频线程连续三格命中 660 Hz。修复前[旧段格数最多的一场](../output/continuity/range-probe/near-j-hung/1-glass-hung.json)有 30 格，首末接收相隔 580 毫秒。[`abfc0e1`相同主题与轮次](../output/continuity/range-probe/near-k-hung/1-glass-hung.json)读到 0 格旧音。不能从这些浏览器内部信号推算设备实际听感。

#### 这时点击暂停

WebKit，390 像素，双主题三轮。迷你播放器用旧请求挂起，沉浸播放器用延迟 4.6 秒放行。等播放器跳到新位置且不再定位，约半秒后按下暂停，再次点按应跟回。如果已经恢复到正常共享播放，此时共享暂停可以是合理结果。按「定位完成时新缓冲不足」单列最初存在风险的子集。定位完成时不足 30 毫秒缓冲的按键测试，修复前有 9 场，其中房主也暂停 9 场。`abfc0e1`有 8 场，其中房主也暂停 0 场。已有完整音源、播放正常后，按钮会按房间规则控制共享播放。

| 点按回放 | 原样本数 | 新位置不足 30 ms | 其中房主暂停 | 全部场次房主暂停 | 曾写共享指令 | 旧段 | 本机保持暂停 | 严格通过 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| aeeb207 | 12 | 9 | 9 | 11 | 11 | 9 | 1 | 0/12 |
| 隔离试改 | 12 | 11 | 0 | 0 | 0 | 0 | 12 | 11/12 |
| abfc0e1 | 12 | 8 | 0 | 1 | 1 | 0 | 11 | 8/12 |

`abfc0e1` 12 次点按中，唯一让房主暂停的是[迷你播放器第二轮经典主题](../output/continuity/range-probe/tap-k-mini/2-classic-hung.json)。放行后 6,860 毫秒已确认新段，7,199 毫秒读按钮时已显示「共享暂停」，媒体可用且正在播放，音量 62%，实际频率读数 656.3 Hz。7,240 毫秒才收到点按，在房间写入暂停。它没有命中需要验证的本机暂停时段，保留严格未过结果，不能据此判定卡住时的暂停误伤了房主。

严格通过包括等待时机、音量、曲序、版本、旧段、操作次数和对端状态。自动跟回要求仅一次定位，没有重载。点击组还要求两次本机暂停事件和两次定位，点击前看见「仅暂停本机」，暂停后看到「跟回房间」，再次点击恢复选择的音量。没赶上预设时机仍按不通过记录。原始结果的失败字段列在分项记录中。

#### 提早约 13 毫秒触发滑杆

另做 116 毫秒的对照。在这一时序，浏览器可能报告还有未来数据，接着等待旧请求。前两行按各自主题与时序计入各 6 场，第三行按相同挂起条件单独延长观察，保留 9.2 秒的原状态后继续看到约 16.6 秒。没有为此改变应用的等待时间。[延长观察脚本](../output/continuity/range-probe/extend.mjs)

| 版本和时序 | 严格通过 | 旧段 | 重载 | 最终同房同曲播放 | 确认进度最慢 ms |
|---|---:|---:|---:|---:|---:|
| aeeb207 · 挂起 | 0/6 | 0 | 6 | 6/6 | 6834 |
| aeeb207 · 晚放行 | 0/6 | 0 | 0 | 6/6 | 4922 |
| aeeb207 · 延长观察 | 0/6 | 0 | 6 | 6/6 | 6814 |
| 隔离试改 · 挂起 | 0/6 | 0 | 5 | 5/6 | 6837 |
| 隔离试改 · 晚放行 | 0/6 | 0 | 0 | 6/6 | 4903 |
| 隔离试改 · 延长观察 | 0/6 | 0 | 6 | 5/6 | 10482 |
| abfc0e1 · 挂起 | 0/6 | 0 | 6 | 6/6 | 6861 |
| abfc0e1 · 晚放行 | 0/6 | 0 | 0 | 6/6 | 4840 |
| abfc0e1 · 延长观察 | 0/6 | 0 | 6 | 6/6 | 6862 |

隔离试改第一次延长观察的[六场记录](../output/continuity/range-probe/wide-t/results.json)中，四场继续同曲，没有读到旧段，但都多定位一次并重载。另两场分别在[断网后](../output/continuity/range-probe/wide-t/2-glass-hung.json)和[等待起播](../output/continuity/range-probe/wide-t/3-glass-hung.json)时中断，没有够用的读数。前者出现音频图中断和超过 85 秒的事件空档，后者超时。记录时间与[本机合盖和维护休眠](../output/continuity/range-probe/sleep-periods.log)重叠，无法单凭时间确定因果。表内采用同参数[独立重跑](../output/continuity/range-probe/wide-t2/results.json)，原六场另列。重跑中有 1 场在最后观测时已经自然播到第 54 秒，仍按没有保持播放记录，不算误按暂停。

隔离试改有[一次挂起未看到恢复](../output/continuity/range-probe/pilot-hung/1-glass-hung.json)。恢复供数后 6.432 秒检测到卡住，记录端等到第 10.390 秒读到的状态仍为恢复音源，服务端直到第 10.457 秒才观察到读取。延长观察另计，无法倒推这一场的最终状态。

[隔离副本指纹](../output/continuity/range-probe/trial.json)核对 446 个文件，只改变播放器与对应单测。新加 8 个子用例，[旧版 5 个失败](../output/continuity/range-probe/unit-before.log)，包含缺少等待事件、目标只有时间戳、再次暂停和切歌。[试改](../output/continuity/range-probe/unit-trial.log)与[`abfc0e1`](../output/continuity/range-probe/unit-final.log)的播放器测试均通过。


<a id="online-repeat"></a>
#### 网络恢复后，时间花在哪里

[逐场记录和指纹](../output/continuity/evidence/online-recovery.json) · [原脚本](../output/continuity/edge-proof/grace.mjs) · [增加一次网络可用事件的脚本](../output/continuity/edge-proof/back-online.mjs) · [复核计算](../output/continuity/online-review.py)

原测试模拟本地服务不可用，操作系统仍可联网，浏览器不会自动通知页面网络变化。从上面的 72 场选出 WebKit、房主拖到 35 秒、开播后接入分析器的四组共 24 场。再用同一版本、相同的断网方式和音频补测 24 场，唯一变化是在服务恢复后 0–6 毫秒给听众页面发送一次模拟的 `online` 事件。应用按原有行为立即查询房间。该事件由测试注入，未改变系统网络，未主动取消旧请求，未模拟硬件切网。

每行两组各 6 场，按经典和玻璃各 3 场。箭头左边只恢复服务，右边另发一次事件。全部从服务放行时刻计时。房间恢复按听众的同步日志，进度按连续三次推进，新段按音频线程连续三格符合 660 Hz 计。三者发生在不同的时点。

| 旧音频请求 | 房间恢复 ms | 确认进度 ms | 确认新段 ms | 原严格通过 | 重载场次 |
|---|---:|---:|---:|---:|---:|
| 立即放行 | 1668–1979 → 12–16 | 1925–2265 → 159–183 | 3681–3886 → 1816–1868 | 6 → 6 | 0 → 0 |
| 晚 2.8 秒 | 1593–1967 → 8–15 | 2956–2993 → 1006–3045 | 4616–4709 → 2695–4701 | 0 → 0 | 0 → 0 |
| 晚 4.6 秒 | 1568–1975 → 9–15 | 4759–4845 → 1018–4848 | 6422–6534 → 2665–6610 | 0 → 0 | 0 → 0 |
| 一直挂起 | 1655–1984 → 7–12 | 6911–7264 → 1242–6253 | 6891–7224 → 2921–6230 | 0 → 0 | 6 → 4 |


只恢复服务的一组，同房同曲 24/24，原严格条件通过 6/24，多定位 18 场，重载 6 场。另发事件的一组，同房同曲 24/24，原严格条件通过 6/24，多定位 18 场，重载 4 场。两组共 48 场中，房主暂停 0 次，听众发送共享操作 0 次，读到旧段 0 场。额外 24 场单列，不重复计入原来 72 场。

旧请求一直挂起时，未发事件组确认房间状态用时 1655–1984 毫秒，之后到确认媒体进度耗时 5248–5289 毫秒。另发事件组从服务恢复到确认房间状态用时 7–12 毫秒，到确认媒体进度用时 1242–6253 毫秒。该组有 4 场超过六秒，另有 0 场截止时未确认。[查看立即放行的一场](../output/continuity/edge-proof/online-open/1-classic-open.json)，确认进度用时 183 毫秒，确认新段用时 1868 毫秒。页面有进度还不足以证明能听到新段。

**采样间隔。** 脚本约每 40 毫秒采样。只恢复服务时有 0/24 场相邻样本间隔超过一秒，最长 155 毫秒。补发事件时有 6/24 场相邻样本间隔超过一秒，最长 1160 毫秒。这些间隔也会影响计时。[查看补发事件组间隔最长的一场](../output/continuity/edge-proof/online-hung/2-classic-hung.json)


<a id="online-delay"></a>
#### 没有进度样本的时候，页面还能刷新吗

[42 场的分项记录](../output/continuity/evidence/online-delay.json) · [动画帧和定时器](../output/continuity/edge-proof/delay-probe.mjs) · [接入音频分析](../output/continuity/edge-proof/delay-tone.mjs) · [不接音频分析](../output/continuity/edge-proof/delay-bare.mjs) · [复核计算](../output/continuity/online-delay.py)

仍由脚本在服务恢复时通知听众页面。在原来约 40 毫秒一次的进度采样之外，增加一个只记录时间的 25 毫秒定时器，并在浏览器每次调用动画帧时单独记时间。按服务恢复后 6.5 秒内相邻回调的最大间隔判断。包含跨越网络恢复时刻的间隔，单位为毫秒。「计时」组额外记录当页的媒体方法、属性及部分播放器函数的同步执行时间。「只看回调」组不改变这些方法。无分析器组仍用同长度 WAV，将声音数据填零，不能据此判断音调。

| 浏览器 · 请求 | 检测方式 | 动画帧间隔 ≥1 秒 | 定时器间隔 ≥1 秒 | 单场最大帧间隔范围 | 房主最大进度采样间隔 | 重载场次 |
|---|---|---:|---:|---:|---:|---:|
| WebKit · 挂起 | 无分析器 · 计时 | 0/6 | 0/6 | 20–99 | 48 | 6 |
| WebKit · 挂起 | 无分析器 · 只看回调 | 0/6 | 0/6 | 19–25 | 47 | 6 |
| WebKit · 晚 4.6 秒 | 无分析器 · 计时 | 0/6 | 0/6 | 19–20 | 47 | 0 |
| Chromium · 挂起 | 有分析器 · 计时 | 0/6 | 0/6 | 19–20 | 44 | 0 |
| WebKit · 挂起 | 有分析器 · 计时 | 2/6 | 2/6 | 24–1134 | 47 | 2 |
| WebKit · 挂起 | 有分析器 · 只看回调 | 2/6 | 2/6 | 25–1110 | 47 | 3 |
| WebKit · 晚 4.6 秒 | 有分析器 · 计时 | 1/6 | 1/6 | 19–1113 | 49 | 0 |

帧和定时器同时相隔至少一秒的情况，在 WebKit 有分析器时出现 5/18 场，未接入时 0/18 场。Chromium 有分析器时 0/6 场。WebKit 有分析器的最长动画帧间隔为 1134 毫秒，见[原记录](../output/continuity/edge-proof/timed-tone-hung-probe-webkit/3-glass-hung.json)。这几个监测点未记录到持续 50 毫秒的同步调用。浏览器回调间隔的变化不只发生在读音调的代码里。但两条 WebKit 路径的内容和测量方式不同，无法从这一组推出正常听歌时的画面或声音一定有相同问题。

42 场中，最后同房同曲播放 42/42，严格通过 6/42，有重载 17 场，原条件禁止重载与多次定位。房主没有暂停。

**延长观察。** 中间版 `aeeb207` 有一场无分析器的测试，网络恢复后 5.515 秒检测到停滞，5.528 秒开始重新加载，9.033 秒服务端才看到新请求。9.204 秒收尾时正在恢复音源。[原记录](../output/continuity/history-aeeb207/edge-proof/timed-bare-hung-timers-webkit/2-classic-hung.json)不能确认是否最终恢复。按相同方法、同样的无分析器条件再做两轮，保留 9.2 秒时的快照，继续观察 7.4 秒。不干预播放器，不把后续成功改记为原轮成功。[复现脚本](../output/continuity/edge-proof/online-longer.mjs) · [延长观察明细](../output/continuity/evidence/online-extended.json) · [统计](../output/continuity/longer-review.py)

| 版本 | 约 9.2 秒两端均播放 | 约 16.6 秒两端均播放 | 原严格通过 | 发生重载 | 确认推进 ms |
|---|---:|---:|---:|---:|---:|
| aeeb207 | 10/12 | 12/12 | 0/12 | 12 | 5542–9783 |
| abfc0e1 | 12/12 | 12/12 | 0/12 | 12 | 5522–5962 |

<a id="output-timeouts"></a>
### 中间版 `f63791f` 的 WebKit 有两场没进入故障注入

12 月 15 日 02:19 至 02:20，第一次跑 WebKit 36 场时，最后两场分别计划检查恢复请求被拒和普通解码错误。两次都在首个实播快照前出现超时，脚本没有执行中断注入，也没记录到重试。原记录只保留了超时类型，无法确定当时是页面没准备好、音频还没开始，还是其他步骤超时。这两次都记为严格失败，不能当成验证过失败处理。

按完全相同的操作顺序重跑三批。每批新开一个 WebKit 浏览器，按原顺序建 36 个场景。第一批沿用原脚本，后两批为本地运行器加阶段名和时间戳，保持登录等待、超时上限、媒体、网络时序和通过条件不变。末两列只看每批最后两场液态玻璃，两个场景都要求页面保持暂停，并在沉浸播放器显示“重试播放”。

| 批次 | 实际注入 | 严格通过 | 从准备到首次采样 ms | 等媒体推进 ms | 拒绝重试请求 | 普通解码失败 |
| --- | --- | --- | --- | --- | --- | --- |
| 初次 | 34/36 | 34/36 | — | — | [注入前超时](../output/continuity/history-f63791f/android/fault-output/release-webkit/denied-glass-3.json) | [注入前超时](../output/continuity/history-f63791f/android/fault-output/release-webkit/decode-glass-3.json) |
| 原脚本重跑 | 34/36 | 34/36 | — | — | [注入前超时](../output/continuity/history-f63791f/output-repeat/plain/denied-glass-3.json) | [注入前超时](../output/continuity/history-f63791f/output-repeat/plain/decode-glass-3.json) |
| 加计时 1 | 34/36 | 34/36 | 3333–4823 | 196–241 | [注入前超时](../output/continuity/history-f63791f/output-repeat/measure-1/denied-glass-3.json) | [注入前超时](../output/continuity/history-f63791f/output-repeat/measure-1/decode-glass-3.json) |
| 加计时 2 | 34/36 | 34/36 | 3332–4818 | 191–237 | [注入前超时](../output/continuity/history-f63791f/output-repeat/measure-2/denied-glass-3.json) | [注入前超时](../output/continuity/history-f63791f/output-repeat/measure-2/decode-glass-3.json) |

重跑 102/108 场满足全部条件，其中本次关注的末两场合计 0/6 通过。这六场均没有执行到拒绝重试或解码错误注入。后两批记录显示，四次都在等待打开音乐页时超时，两次是准备第二位听众，两次是准备第一位。浏览器仍然连接，未发起音源重试。连同首轮，四批都在第 35、36 场遇到此问题。首次采样计时包含测试脚本原有的 900 毫秒观察期。等媒体推进从开始检查两端到媒体已就绪、未暂停并超过 0.1 秒为止。计时缺失以横线标记。这些补测与上表 201 项分开统计。

未过记录为[denied-glass-3](../output/continuity/history-f63791f/output-repeat/plain/denied-glass-3.json)、[decode-glass-3](../output/continuity/history-f63791f/output-repeat/plain/decode-glass-3.json)、[denied-glass-3](../output/continuity/history-f63791f/output-repeat/measure-1/denied-glass-3.json)、[decode-glass-3](../output/continuity/history-f63791f/output-repeat/measure-1/decode-glass-3.json)、[denied-glass-3](../output/continuity/history-f63791f/output-repeat/measure-2/denied-glass-3.json)、[decode-glass-3](../output/continuity/history-f63791f/output-repeat/measure-2/decode-glass-3.json)。

[逐场阶段、文件和失败条件](../output/continuity/history-f63791f/evidence/output-repeats.json) · [原脚本快照](../output/continuity/round-check/original.mjs) · [计时差异](../output/continuity/history-f63791f/output-stage.py) · [带计时的回放](../output/continuity/history-f63791f/output-repeat/instrumented.mjs) · [带计时的页面准备](../output/continuity/history-f63791f/output-repeat/instrumented-fixture.mjs)

以上 201 项均指中间版的[原始批次](../output/continuity/history-f63791f/evidence/release-player.json)。`abfc0e1`的 201 项在[播放复验](#release-playback)独立统计。

<a id="fresh-browser"></a>
#### 为什么两场总是卡在打开页面

每批的前 34 场会创建 62 个相互独立的浏览器上下文。第 35 场打开第二人的页面时正好是第 64 个。这四批失败发生在打开音乐页时或更早，不能把这几次记为播放掉线。用同一套本地 WebKit 自动化环境做下面的空白页对照。空白页没有加载同频、音频、数据库或 JavaScript。按相同顺序每次打开一人或两人，结束后关闭上下文，每批 66 次。

| 本机 WebKit 条件 | 成功打开 | 超时序号 | 超时页中服务实际收到的 HTML 请求数 |
|---|---:|---|---:|
| [注册占位请求再导航](../output/continuity/cold-open/pattern/rows.json) | 63/66 | 64、65、66 | 0 |
| [只导航，不注册也不设请求规则](../output/continuity/cold-open/bare/rows.json) | 63/66 | 64、65、66 | 0 |
| [固定服务端口](../output/continuity/cold-open/fixed/rows.json) | 63/66 | 64、65、66 | 0 |
| [第 33 页结束后重开浏览器](../output/continuity/cold-open/twin/rows.json) | 66/66 | 无 | — |

每次导航等待上限 12 秒。三批在第 64、65、66 次超时，连请求都没有到页面服务。第一批记录已落盘，最后两页的关闭仍等了超过 90 秒，只结束了该次探针启动的浏览器。后续空白页批次在末组超时并保存记录后直接关闭整个探针浏览器。重复使用同一端口也会失败。第 33 页后重开浏览器的一批全部通过。上述证据将问题定位到本机自动化环境下连续创建独立上下文的路径。无法据此推断日常浏览器开到多少个标签页会出问题。

保留应用和媒体不变，单独在 `9eb575d` 修订验证脚本。每个完整轮次各启动一个浏览器，12 场共 22 个上下文。同房两人仍在同一浏览器的独立上下文里。场次顺序、判断条件、等待上限与故障注入均与原来一致。失败后不补跑覆盖。

| 重测批次 | 实际注入 | 严格通过 | 拒绝重试 | 解码错误 |
|---|---:|---:|---|---|
| 1 | 36/36 | 36/36 | [通过](../output/continuity/round-check/test-1/denied-glass-3.json) | [通过](../output/continuity/round-check/test-1/decode-glass-3.json) |
| 2 | 36/36 | 36/36 | [通过](../output/continuity/round-check/test-2/denied-glass-3.json) | [通过](../output/continuity/round-check/test-2/decode-glass-3.json) |
| 3 | 36/36 | 36/36 | [通过](../output/continuity/round-check/test-3/denied-glass-3.json) | [通过](../output/continuity/round-check/test-3/decode-glass-3.json) |

修订脚本后共通过 108/108，原来卡住的两个场景通过 6/6。通过时会保留当前曲目与“重试播放”入口。拒绝授权时只请求一次，普通解码失败不自动换源。以上是对验证脚本的独立检查，仍使用 `f63791f` 的播放器。`abfc0e1` 播放器的结果另列。

[逐场索引与脚本指纹](../output/continuity/evidence/fresh-browser.json) · [空白页脚本](../output/continuity/cold-webkit.mjs) · [修订后的故障复验](../scripts/verify-output-recovery.mjs)
