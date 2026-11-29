# 同频播放排查指南

适用于同频 Web、Android APK 和原生 iOS。遇到故障时先记下北京时间、客户端及版本、独听或一起听、当前曲的平台，以及同一房间的另一台设备有没有继续播放。Web 和 Android 留下同一时间窗的 `room-state`、`room-sync`、`source-recovery` 和媒体事件。iOS 可用「我的 → Bug 反馈」提交最近的播放故障快照。录入工单前用「听众 A／B」「房间 A／B」代替昵称和房间资料。

| 看到的现象 | 优先检查 |
| --- | --- |
| 网卡时音频忽快忽慢，或进度来回跳 | 先记两端实际音频进度，再对照对时样本、纠偏和音源交接。 |
| 开启「弱网优化」仍卡顿 | 看实际音质、当前音频缓冲、换档和预加载，分别核对房间与媒体链路。 |
| 出现「正在恢复同步」且音乐还在响 | 看 HTTP 房间读失败、媒体缓冲和随后收到的新鲜房间版本。 |
| 一直「正在重连」且音频停了 | 同时在另一台设备看房间，再查登录、网络和服务状态。 |
| 起播慢、重新取源、从头就失败 | 看解析阶段、HTTP 状态、是否拿到了完整版，以及媒体能否解码。 |
| 播到一半没有声音 | 先看歌曲或版本是否已变，再区分本机暂停、缓冲耗尽和下载失败。 |
| QQ 或其他平台授权失效 | 检查同频会话和平台授权各自的状态，到官方入口重新确认。 |
| 切歌时两台进度不同 | 对齐快照版本后比较两个媒体的实际时间，再看缓冲与起播准备。 |

## 网卡时音频忽快忽慢

1. 记录同一首歌、两台听众、出现问题的时段及弱网开关状态。听到节拍变化时查 `drift-correction[action=rate]`，直到下一段才出声时查 `action=seek` 与 `media-seeking/seeked`，有静音间隙时查 `media-waiting/stalled` 和纠偏前缓冲。音质标签变化时对照 `alternate-source-load`。
2. 隔离复现时先让当前曲有连续缓冲，再只对一位听众延迟房间响应。分开复测音频限速、两种故障叠加和正常网络。记录浏览器实际 `currentTime`、`playbackRate` 与事件，另一台同房听众使用无注入的网络。通过可信、同曲同播放版本的窗口比较媒体进度。
3. Web／Android 只用播放状态的 HTTP 响应校准时钟。`clock-sample` 记录可信状态转换，`held` 表示保持之前的估计。在可信样本不一致时，原音轨有缓冲就按 1× 播放。确认同方向偏差持续后才短时变速，偏差较大时等目标位置有缓冲再对齐。`playback-intent` 对应切曲、拖动或明确跟回等即时操作。失权、共享暂停和失联宽限到期仍按房间状态执行。
4. 正常网络恢复后核对两端媒体进度。若一台仍不同步，可在这台设备使用「仅暂停本机」再「跟回房间」。复测时确认其他成员没有暂停或变更曲目。iOS 原生使用 AVPlayer，分别核对实际 `rate/currentTime` 和跳转，Web 的变速阈值只适用于 Web／Android。

## 弱网优化开启后仍卡顿

1. 查看实际音质和来源。对有完整标准档的 QQ／网易云曲目，选「自动」「无损」或「Hi-Res」时，弱网开关允许先用标准档起播，再视缓冲升档。平台只提供试听、地址过期或明确拒绝授权时，按下文的取源分支处理。
2. 成员名单的「弱网」来自两次连续偏慢的房间请求，已扣除服务端处理时间。两次较快的采样会清除标记。音源载入慢时，先查媒体请求和缓冲，再看房间标记。房间内只有该成员的活跃设备都报告偏慢时才显示标记。
3. 当当前音轨缓冲下降，检查 `media-waiting` 顺序、备用音轨和预加载请求。隔离复测同录音的标准与无损档，确认两轨时长与片头对齐，备用轨交接前无声。观察降档后同一首歌是否继续，以及另一位成员的房间版本是否保持。实播使用同一个浏览器或 APK 版本进行开关对照。
4. 检查 `clock-sample.rtt` 和 `serverWorkMs`，再查音频请求的 TTFB、下载速率和解码事件。高客户端耗时有时来自网络或设备调度。只有后端延迟与数据库等待同窗出现时，才继续检查 SQLite。可临时选可用的标准档验证带宽不足，恢复网络后同曲复测。

