# 同频弱网播放前后对照

基线为同频 1.3.7／R089，Git 提交 `05c9667`。正式 Web 的入口脚本为 `app.8d2e70e501571408.js`，公网 APK 与版本码 56 发布回执的摘要一致。公网签名网页清单经内置公钥验签通过，修订为 22，兼容版本码 49–56。新版验证使用隔离 HTTP／SSE 服务和临时库，真实用户反馈仍需在对应的设备和网络上复测。

## 控制链路与音频链路

旧版把每次偏差直接映射到播放策略。交替输入 ±240 毫秒会反复触发 1.02×／0.98×。更大的偏差会触发 seek，另外有一条在寻址后的等待中继续调整速率的分支。弱网设置原本控制音源档位和预载，两种开关状态都使用该校时逻辑。

Web／Android 候选只使用最新的播放状态 HTTP 响应取时钟样本。双向网络耗时估计超过 350 毫秒时保留既有估计。低延迟样本给出的时钟变化超过 130 毫秒时，等第二次相近的样本确认。首次入房可用暂估的时间，连续播放期间用样本的可信状态决定是否自动纠偏。服务器仍负责曲目、播放意图、版本和时间锚。

同方向偏差超过 270 毫秒并连续维持 850 毫秒才开始最多四秒的柔性调整。遇到反向偏差、不可用时钟或采样中断，先回到原速。大于 550 毫秒且目标位置已有缓冲时，可以做一次同曲的自动对齐，随后至少三秒才允许下一次。明确的切歌、拖动和共享暂停直接按新的播放意图处理。弱网音源恢复、原有重连宽限和共享写入规则继续通过回归检查。

诊断新增 `clock-sample` 的可信状态转换，分别记录客户端往返时间和服务器的处理时间。既有 `drift-correction` 附带触发原因，备用音源加载可用 `alternate-source-load` 定位。事件白名单只接受约定代码、数值及允许的来源域名。

## Web 与 Android 实播

用头部含可辨节拍的合成音频生成 128 kb/s WAV 和同录音 FLAC，在真实媒体元素上采集播放进度、速率、缓冲、seek、waiting 和 pause 事件。Chromium 每 200 毫秒采一组同房听众，并有其他房间和独听客户端作对照。Android 16／WebView 133 使用装进 QA APK 的同一网页资源，通过回环 TLS 连接真实测试服务。验收使用静音输出下的实际解码与媒体时钟。真实用户的设备听感仍待复测。

| 实播对照 | 基线 | 候选 |
| --- | --- | --- |
| Chromium 约 190 秒控制链路对照，开启弱网优化的正常稳态进度差 P95 | 59.7 毫秒，668 对采样 | 39.4 毫秒，664 对采样 |
| Chromium 约 190 秒控制链路对照，关闭弱网优化的正常稳态进度差 P95 | 293.7 毫秒，666 对采样 | 30.9 毫秒，664 对采样 |
| Chromium 独立复测，开启弱网优化，交替 ±240／±950 毫秒的时钟误差 | 反向变速 4 次，跳转 6 次 | 反向变速、跳转、暂停均为 0 |
| Android 开启弱网优化，单向 HTTP 延迟交替增加约 480 毫秒，同曲有缓冲 | 自动跳转 12 次 | 跳转、反向变速、暂停均为 0 |
| Android 开启弱网优化，重放 ±240／±950 毫秒时钟误差 | 反向变速 2 次，跳转 7 次 | 反向变速、跳转、暂停均为 0 |
| Android 关闭弱网优化，重放同组时钟误差 | 跳转 6 次 | 跳转、反向变速、暂停均为 0 |
| Android 开启弱网优化，正常稳态双听众进度差 P95 | 62.2 毫秒，42 对采样 | 13.5 毫秒，41 对采样 |
| Android 关闭弱网优化，正常稳态双听众进度差 P95 | 1.9 毫秒 | 97.5 毫秒 |
| Android 恢复可信状态后回到 500 毫秒内，开启弱网优化 | 146 毫秒 | 162 毫秒 |
| Chromium 混合弱网，开启弱网优化，重放时钟误差 | 反向变速 4 次，跳转 6 次 | 反向变速、跳转均为 0 |
| Chromium 混合弱网，关闭弱网优化，重放时钟误差 | 反向变速 1 次，跳转 4 次 | 反向变速、跳转均为 0 |
| Android 混合弱网，开启弱网优化，重放时钟误差 | 反向变速 0 次，跳转 6 次 | 反向变速 0 次，跳转 1 次 |
| Android 混合弱网，关闭弱网优化，重放时钟误差 | 反向变速 3 次，跳转 2 次 | 反向变速、跳转均为 0 |
| Android 混合弱网，开启弱网优化，媒体断流阶段 | 等待 2 次，累计 3,464 毫秒 | 等待 0 次 |

