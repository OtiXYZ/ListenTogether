# 播放器诊断日志

网页和 Android WebView 在本地收集播放器事件，每 15 分钟尝试上传一批。单批最多 64 条事件、32,768 字节 JSON。每个页面会话和批次使用独立 UUID，重试沿用原批次 ID。上传需要当前房间登录态，并通过现有的同源 JSON 请求校验。

## 内容与隐私

每条 JSONL 记录对应一批事件。服务器添加 `receivedAt`、`user` 和截断为前 16 个字符的 `sessionTag`，保留客户端的 `clientId`、`batchId`、`client.surface` 和 `events`。`surface` 只能为 `web` 或 `android`。事件包含非负整数 `id`、毫秒时间戳 `time`、固定枚举 `type` 和扁平 `data`。

允许的事件类型如下。

- 会话与请求包括 `session-start`、`sse-open`、`sse-error`、`sse-session-error`、`http-result`、`room-state`。
- 媒体事件包括 `media-pause`、`media-waiting`、`media-stalled`、`media-playing`、`media-canplay`、`media-seeking`、`media-seeked`、`media-ended`、`media-error`。
- 播放与页面事件包括 `playback-stall`、`visibility`、`source-load`、`room-sync`、`source-recovery`、`drift-correction`、`user-action`。

排查曲中暂停时，先看同一曲目和播放版本的 `user-action`。`web-media-pause`、`web-media-stop`、`web-media-play` 标记浏览器媒体会话入口。`android-media-pause` 和 `android-media-play` 标记 Android 桥接入口。接着看本机暂停、房间操作及 `media-pause` 的顺序。入口记录只能说明系统向页面送达了该命令，不能区分耳机按键、锁屏控制、其他应用或系统策略。只记录固定动作名和已有状态字段。

如果 `media-playing` 后很快出现 `media-error`，先核对设备进度和可用缓冲。媒体错误码 3 也可能来自输出端。仅当浏览器明确报告 `AUDIO_RENDERER_ERROR` 时，播放器才把它记为 `MEDIA_OUTPUT_FAILED`，不收集原始错误文本。满足本机正在收听、房间在线及完整音源等条件时，可用本曲的单次自动重试重新打开输出，沿用原音质请求与授权检查。`source-recovery` 的 `output` 表示开始尝试，`restored` 只表示媒体已就绪，仍要核对后续播放位置是否持续推进。9 秒内未就绪会报告 `OUTPUT_RECOVERY_TIMEOUT`，不会因此向房间发暂停或切歌。

`data` 允许的字段如下。

| 类型 | 字段与限制 |
| --- | --- |
| 有限数值 | `currentTime`、`expectedPosition`、`drift`、`bufferedAhead`、`readyState`、`networkState`、`playbackRate`、`revision`、`playbackVersion`、`startAt`、`duration`、`rtt`、`status`、`mediaErrorCode` |
| 布尔值 | `paused`、`playing`、`connected`、`hidden`、`shared` |
| 歌曲 ID | `trackId`，格式为 `netease:`、`qq:` 或 `bilibili:` 后接 1–80 个字母、数字、下划线或短横线 |
| 短代码 | `code`、`action`，1–64 个字母、数字、下划线、点或短横线 |
| 主机名 | `sourceHost`，只接受纯主机名 |
| 音源解析阶段 | `resolveStage`，歌曲资料 `track-details`、音频格式 `audio-format` 或播放地址 `audio-url` |
| 平台登录信息 | `platformLogin`，已随请求提供 `attached`、缺少部分信息 `incomplete`、未提供 `missing` 或经平台登录检查拒绝 `rejected` |
| 请求音质 | `requestedQuality`，`auto`、`standard`、`high`、`lossless` 或 `hires` |
| 未采用的音源 | `sourceKind`，试听 `preview` 或完整播放权限待确认 `unknown` |

QQ 音源解析失败时，`attached` 表示本次请求带有格式齐备的 QQ 音乐登录信息。会员权益需由音乐平台另行核验。

「我的 → Bug 反馈」通过 `POST /api/client-diagnostics/feedback` 提交 `context`、`events` 和可选的 `failure`。三端的故障快照都可以包含上述字段。每个同频账号每两分钟可提交一次。

服务端会剥离未知字段，已知字段类型或格式错误时拒绝整批。Cookie、Bearer/token、私钥、完整音频地址及签名查询参数、错误消息等自由文本没有可写入字段。日志中只保存截断的会话标识。

## 保存位置与删除周期

