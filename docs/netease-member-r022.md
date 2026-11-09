# 网易云现有会员完整播放与无损 R022

更新时间：2026-11-07 00:02（授权与发布在11月6日晚），项目 /Users/otixyzowo/Documents/ListenTogether。

用户手动加载已获授权的 R021 连接器后，正常确认读取本人 MUSIC_U、加密发往自有 otisuki.xyz/music，官方账号校验成功。当前正式 Edge 的叶原会话连接 Xenithoxetine；原始 Cookie、服务器私钥未导出或写入本证据。授权仍按 sid 隔离，不按用户名共享。

## 真实根因与最小修复

1. 两首真实会员曲的官方 GET 和 PC EAPI 均返回 fee=1、payed=1、freeTrialInfo=null、type=flac，但 encodeType=mp3。原判定优先 encodeType 导致误标；现在优先实际文件 type，反向冲突 type=mp3 仍不能标无损。权限/试听规则未放宽，EAPI 对照不进入新的生产播放路径。
2. 官方签发的 m704/m804 旧 CDN 地址在原 HTTP 和 HTTPS 均 403，正式浏览器同样加载失败。采用 [SPlayer 固定源码的 Web 兼容映射](https://github.com/SPlayer-Dev/SPlayer/blob/40d9ec606cc1e323c964ffea7bf0ab02f137e93b/src/core/player/SongManager.ts#L227)：仅 m704→m701、m804→m801、HTTPS，签名 path/query 原样保留。仍先做原域名/协议/端口/凭据校验，不猜其它 CDN，不附加音乐 Cookie 给音频 CDN，不改变用户权益。

## 文件与浏览器证据分开记录

| 网易云曲目 | 平台声明 | 实际 Range / STREAMINFO | 正式 Edge |
| --- | --- | --- | --- |
| 287398 我不难过，孙燕姿，未完成 | 全长320400ms，lossless，901303bps，44100Hz | 206，fLaC，16bit/44100Hz/2ch，14129640 samples=320.4秒，36097193B | readyState4，完整duration320.4，native0.181→23.850秒；中段160秒/尾段302.665秒正常，暂停166.404，刷新166.438仍暂停，再点击继续；队列衔接下一首成功 |
| 167691 天龙八部之宿敌，许嵩 | 全长263340ms，lossless，1546095bps，44100Hz | 206，fLaC，24bit/44100Hz/2ch，11613312 samples=263.340408秒，50893686B | 自动接续后native35.032秒、paused=false、readyState4、error=null，完整duration263.340408；中段181.775秒、暂停182.03秒，刷新182.068仍暂停；尾段237.156→房间声明263秒停止，native ended=false；390×844同一电脑viewport重新起播0.086→36.920秒，单audio，无横向溢出，最后暂停并恢复默认尺寸 |

有界服务端文件诊断每首只读前64KiB，线上音乐仍由客户端 HTMLAudioElement 直连；没有音频代理、整首下载到服务器或转码。CDN错误地给FLAC标audio/mpeg，因此以文件签名/STREAMINFO及实际浏览器解码为准，不能仅凭Content-Type、后缀、会员连接或按钮判完成。平台未返回位深时UI不补造24bit；上表位深来自独立文件验证。

同出口匿名对照两曲均404/无URL；当前会员auto正常依次请求jymaster、hires、lossless，平台均仅签发lossless FLAC，没有伪称192k母带。分层参数见output/netease-member-r022-resolution-proof.json。

第一首最后经进度条PageUp跳到房间声明320秒后进入下一首；不宣称自然native ended，歌曲文件本身为320.4秒。第二首从237秒尾段播放，房间按声明263秒停止，native ended=false，文件实际263.340408秒。物理手机、Safari、锁屏与声学输出未验。当前电脑授权不会自动给手机/新会话；QQ无会员，仍保留正常可播放回退，不声明QQ会员或无损成功。

## 发布与保留

- 正式 https://otisuki.xyz/music/ ：listentogether-20261106-ne-r022。
- 包SHA256 062bac592c9601306db6df136a68be91a0c08795e248cdcfbd33f0fe626ec0cb，51运行文件hash一致，service active；前端未改，仍app.f885db0d7c4a26e8.js。
- R021代码可回滚，升级前SQLite与音乐账号目录私有备份在服务器，不导出。room1/library6/playlists6逐行、账号全部加密文件/key/env与路由配置保留。正式验收正常点入这两首与play/seek/暂停是独立UI操作，不回写旧快照。
- 427/427测试、npm run check、模块语法/diff检查通过；独立只读审查两处修复无阻塞。新增回归只覆盖真实格式矛盾、反向冲突、两个精确host/签名保持与伪域/异常端口拒绝。
- 公网HTML/bundle no-store/hash一致，未登录账号与resolve401，源码/私钥404。初次本机独立Python缺CA库，改用系统可信CA证书验证后完成，无禁用TLS校验。
- 脱敏文件证据output/netease-member-r022-file-proof.json；浏览器output/netease-member-r022-native-proof.json；公网output/netease-member-r022-public-proof.json；测试output/netease-member-r022-tests.log；升级/数据保留output/selfhost/netease-member-r022-{upgraded,preservation}.json。
- 本轮已结束自己的SSH、临时诊断与caffeinate，恢复默认视口并确认正式音频在37.226秒暂停/readyState4/error=null；保留正式服务、有效音乐账号。运行成本无新依赖/服务，无整曲服务器流量；本轮未做CPU/流量基准，不沿用历史测量。

2026-11-07收尾：真实可观察周额度剩38%，短时窗口未提供；未使用重置券、付费API或购买额度。全局电源配置未改。手机独立授权/真机验收留待下一步，当前不要求用户重新扫码。
