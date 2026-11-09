# VIP / 无损阶段 R020：正常授权适配已上线，真实会员验收待续

2026-11-06。用户已确认R019两平台普通播放可用，现明确开始QQ与网易云的VIP完整播放与无损阶段。是否登录是手段，不能以登录成功、免费MP3或质量按钮替代实际目标。

## 当前证据

- 正式R019的只读vault inventory：QQ1、网易云0。内存核验QQ grant匹配近期活跃房间会话；未导出Cookie或修改绑定。
- 当前QQ授权的正常官方profile对照：授权code0、同身份匿名1000，证明登录有效。
- 当前同一QQ授权的会员接口HTTP200/code0/req0，但identity vip/HugeVip/yearflag/HugeYearFlag及top svip/star/ystar均0。这里只能说这份授权未被该接口确认常规会员，不能否认用户其他账号或其他权益。
- 同一grant请求QQ《晴天》0039MnYb0qxYhV、《稻香》003aAYrm3GE0Ac，正常F000精确文件均104003/purl空；共1次会员、两曲各metadata+F000，5请求。当前Edge客户端正常官方JSONP下《晴天》同样AUDIO_UNAVAILABLE，无FLAC或native媒体，不把客户端路径写成会员已可用。
- 网易云PC新provider在Mac与真实服务器分别取码并poll waiting（各2请求），没有人工确认或MUSIC_U。真实Edge隔离网页显示二维码/等待扫码，未加载旧设备SDK，取消后恢复未连接；这不是授权或会员成功。

## 本轮实现

1. `server/netease-pc-login.js`：固定interfacepc官方EAPI，key/check配对type3，正常API请求编码；不增加伪IP/设备证明。private key与Cookie仅服务器持有，180秒期限，14秒单请求、响应256KiB、取消及迟到清理。803且实际平台Set-Cookie MUSIC_U才接受；account查询尽力补身份，显式未登录拒绝，暂时网络错误不抹掉已完成授权。8821保留真实官方验证链接，不伪造Web captcha proof。
2. `MusicAccountService`默认使用PC provider，服务端返回requiresBrowserContext capability；前端仅明确false才跳过SDK，缺字段保留旧兼容，重开重读，PC验证须在官方页人工进行。保留 `NETEASE_LOGIN_TRANSPORT=web` 运维回退选项；不会把登录QR当已连接。
3. QQ本机公开resolver增加quality：auto/lossless/hires尝试F000→M500→C400，high为M800→M500→C400，standard沿用旧路。最多metadata+3候选/14秒；保留免费/权限、试听、歌曲/文件/CDN严格检查，不引入mflac解密、其他人会员或第三方解锁源。RoomClient传递偏好，按实际返回编码显示降档。平台正常拒绝仍报错或普通回退，不能制造会员权限。
4. 修复Hi-Res前后端判定不一致（已确认有界参数，位深/采样率任一超过现有基准）及AAC96低于标准档却未标降档的bug。未知参数不标已确认Hi-Res。
5. 目标prompt已改为当前VIP/实际无损阶段；普通可播仍必须保留，30%额度收尾规则保留。旧“VIP后置”交接为历史。

## 验证与部署

- 最终372/372 npm test、npm run check、新模块语法与diff检查通过。新增正常PC协议、Cookie/状态/取消/截止、前端能力/人工验证、QQ FLAC/M800/降档与RoomClient偏好回归。
- Edge真实QQ Calc.0039VeB74OSLfg请求lossless后仍降为完整MP3 128k，duration237.075737、readyState4/无错误，native0.116536→44.086896秒。此为普通回退回归，明确不是无损或VIP验收。
- 正式网页已刷新app.1e8ec27d3bc869fc.js；原网易云《共感覚おばけ》仍native duration203.146667、暂停203秒、readyState4、无错误，未更换当前曲或队列。
- 已上线listentogether-20261106-vip-r020，SHA256 6e5c952ed3649d1ae5a1bffb2d3878ee932ad8323fc5354d47e8f9ae9e9f6b4e。48运行文件与manifest hash一致，service active。公网HTML/bundle no-store/hash一致，未登录账号401、服务端源码404；R019保留回滚。
- 升级前后room1/user_library6/user_playlists6逐行不变，vault/key/env字节相同，受保护路由配置不变。用户期间导入的歌单已在新备份中保留，未恢复旧4歌单快照。没有音频中转/转码或新增运行依赖；本轮未做新CPU/流量基准，不沿用旧数值冒充当前测量。

## 尚需真实授权及验收

网易云需在正式网站新PC二维码由本人App确认，随后查看是否真实803/MUSIC_U，再尝试同身份VIP与FLAC。旧Web8821不能推导新PC路线必然成功，也不能只凭waiting就宣布修复。

QQ需核对网页已连接的账号是否会员所在账号；当前grant有效但常规会员未确认，不应无新证据反复重扫同账号。若同账号确有会员而官方网页可播FLAC，下一步做同一设备正常登录、实际权益与同F000签发对照，不把native身份字段套到Web会话，不导出服务器grant到前端。

之后两平台各两首会员曲，实际文件/编码参数、完整时长、原生起播、中尾段、刷新、自然结束及两会话同步单独验收。当前尚无任何新的商业曲FLAC文件或VIP完整音频；接口声明、文件头/STREAMINFO和浏览器解码须分开记录。物理手机/Safari/锁屏/声学输出仍未验。

证据：output/vip-r020-*.json、output/vip-r020-tests.log、output/selfhost/*vip-r020*.json。临时本机4210/4211测试、SSH和独立防休眠收尾关闭；正式二维码后续由网页继续正常轮询，不依赖SSH。

源码依据：[Enhanced QR key](https://github.com/NeteaseCloudMusicApiEnhanced/api-enhanced/blob/984cc021b8598cf94c22134f32a8426887fb2de7/module/login_qr_key.js)、[QR check](https://github.com/NeteaseCloudMusicApiEnhanced/api-enhanced/blob/984cc021b8598cf94c22134f32a8426887fb2de7/module/login_qr_check.js)、[EAPI](https://github.com/NeteaseCloudMusicApiEnhanced/api-enhanced/blob/984cc021b8598cf94c22134f32a8426887fb2de7/util/crypto.js)、[QQ普通文件](https://github.com/L-1124/QQMusicApi/blob/27861e51432ea6b6e88dc35c4e8c8e239c0339e8/qqmusic_api/modules/song.py#L311)、[QQ VIP](https://github.com/L-1124/QQMusicApi/blob/27861e51432ea6b6e88dc35c4e8c8e239c0339e8/qqmusic_api/modules/user.py#L71)。参考协议事实，不盲跑维护库或采用其未验证解锁分支。
