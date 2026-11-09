# 当前 QQ Calc. 无法播放：R018 / R019

2026-11-06，项目 `/Users/otixyzowo/Documents/ListenTogether`，正式入口 `https://otisuki.xyz/music/`。

用户再次报告无法播放。本轮以正式会话当前选中的 QQ `0039VeB74OSLfg`《Calc.》（ジミーサムP / 初音未来，MOER feat.初音ミク-2nd anniversary-）验收，不再以此前其他免费示例替代现场问题。

## 确认的原因

1. QQ 的响应同时带 `songmid` 与不同的 `mid`。旧解析器要求两者都等于歌曲 ID，拒绝了正确音源。`songmid` 为显式歌曲身份，仅当它缺省时才使用 `mid`；文件仍必须对应官方元数据的 `media_mid` 和精确文件名。云端对照进一步确认该响应的次级 `mid` 等于 `file.media_mid`。
2. R017 等待原生 `audio.play()` 后再启动共享房间，但 250ms 同步定时器仍看到暂停状态，调用 `pause()` 取消正在缓冲的启动。新增最多 10 秒的启动保护，覆盖原生起播及房间 HTTP 确认；切歌、退出、断线、重载、错误、超时均取消，不能让迟到启动复活或暂停其他听众。
3. R018 修复前两项后，正式源仍失败。实际服务器上，当前授权及匿名 M500/C400 都返回 `104003` / 空 purl；同歌元数据正常。新旧官方 vkey 接口的匿名云端对照也均失败。同一时期 Mac 匿名得到有效地址，Edge 官方 JSONP 可取得对应元数据和音源。不能将此次出口差异简单归为会员不足，也未证明平台内部的具体拒绝原因。

## R019 的实际改动

`RoomClient.resolveTrack()` 保留先经过正式 API 的鉴权和已知曲目检查。只有当前同一首规范 QQ 歌曲在服务器返回 HTTP422 / `AUDIO_UNAVAILABLE` 时，才由本机向固定 QQ 官方接口请求匿名普通音源。401、403、404、其他错误及已取消请求均不走该路径。

`qq-public-source.js` 通过官方 JSONP 请求同一歌曲的元数据，然后尝试 M500 MP3 128 kbps / C400 AAC 96 kbps，整段最多3请求、14秒。严格核对免费播放标记、歌曲身份、`media_mid`、文件名、官方 HTTPS CDN、结果码和试听/权限标记；未知权限、试听、替代曲及猜测 CDN 均不接受。实际文件与降级说明保留。

不会读取或下发服务器音乐授权、房间 SID 或账号存储。经典 JSONP 请求仍受浏览器本身的第三方 Cookie 策略影响；不能承诺浏览器绝不发送它已有的 QQ 站点 Cookie。音频始终由客户端直连 QQ CDN，不下载到服务器、不转码、不增加运行依赖。

整段解析有独立取消控制器，覆盖服务器响应后继续的 JSONP；退出、切歌、断线、重载和调用方取消清理 DOM/callback，迟到结果不会覆盖当前歌曲。

## 已验证

- 最终 **342/342 npm test**、`npm run check`、新模块语法和 diff 空白检查通过。新增真实 RoomClient + AudioPlayer 启动竞态整合17项，设备回退15项，QQ公开源/传输边界10项；QQ身份回归另有2项。
- 隔离内存房间强制模拟已复现的服务器拒绝，音源由真实 Edge 直接请求 QQ，房间 play 回应刻意延迟850ms。同一 QQ Calc. 原生音频 `readyState=4`、`paused=false`、`muted=false`、无错误，0.232943→16.191769秒持续推进；实际时长237.075737秒、MP3 128k，JSONP节点清理为0。暂停在30.536秒，刷新重新解析并恢复同一位置，随后起播成功。此处只模拟服务端拒绝/延迟，不模拟音源或原生媒体成功。
- 正式 R019 既有用户会话、当前 QQ Calc. 未换曲，刷新取得完整音源；实际点击播放后原生时间 **0.213882→43.234502→68.990680秒**，持续 `readyState=4`、`paused=false`、`muted=false`、无错误，真实时长237.075737秒、MP3 128k。390×844视口依然单一 audio、页面宽390/滚动宽390；切换到完整播放器及恢复桌面尺寸不中断。
- 未验证物理手机、Safari、锁屏、真实扬声器声学输出或任意QQ/VIP曲覆盖。没有把视口模拟、账号连接或歌词进度当这些项目的验收。普通网易云播放路径保留，R017既有实际播放结果为历史，本轮未声称重新实播网易云。

## 部署与保留

已上线 `listentogether-20261106-play-r019`，包 SHA256 `4268406dbb48bc7c4f666259f5e00da01a58df98eaa68b1b6b7967029e2be18e`，前端 `app.58646f9758173f72.js`。正式 service active，47个运行文件与manifest hash一致，公网HTML与bundle无缓存且hash一致，未登录解析401、私有vault/服务端源码404。R018和R017代码及私有备份保留回滚。

升级后、实际播放验收前，room=1/library=6/playlists=4逐行不变；账号/key/env字节相同，受保护路由配置不变。之后正式播放按钮为正常共享播放操作，当前歌曲和队列未替换，不回写旧快照覆盖它。

5.012秒短样本：R018（1浏览器、源失败）CPU0.237%、cgroup MemoryCurrent39,780,352字节；R019（1浏览器、同曲实际播放）CPU2.184%、MemoryCurrent32,661,504字节。负载和进程阶段不同，不作为优化基准；音频出站流量未计量，产品没有音频中转。

证据：`output/play-r019-live-observations.json`、`qq-calc-cloud-r018.json`、`play-r019-tests.log`、`output/selfhost/*play-r019*.json`。截图 `play-r019-live-mobile.png` 和 `play-r019-live-desktop.png` 为正式站，`play-r019-qq-device-qa.png` 为隔离房间。目标prompt已增加“用户当前失败歌曲/真实会话”验收要求。VIP与无损仍后置，不继续自动研究。