## 重连时断音

1. 观察迷你播放器的状态和本机是否还在出声。「正在恢复同步」期间，播放中的同一首可用已解码缓冲继续。收到暂停、切歌或确认失权后按新的状态处理。缓冲耗尽也会停止。上一条可信快照失效期间，共享播放操作会暂时不可用。
2. 先在第二台设备查看同一房间。仅一台出现时，绕开临时网络切换因素，分别测试稳定 Wi-Fi、切换网络、从后台回到前台。全房同时出现时，记录具体时段，进入「单台或全房失联」检查。
3. 隔离复现时，对听众 A 的一个 `GET /api/room` 返回 503，保持 SSE 连着并让媒体预留缓冲。再分别阻断 4.85 秒和 7.2 秒，比较两台真实媒体时钟。Web 已知失败起五秒为续播上限。只有连接仍开且没有新鲜快照时，由 HTTP 读、请求超时和新鲜度检查判定失联。切后台时，系统可能延后调度计时器。
4. 依次查看 `http-result[action=room-read]`、`room-sync` 的 `recovering/expired/restored`、`media-pause` 和实际缓冲。等待最新快照即可跟回。若回来仍停在「本机已暂停」，用「跟回房间」。复测时保留另一位听众，确认他没有跟着暂停及跳进度。

## 起播失败或播到一半断音

1. 查看完整播放器说明，区分「正在获取音源」「正在恢复这首歌的音源」「点击开始收听」以及最终失败。Web 与 Android 的自动恢复针对本机同一首执行一次，恢复阶段总计最多九秒。取源临时错误退避约 2.1 秒，过期下载地址重新解析，无损解码失败切到受支持的完整音质。完成前可能没有实际音质可显示。
2. 依次查看 `http-result[action=resolve]`、`resolveStage`、`source-recovery`、`media-error` 和最后一次 `media-playing`。`track-details` 对应歌曲资料，`audio-format` 对应档位，`audio-url` 对应播放地址。`MEDIA_DOWNLOAD_FAILED` 或媒体错误码 2 指向下载，`MEDIA_DECODE_FAILED` 或错误码 3 指向解码，错误码 4 可能来自过期地址或不支持的媒体，结合重新取源和解码结果判断。
3. 隔离复现分别注入一次平台 502／503／504／429、刚签出的地址返回 404、持续平台失败、明确拒绝授权。播放到一半的验证要先等实际媒体进度推进，再观察 `media-waiting` 和缓冲余量。测预加载失败时观察当前曲是否继续，随后切到该曲再看当前音源结果。
4. 先在完整播放器按一次重试，解码失败可到「本机播放音质」选择更低的可用档位。平台只返回试听或时长不符时，检查原平台能否播放完整版。独听可使用「切换音源」核对同录音的其他版本。一起听中要更换共有曲目时，用房间的点歌或投票。设备上的恢复只换本机音源。
5. 复测时记录起播实际耗时、解析尝试次数和媒体最终状态。持续失败应收在一个最终提示。仍只在某台设备失败时，用该设备、同一浏览器或 WebView 版本复现；真实平台会员与完整授权需要用户在官方入口确认后实播。

## 授权失效