Android 断联期间的另一位听众暂停次数为 0，受影响客户端没有写入共享状态。开启弱网优化的 Android 受扰客户端起播采点为 545→169 毫秒，房间读取为 90→86，媒体请求为 4→4，试验内累计读取音频约 25.4 MB。FLAC 与 WAV 在网络良好时有预加载和完整媒体请求，累计流量反映整段试验。

Chromium 长跑也覆盖前三分钟、持久断联停播和恢复、显式共享暂停与切曲。持续把媒体限速在低于实际无损码率时会耗尽缓冲。该条件下起播和进度可大幅落后，对时指标以网络和目标音频恢复后的窗口单独计算。

约 52 秒的 Chromium 单组复测中，两版都成功收发 11 个交替延迟的 HTTP 样本，此段均无反向变速、跳转和暂停。随后单独注入时钟误差时，两版缓冲最低约 110 秒，候选仍为原速。网络恢复到可信状态后，两个版本分别在 94 和 89 毫秒的采点进入 500 毫秒内。较早的多组并发 Chromium 运行曾遇到候选额外的 HTTP 超时并按宽限停播，该阶段用单组复测作准。

Android 混合场景同时注入 144 kb/s 媒体限速、交替 480 毫秒的单向请求延迟和短时媒体断流。弱网开关打开时采到的起播时间为 13,193→12,991 毫秒。剩下的一次跳转带 `playback-intent` 标记，计入全部跳转使对照仍降低 83%。恢复网络后基线和候选分别在 199 与 189 毫秒的采点达到 500 毫秒内，两端的健康听众均继续播放。

运行 `scripts/verify-weak-playback.mjs` 可复现 Web 对照。每种链路使用单独的 Chrome 进程，并同时运行开启与关闭的两组听众。按相同参数替换源码目录可比较基线与候选。

```sh
cd /Users/otixyzowo/Documents/ListenTogether/web/work/tongpin-audit
TONGPIN_REPLAY_LANES=control-on,control-off node scripts/verify-weak-playback.mjs ../.. /tmp/tongpin-replay-base.json
TONGPIN_REPLAY_LANES=control-on,control-off node scripts/verify-weak-playback.mjs . /tmp/tongpin-replay-candidate.json
```

将两条命令中的 `control` 同时改成 `media` 或 `mixed` 可切换场景。另用 `scripts/build-android-playback-fixture.sh` 构建独立包名、仅信任回环测试证书的 QA APK。对照结果在 `web/output/tongpin-audit/`，其中 `media-replay-summary.json` 按客户端、开关和故障阶段汇总，`android-{base,candidate}-control.json` 记录实际 WebView 媒体采样和请求计数。

## 音源恢复对照

在单听众的隔离 Chromium 中重复 7 个取源和授权用例，实际解码 WAV。现版和候选都恢复了 5 个临时故障，每例解析 2 次。过期地址返回 404 后，现版 301 毫秒和候选 332 毫秒重新起播。持续 503 各解析 2 次后收在一次失败，明确授权拒绝各解析 1 次。多窗口与同时进行的媒体实验曾使旧回归脚本出现 Chrome 未发起音频请求的超时，故取源数据采用两次同条件单听众复测。回执为 `web/output/tongpin-audit/audio-source-baseline.json` 和 `audio-source-candidate.json`。

## 复查与回滚

播放现场排查步骤和过滤命令见 [同频播放排查指南](playback-troubleshooting.zh-CN.md)。共听、权限、历史和持久化用例见 [功能体检](tongpin-functional-audit.zh-CN.md)。首页候选和反馈对照见 [推荐审计](tongpin-recommendation-audit.zh-CN.md)。

本地 `4181` 由 `local.tongpin.audit-preview` 服务提供候选资源，并沿用原预览数据库。切换后五个脚本与候选工作树逐字节一致，SQLite inode 为 `37922156` 且 `quick_check` 返回 `ok`。如需恢复上次预览，从项目根目录执行下列命令，再核对 4181 首页返回 200。

```sh
launchctl remove local.tongpin.audit-preview
launchctl submit -l local.tongpin.release-preview \
  -o /private/tmp/tongpin-release-preview.log -e /private/tmp/tongpin-release-preview.err -- \
  /usr/bin/env TONGPIN_PREVIEW_SOURCE="$PWD/web/work/release-1.3.7" \
  /opt/homebrew/bin/node "$PWD/web/.local/shared-preview/serve.mjs"
curl -fsS --max-time 4 -o /dev/null -w '%{http_code}\n' http://127.0.0.1:4181/
```
