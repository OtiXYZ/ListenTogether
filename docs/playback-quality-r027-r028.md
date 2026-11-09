# 体验优先及网易云普通音源 R027–R028

2026-11-07，/Users/otixyzowo/Documents/ListenTogether。

## 当前方案

用户已明确不再追求最低占用，优先响应、多人同步、最高可用音质和可靠保存。现行SQLite Worker/内存在线状态/合并SSE并非功能降级：仍WAL/FULL、事务提交后才确认，操作立即广播，1秒周期仅兜底。未发现当前几人场景需要恢复旧心跳写盘或增加无界并发的依据。I/O指示器已随R026a移除。

R027修复QQ自动/无损档跳过320k的问题，最长链F000→M800→M500→C400，总请求最多5（元数据+4候选），14秒总期限不变。标准档最多3、高品质最多4；取消、已广告的文件尺寸/同歌/同文件、无试听、权限及CDN校验未放松。测试438/438；本轮不宣称QQ无会员已能听付费曲或无损。

## 网易云修复依据与边界

[Enhanced固定版本fee说明](https://github.com/NeteaseCloudMusicApiEnhanced/api-enhanced/blob/984cc021b8598cf94c22134f32a8426887fb2de7/public/docs/home.md#L2158-L2163)和[YesPlayMusic权限实现](https://github.com/qier222/YesPlayMusic/blob/5d5fa23b7429c82a9932bbc2c9f6036403c5757b/src/utils/common.js#L86-L118)支持fee8可提供普通免费播放；维护者字段整理不是网易云公开合同，仍以正常平台音源和实际客户端可用性为准。

R028仅将独立匿名详情的数字fee0/8作为官方outer/url的client-check候选。增强接口404默认fee0不是许可证明；同ID、真实数值曲长±3秒、禁止已见trial/no-lossy/原有quality限制继续保留，fee1/4/未知/字符串fee拒绝。候选quality=null、TTL未知，实际新媒体完整时长与无错误通过后才full。不代理或转码，不变更Cookie归属，不把MP3重编码/标签当无损。439/439测试与check/diff通过。

## 真实取源与解码

同一1991191322《熱異常 (feat. 足立レイ)》：

- 当前生产叶原grant只在服务器内存校验，官方账号Xenithoxetine有效；授权音源payed1，Range206/fLaC，24bit/48kHz/2ch/11519999 samples=239.999979秒。原Cookie/私钥/签名URL未导出。
- 两边匿名请求无Cookie：cloud增强接口404无URL，detail song fee8但privilege st-100/pl0，outer跳HTML；Mac detail st0/pl320000/noCopyrightRcmd null，outer正常302→官方CDN206，MP3 128kbps/48kHz、Info10001帧≈240.024秒。字段上下文不同，不能把云端匿名st负值当本机普通源的全局禁令，也不能由-100唯一推断地区或账号原因。没有伪造地区/IP。
- 独立真实云端后端跑R028代码/内存库，唯一QA用户“音源检查”，无音乐账号服务/无NetEase Cookie；从真实搜索选择原版，Mac Edge原生audio取得完整239.999979秒，0.174→45.521秒、中段128.335秒、暂停/刷新128.523秒、尾段216.258秒继续至native ended=true，均readyState4/无错误。
- 390px同机视口重新起播0.208→69.908秒，无横向溢出，单audio。不是物理手机/锁屏/跨设备声学测试。浏览器可能按自身跨站Cookie策略发请求，本轮未审计它；独立Node HTTP明确不带Cookie也取到了同完整普通MP3，所以不依赖生产grant。

证据：output/netease-source-r028-native-proof.json、qa-playing.png、mobile-playing.png；同曲授权/匿名文件及详情对照在output/netease-r027-*.json。公开源参数不给浏览器完整格式信息时UI仍“音质未确认”，不从这一个样本推断其它外链音质。

## 发布

R028正式 https://otisuki.xyz/music/ ，包SHA256 4e2d1688f5c0d68d881537cf899ae2208bc9f9d03ef24d4d936319d730a90ef2，52文件hash一致，service active；前端app.2c44c91c856f6d25.js（QQ修复），R027回滚保留。升级前后room1/library6/playlists6逐行、全部加密账号/key/env/路由保留。公网无缓存/文件hash正确、未登录resolve401、源码及旧I/O组件404。

正式Edge刷新后原曲仍FLAC无损/readyState4/暂停239.999979/无错误，无I/O条，两句footer删除保留；没有生产点歌/播放/显式seek或改账号。回执在output/selfhost/netease-r028-{upgraded,preservation}.json，公网与浏览器proof在output。

当前只补齐普通免费版本回退，不宣称免授权VIP或手机会员无损已完成；独立扫码与同名跨设备授权范围仍待后续。

收尾已退出并关闭隔离QA页、停止仅本轮Node进程、移除QA代码目录/SSH转发/控制连接/本地私有临时目录。未开启防休眠；生产网页保留暂停，未复用或分享音乐授权。