1. 如果回到同频登录页，优先检查同频会话。若仍能进入房间，只能听到试听或某平台的曲目报错，则看该平台的登录与会员权限。
2. 查看同频请求的 401，与播放解析的 `AUDIO_UNAVAILABLE`、`FULL_AUDIO_REQUIRED`、`platformLogin` 区分。旧 SSE 的授权事件可与当前浏览器会话不一致，房间读与会话复核应以当前会话为准。`rejected` 是平台拒绝，`missing/incomplete` 是登录信息缺失，`attached` 只表示请求带上了授权信息。
3. 隔离环境分别测试房间 GET 返回 401、旧 SSE 会话被拒但当前会话仍有效、平台明确拒绝、公开完整音源仍可用。确认失权的设备停止，其他房间成员继续。
4. 同频会话到期后重新登录。平台拒绝时通过「我的 → 设置 → 音乐账号」打开官方授权，再用同一首歌和一首有权限的对照曲验证完整版进度。不要提交扫码图、Cookie、令牌、签名地址或房间口令。

## 版本或编解码不匹配

1. 记录 Web 首页资源文件名、Android APK 版本及「我的 → 检查更新」显示的网页修订、iOS 版本与构建号，再记录系统及 Chrome、WebView 或 iOS 版本。Android APK 和内置网页修订是两条版本线。
2. 同一账号用一首标准档完整曲和一首无损完整曲做对照。标准档正常且只有无损失败时看 `mediaErrorCode`、`source-recovery[action=decode]` 和重试后的实际音质。起播仍失败时应保存码流容器、编解码器和实际媒体时长，可用脱敏的自有样本复测。
3. 旧版继续使用既有房间接口。正式版只从已发布的 APK 或签名网页更新获取升级。升级或刷新后再以同一首曲、同一授权和相同网络复测。真实设备的解码和系统媒体键需要该设备确认。

## 单台或全房失联

1. 单台先看最近一次收到新鲜快照的时间、房间读取结果和设备前后台状态。全房同时中断时，用同窗的公网与服务器回环探针定位影响范围，再查服务状态和 SQLite 等待。对照同一房间与另一个房间、独听。SSE 的 `open` 或收到保活注释只表示连接存在，房间是否更新看带版本的新鲜快照。
2. 客户端 `rtt` 从请求发出到结果在客户端被处理，包含网络、排队和设备调度。服务端 JSON 的 `serverTime - serverReceivedAt` 是 API 入口至生成响应的时间。Nginx 请求时间还包括与客户端的传输，499 表示客户端先关闭。SQLite WAL 的落盘等待要在数据库 worker 上单独观察。约 56 秒的客户端失败样本不能归到服务器处理耗时。
3. 上线前只读核查曾见一次 WAL `fsync` 等待与同机回环延迟约 653 毫秒同窗，常态回环约 2–4 毫秒。原始断联是否由同一成因引起尚待同窗样本确认。候选沿用 SQLite 事务和持久性配置。
4. 读探针恢复后先获取新鲜快照，比较同曲同播放版本下的真实进度。若定位到服务端 I/O，先用复制的数据库复查事务、写入来源、等待时长、崩溃后恢复和多路请求延迟，再通过单独发布流程调整。线上排查使用下面的有界只读命令。

## 切歌不同步或本机声音暂停

1. 一起听页面顶部和完整播放器「更多」提供「仅暂停本机／跟回房间」。它保留房间原有播放意图。普通一起听播放键显示「共享播放／共享暂停」。跟随中，锁屏或浏览器媒体键沿用共享播放语义。明确暂停本机后，系统播放键可用来跟回；仍以房间当前播放或暂停为准。
2. 两台设备先比较当前曲、`revision`、`playbackVersion`、`startAt` 和 `transition`。房间播放已经启动时，刚进房的设备缓冲完成后加入当前时间线。开播或切歌时，服务端在第一台在线设备确认完整音频已就绪后排定共同起播点，其余设备稍后按同一首歌和房间进度跟上。若暂时无人就绪，房间会保留 8 秒准备上限。迟到的旧版本与重复事件不能恢复已过期的连接。跟回时先获取最新房间，再将本机对齐到新曲或新进度。
3. 按自然播完、两人投票、同曲 seek、晚加入、刷新重开分别复测。Web 可在本地夹具读取真实 `HTMLMediaElement.currentTime`；原生需要用 `AVPlayer.currentTime()` 采样。将同一曲、同一版本的时间对齐到共同采样时刻，记录 P95 和恢复 5 秒内的最大误差。
4. 在「房间播放记录」检查最近切走的曲，最多 15 首。用「加入队列」或「加入点歌池」复点后，检查该曲只出现一次。当前曲与已在队列／池中的曲不能重复加入。旧记录统一是近期播过，显示已有的歌曲信息。