本地 Node 服务将日志保存到数据库所在目录下的 `diagnostics` 子目录。目录权限为 `0700`，JSONL 文件权限为 `0600`。文件名使用 UTC 日期，例如 `playback-diagnostics-2026-11-09.jsonl`。目录由服务端私有管理。

诊断日志保留 48 小时，以服务器接收时间为准。服务启动及每小时清理过期记录，整日过期文件会直接删除，48 小时边界日期文件会移除其中的过期记录。清理也会删除上次中断留下的压缩临时文件，仅处理自有命名格式的文件。单日文件上限为 10 MiB，达到上限后该日的新批次返回 `503`。写入使用独立异步文件队列，最多积压 128 次写入，关闭服务时会等待已入队任务完成。

业务备份应排除整个诊断目录，避免产生超出 48 小时策略的归档副本。历史备份中的诊断副本由管理员按同一期限移除。备份命令及范围见[独立数据备份与升级](self-hosting.md#独立数据备份与升级)。

未配置本地日志 sink 的 Worker 环境返回 `503`。上述磁盘保留周期适用于本地 Node 日志 sink。会话鉴权缓存的 48 小时有效期独立于诊断日志保留周期。

## 会话鉴权缓存

当前登录沿用 HttpOnly Cookie 中的随机 session token，数据库保存其 SHA-256 摘要。本地 Node 入口使用进程内鉴权缓存，TTL 为 48 小时，并以持久会话的到期时间为上限。缓存保存允许身份名单和会话查询结果，容量最多 4,096 条，并合并同一键的在途查询。未知 token 和数据库查询失败不会作为有效会话缓存。

SQLite worker 在写操作排队及成功完成时更新缓存版本，`first()`、`all()` 执行的 `RETURNING` 写语句也会触发失效。登出、注册、改名、名单记录修改以及通过该数据库适配器进行的管理写入都会使缓存失效，旧的在途读取不能重新填入过期授权。显式配置的允许名单也参与缓存键，配置变化会重新读取。每次请求还会用一次轻量 `PRAGMA data_version` 检查其他 SQLite 连接的提交，版本变化时立即失效缓存。稳定房间快照共 3 次数据库调用，分别用于版本、成员和房间状态。

缓存按 Node 进程独立，重启后重新加载。其他 SQLite 连接删除或修改会话后，下一次请求的版本检查会使旧缓存失效，无需重启。排队操作及耗时上游请求结束后的再次鉴权也会重新检查版本。其他数据库适配器可注入 `SESSION_CACHE`，默认路径继续直接查询持久会话。

## 查阅日志

将下面的路径替换为当前数据库所在目录。

```sh
diagnostics_dir='/path/to/database-directory/diagnostics'
ls -lh "$diagnostics_dir"
tail -n 20 "$diagnostics_dir"/playback-diagnostics-"$(date -u +%F)".jsonl
```

安装了 `jq` 时，可以展开事件并定位卡顿。

```sh
jq -c '{receivedAt,user,sessionTag,clientId,batchId,events:[.events[] | select(.type == "playback-stall" or .type == "media-error" or .type == "sse-error")] } | select(.events | length > 0)' "$diagnostics_dir"/playback-diagnostics-*.jsonl
```

## 接口结果与重试

`POST /api/diagnostics` 成功返回 `{ "accepted": 事件数 }`。同一登录会话、客户端 ID 和批次 ID 的成功重试返回相同事件数并附加 `"duplicate": true`。并发的相同批次共用一次写入。失败批次可重试，写入成功后才登记为已接收。

去重记录最多保留 24 小时，且受登录会话过期时间和 16,384 条记录容量约束。每个登录会话每分钟最多接收 6 个新批次，每个进程每分钟最多 600 个新批次。限流状态最多保存 4,096 个活跃会话。去重成功的重试无需消耗新批次配额，写入失败的尝试仍计入配额。

- `400` 表示格式、大小或字段验证失败。
- `429` 表示配额或容量不足，`Retry-After` 为 60 秒。
- `503` 表示日志 sink 未配置、磁盘不可写、当天文件已满或队列已满。

多进程部署的限流和去重状态各自独立。本地日志目录应由单个 Node 进程拥有。

## 首次使用与撤回

Android 首次启动会先呈现本地连接页面，再等待用户选择协议。该页面能被现有 1.2.0 APK 的就绪脚本识别，协议确认仍控制后续房间请求和诊断启动。

手机版可以在「我的 → 关于」查看说明，在同一页底部撤回同意。桌面版的两个入口位于左下角账号菜单。撤回会停止播放器、连接和诊断上传，清除本机同意标记并退出。

按显示现象排查、采集有界脱敏样本或本机复现，见[同频播放排查指南](playback-troubleshooting.zh-CN.md)。