## 有界取证命令

下列命令只打印时间、状态码和白名单字段。用实际故障的 UTC 窗口替换示例；跨 UTC 日期时对两份日志各执行一次。日志最多保留 48 小时。现场系统若设不同端口或路径，使用服务已有配置。不要复制整个诊断文件、请求头、查询串、进程环境或数据库。

**客户端事件，从一个 UTC 文件的至多 2,000 个最新批次抽取最多 60 条记录**

```sh
diag_dir='/path/to/diagnostics'
day='2026-11-27'
from='2026-11-27T16:20:00Z'
to='2026-11-27T16:28:00Z'
tail -n 2000 "$diag_dir/playback-diagnostics-$day.jsonl" |
  jq -c --arg from "$from" --arg to "$to" '
    ($from | fromdateiso8601) as $a | ($to | fromdateiso8601) as $b |
    . as $batch | .events[]? | select(.time >= $a*1000 and .time < $b*1000) |
    {receivedAt:$batch.receivedAt, surface:$batch.client.surface, time, type,
      media:{action:.data.action,code:.data.code,status:.data.status,stage:.data.resolveStage,
        authorization:.data.platformLogin,buffer:.data.bufferedAhead,position:.data.currentTime,
        expected:.data.expectedPosition,drift:.data.drift,version:.data.playbackVersion,
        revision:.data.revision,rtt:.data.rtt,serverWorkMs:.data.serverWorkMs,
        clockOffset:.data.clockOffset,clockTrusted:.data.clockTrusted,rate:.data.playbackRate,
        ready:.data.readyState,error:.data.mediaErrorCode}}' |
  head -n 60
```

**同一机器同一窗口的 HTTPS 与回环匿名探针，每个端点最多三次**

```sh
for probe in https://otisuki.xyz/music/ https://music-direct.otisuki.xyz/music/ http://127.0.0.1:4180/api/session; do
  for n in 1 2 3; do
    date -u '+%FT%TZ'
    curl -sS --max-time 4 -o /dev/null -w 'status=%{http_code} ttfb=%{time_starttransfer}s total=%{time_total}s\n' "$probe"
  done
done
```

**Linux 主机同窗服务和存储摘要，限制在 60 秒内**

```sh
svc='listentogether.service'
systemctl show "$svc" -p ActiveState -p MainPID -p ActiveEnterTimestamp -p NRestarts
journalctl -u "$svc" --since '2 minutes ago' -n 30 --no-pager -o json |
  jq -c '{time:.__REALTIME_TIMESTAMP,priority:.PRIORITY}'
timeout 12s iostat -dx 1 6 | head -n 50
main_pid="$(systemctl show "$svc" -p MainPID --value)"
test "$main_pid" -gt 0 && ps -T -p "$main_pid" -o tid,comm,wchan:32 | head -n 24
```

`iostat` 的等待是设备层统计，`wchan` 是线程瞬时等待。用同窗回环和 API 时长佐证，避免仅根据磁盘平均值推断某条请求。数据库完整性验证在隔离备份上运行，先核对路径确属复制件，在 Linux 可用 `timeout 8s sqlite3 -readonly "$fixture_db" 'PRAGMA quick_check(1);' | head -n 2`。

**在 Mac 跑同一组隔离夹具**

```sh
cd /Users/otixyzowo/Documents/ListenTogether/web/work/stability-listening
node scripts/verify-playback-recovery.mjs ../stability-listening-baseline
node scripts/verify-playback-recovery.mjs
```

脚本为每次运行创建临时 SQLite、回环 HTTP、合成 WAV 和 Chrome 浏览器会话。通过 `TONGPIN_CHROME` 指定 Chrome 路径。测试失败时只保存脱敏结果。真实手机切网、系统后台限频、账号授权与平台 CDN 实播需要设备或账号本人操作。

更多事件字段见[播放器诊断日志](playback-diagnostics.md)。
