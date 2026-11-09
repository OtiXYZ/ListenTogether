# 网易云第三方播放器实际播放路线研究

- 项目：`/Users/otixyzowo/Documents/ListenTogether/web`
- 核验日期：2026-11-06（Asia/Shanghai）
- 范围：先读两个播放器、10个GitHub来源请求，再因具体xeapi差异追加8个，之后获准就官方公开外链做4个有界来源请求，共22个（第三阶段含1次搜索及仓库元数据/提交/源码3次）；未安装或运行外部项目，未执行平台登录/音源请求、二维码、凭据读取、解锁站请求或产品改动。未访问此前被浏览器安全策略拒绝的网易云首页/风险页。
- **结论范围**：找到具体正常播放传输差异和后续可验证假设；没有取得网易云MUSIC_U，没有证明四首会员目标完整或无损可播。免费曲、试听和播放器自身的“支持无损”枚举不能代替VIP验收。

## 来源版本、维护和许可

| 项目 | 本次实际元数据 | 固定源码 |
| --- | --- | --- |
| SPlayer | 原`imsyy/SPlayer`重定向到`SPlayer-Dev/SPlayer`；已归档，disabled=false；最近推送2026-06-10；GitHub识别许可证AGPL-3.0 | `40d9ec606cc1e323c964ffea7bf0ab02f137e93b`，dev树完整未截断 |
| YesPlayMusic | 未归档，disabled=false；最近推送2026-10-10；GitHub识别许可证MIT | `5d5fa23b7429c82a9932bbc2c9f6036403c5757b`，master树完整未截断 |

维护/许可元数据来自 [SPlayer仓库API](https://api.github.com/repos/imsyy/SPlayer)、[YesPlayMusic仓库API](https://api.github.com/repos/qier222/YesPlayMusic)，只代表核验时点。最近推送不等于每个登录协议都在当天实测有效。此次只提取协议事实和比较，没有复制播放器实现代码或把其运行时加入本项目。

## SPlayer：正常音源与解锁分开，实际调用Enhanced后端

实际读取的文件：

- [src/api/login.ts](https://github.com/SPlayer-Dev/SPlayer/blob/40d9ec606cc1e323c964ffea7bf0ab02f137e93b/src/api/login.ts)
- [src/api/song.ts](https://github.com/SPlayer-Dev/SPlayer/blob/40d9ec606cc1e323c964ffea7bf0ab02f137e93b/src/api/song.ts)
- [electron/server/netease/index.ts](https://github.com/SPlayer-Dev/SPlayer/blob/40d9ec606cc1e323c964ffea7bf0ab02f137e93b/electron/server/netease/index.ts)

`qrKey`、`qrCreate`、`checkQr`（login.ts 3–37行）分别调用后端`/login/qr/key`、`/login/qr/create`、`/login/qr/check`，带key/qrimg及timestamp；三者都显式`noCookie:true`。这只是取码/轮询隔离，不是拥有会员的匿名登录。手机号验证码路径需要人类收码，不符合本轮无人值守条件。`getLoginState`（79–87行）与`refreshLogin`（89–97行）调用`/login/status`和`/login/refresh`，没有凭空取得会员授权的代码证据。

`songUrl`（song.ts 28–63行）正常路径为`/song/url/v1`，参数`id,level,timestamp`；档位包括standard/higher/exhigh/lossless/hires/jyeffect/sky/jymaster。杜比单独走旧`/song/url`并带`br=999000,immerseType=c51`。这些只是请求档位，不能证明平台实际返回FLAC、实际位深、采样率或完整权限；本项目应继续按返回与浏览器结果标注。

`unlockSongUrl`（65–79行）是另一个`/api/unblock`入口。此次没有核实其各源的歌曲版本、完整性或内容授权，因此**不采用它作为会员无损替代**，也没有访问该类服务或向其提交Cookie。

Electron后端`dynamicHandler`（index.ts 25–76行）才是真实服务入口：7行导入`@neteasecloudmusicapienhanced/api`，49–57行等待`ensureNcmConfig()`（注释说明xeapi公钥等配置就绪），然后调用对应函数，传入query/body和`cookie:req.cookies`。因此“播放器能播放”并不意味着其前端绕开登录，而是库负责官方请求承载和会话。

**与本项目的明确差异**：本项目`server/music-providers.js`直接GET官方`/api/song/enhance/player/url/v1`，而SPlayer前端调用代理路由，后端还准备Enhanced所需的配置。此次没有读取其`ncm-config.ts`或Enhanced底层song_url_v1模块，不能只凭`xeapi`注释猜加密、设备或官方端点；这是下一阶段应追踪的具体源码入口。

## YesPlayMusic：已有MUSIC_U与旧码率接口，Web带有不能照搬的IP选项

实际读取的文件：

- [src/api/auth.js](https://github.com/qier222/YesPlayMusic/blob/5d5fa23b7429c82a9932bbc2c9f6036403c5757b/src/api/auth.js)
- [src/api/track.js](https://github.com/qier222/YesPlayMusic/blob/5d5fa23b7429c82a9932bbc2c9f6036403c5757b/src/api/track.js)
- [src/utils/request.js](https://github.com/qier222/YesPlayMusic/blob/5d5fa23b7429c82a9932bbc2c9f6036403c5757b/src/utils/request.js)

`loginQrCodeKey/Create/Check`（auth.js 44–87行）同样走`/login/qr/*`代理路由、key和timestamp；注释只列800/801/802/803并说明803返回Cookie。`refreshCookie`（94–99行）是现有登录态的`/login/refresh`请求。此处没有MUSIC_U时无交互生成会员凭据的证据，也没有对8821的有效无人工处理协议。

`getMP3`（track.js 17–32行）实际走旧`/song/url`，参数为`id,br`。设置为flac时br为350000，注释说明更高码率请求可优先Hi-Res；同文件14行明确提醒未登录可能返回被截取试听。不能把这个设置字符串当真实无损证明，也不能用旧接口的匿名试听完成共享完整歌曲验收。

请求封装17–32行使用withCredentials；在指定的Web跨服务部署条件下，读**已有**MUSIC_U再传给后端。其会员路径依赖已有音乐授权，不能据此称免登录获取会员。这里的Cookie传query设计不照搬到本项目，本项目仍把凭据保留在服务端加密vault。

request.js 37–50行还会为Web非login请求设置固定realIP，并允许配置realIP或代理。**这部分不采用**：本任务不伪造地域/设备/来源，不以第三方播放器的出口提示掩盖平台实际拒绝。后续正常匿名对照必须使用真实出口，不带这些字段。

## QR8821、anonymous/guest与会员的边界

本项目已有basic type1/weapi取码/检查，只有803且实际取得MUSIC_U才写vault；8821保持未授权，官方验证码由真人完成。以上播放器前端所读封装没有展示能无人工解决8821的正常协议。尚未读取其全部UI/Enhanced底层，因此也不能声称整个生态绝不存在其他续接办法。

`noCookie:true`、普通匿名试听、NMTID之类匿名标识均不等于会员grant。当前项目没有已保存网易云grant时，`/login/refresh`名称本身不能成为bootstrap授权方案。若进一步研究guest注册，应先验证只获得什么匿名权限，不能将它标为MUSIC_U、会员或完整音源成功。

## 最小可验证的新假设

1. **正常音源传输差异**：追SPlayer的`ensureNcmConfig`及Enhanced实际`song_url_v1`函数，确认承载方式和公开公钥配置；只在明确正常参数后，对同一已知免费曲、真实出口做当前GET v1与维护者正常请求的隔离对照。必要时改进普通播放稳定性，但不替代会员目标。
2. **旧请求路径对照**：核实YesPlayMusic代理`/song/url`对应的官方后端后，比较同一曲目的`id/br`旧路线与v1。所有结果检查曲目ID、freeTrialInfo、时长、编码/码率和权限；不加realIP、代理或解锁源，不把350000/请求FLAC当已取得无损。
3. **不要重复扫码作为实验**：只有现有MUSIC_U或可正常续期材料时才做账号续期对照。目前没有这些材料；二维码UI的相似性不是8821修复证据。四首VIP真实完整播放/无损继续单独标为未完成。

## 追加源码追踪：Enhanced的xeapi是实际差异，但默认身份参数不能照搬

因上面的具体差异，根代理授权追加8次只读请求。实际适配库为 [NeteaseCloudMusicApiEnhanced/api-enhanced](https://github.com/NeteaseCloudMusicApiEnhanced/api-enhanced)，未归档、GitHub识别许可证MIT、最近推送2026-10-27；固定完整源码树为 `984cc021b8598cf94c22134f32a8426887fb2de7`。以下源码均是该固定版本，未执行。

### 正常歌曲URL函数

[module/song_url_v1.js](https://github.com/NeteaseCloudMusicApiEnhanced/api-enhanced/blob/984cc021b8598cf94c22134f32a8426887fb2de7/module/song_url_v1.js#L15) 15–20/68行在正常分支构建：

```js
{ ids: '[' + query.id + ']', level: query.level, encodeType: 'flac' }
```

使用`createOption(query,'xeapi')`，逻辑URI为`/api/song/enhance/player/url/v1`。与本项目直接GET同一逻辑API不同，这里请求经新的承载封装；仅提高请求档位仍不能代替账号或录音权限。

同文件21–51行另有unblock分支，可能把外部匹配结果包装为type flac、fee0、字符串freeTrialInfo。该分支不作为真实无损/完整权限证明，**不采用、不调用**。它的存在也说明不能用“播放器能响”推导网易云会员协议成功。

### 初始化与匿名token

[SPlayer ncm-config.ts](https://github.com/SPlayer-Dev/SPlayer/blob/40d9ec606cc1e323c964ffea7bf0ab02f137e93b/electron/server/netease/ncm-config.ts#L17) 17–50行有初始化合并与文件检查，26–28行明确song/url/v1等新版接口改用xeapi，需要generateConfig先获取匿名token及公钥。

[Enhanced generateConfig.js](https://github.com/NeteaseCloudMusicApiEnhanced/api-enhanced/blob/984cc021b8598cf94c22134f32a8426887fb2de7/generateConfig.js#L10) 13–20行调用register_anonimous并保存返回MUSIC_A，26–38行调用getXeapiPublicKey并保存公钥状态，另初始化neapi配置。这里没有MUSIC_U或会员权益被生成的证据。11行还会生成随机中国IP，因此**不运行该默认初始化整体**；应先区分正常token/公钥注册与不可采用的身份/出口提示。

### 真正的请求构造

[util/request.js](https://github.com/NeteaseCloudMusicApiEnhanced/api-enhanced/blob/984cc021b8598cf94c22134f32a8426887fb2de7/util/request.js#L300) 300–345行读取公钥态，将逻辑URI映射到配置主机的`/xeapi/`路由，设置加密状态与必要承载头，传公钥及会话态给`encrypt.xeapi`。567–572行接受响应`x-encr-ssid/sskey`以复用会话，然后解密JSON响应。主机来源是APP_CONF.xeapiDomain；此次未读取config.json，**不能把其他函数的URL解析基址误当实发主机**。

[util/crypto.js](https://github.com/NeteaseCloudMusicApiEnhanced/api-enhanced/blob/984cc021b8598cf94c22134f32a8426887fb2de7/util/crypto.js#L224) 224–310行显示该封装采用服务端公钥态、临时X25519交换、AES封装和C/S/R字段；245–278行把正常URI/body转为加密前请求内容。312–329行是接口JSON响应及公钥状态解析，不是音频DRM或把MP3转换为无损。此次没有复制或运行其算法。

风险边界也在同一request.js：164–191行自动补客户端Cookie、匿名token和随机NMTID；305–345行强制Android类os/appver/osver/设备头；234–246行支持realIP伪来源头。**不能把这些默认值作为本机真实设备/会话字段照搬**。本项目若做最小对照，应只发送可证实的正常会话与实际来源，不采用随机国内IP、伪设备、伪会员、反作弊token伪造或解锁分支。

### QR检查协议的另一个差异

[module/login_qr_check.js](https://github.com/NeteaseCloudMusicApiEnhanced/api-enhanced/blob/984cc021b8598cf94c22134f32a8426887fb2de7/module/login_qr_check.js#L2) 构建`{key,type:3}`，逻辑URI为`/api/login/qrcode/client/login`，使用默认createOption(query)，返回平台Cookie集合。当前本项目type为1；这是可核验差异，**不是8821已修复证据**。应先读对应key生成模块、默认crypto选择及官方返回，再决定未来正常授权兼容；不能单边改type或借此启动新扫码。

本任务未读取Enhanced注册/公钥辅助函数及config.json；这些已将精确路径交根代理并行核验。下一最小假设应是正常承载方式是否导致本项目匿名免费曲拒绝，而非未知guest token能升级会员。现有网易云grant缺失和VIP验收未完成的事实不变。

## 追加公开外链研究：正常客户端直接audio使用有源码依据

在根代理发现同曲Mac与服务器出口差异持续后，本任务获准再做最多4次来源请求；实际使用4次，没有请求网易云媒体、页面或账号。本阶段的新项目是 [JasonCHTT/dsh-netease-music](https://github.com/JasonCHTT/dsh-netease-music)，GitHub仓库元数据为未归档、MIT、最近推送2026-08-15；固定提交 `4aab9fd1a5b566730ebc24609208dbd2fa0b1fa4`（提交说明是收紧settings路由Cookie暴露和host/origin检查）。这不是网易云官方稳定API契约，但属于维护者播放器的实际使用证据。

直接读取 [lib/client.js](https://github.com/JasonCHTT/dsh-netease-music/blob/4aab9fd1a5b566730ebc24609208dbd2fa0b1fa4/lib/client.js#L220)：

- 160–198行的`getAudio`复用一个原生`Audio`，监听durationchange、error、ended等事件。
- 220–227行`fetchUrl(id,level)`先请求后端`/song/url/v1`；没有地址时降至standard，再没有地址则返回`https://music.163.com/song/media/outer/url?id=${id}.mp3`。
- 271–275行`playIndex`将这个返回值直接赋给audio.src并调用play；1484–1486行的刷新恢复同样使用该路径。媒体没有经过该项目服务器持续转发，源码没有为outer请求主动附加会员Cookie或跨域fetch整首音频。

因此，可在**已知fee0、同一曲目ID**上，对正常公开外链进行隔离的本机HTMLAudioElement测试，检查平台是否直接给该客户端完整媒体。该路线可能避免云端元数据解析的出口差异，但其本质仍由网易云对客户端请求决定可用性；没有改变来源IP、身份、会员或录音版本，也不是音频代理方案。

### 不可照搬的宽松判断

这个播放器的fetchUrl仅检查URL是否存在，未在此处核实freeTrialInfo、权限或真实码率；durationchange只更新时长，不能作为本项目“kind full”的充分依据。它可以展示正常使用模式，**不能证明任意曲目可完整播放、外链保证128k/320k、更不能证明FLAC或VIP**。外链没有音质参数，原始`.mp3`后缀也不能代替文件/码率检验。

搜索返回的另一些维护者记录外链可能重定向到404 HTML；本轮没有对这些失败项目做额外源码请求，因此这里只将其作为需要实测的风险线索，不作本曲当前结果。HTTP200、302、非空URL均不能取代浏览器readyState、实际媒体类型、完整时长及中尾段跳转/结束证据。遇HTML、错误、片段或时长不匹配就停止，不能把失败地址包装成full。

浏览器audio会遵循自身Cookie策略，源码“不主动附加Cookie”不等于网络线上必然没有匹配的浏览器Cookie。若要证明匿名，应结合无Cookie的本机有界HTTP/媒体类型对照；不读取或导出浏览器凭据。正式产品若采用公开回退，也必须先确认fee0、同ID与实际全长，区分每设备是否可用，保留真实质量与降档原因。

这是对免费曲正常播放可独立验证的新路线。网易云MUSIC_U仍未取得，四首VIP目标/平台FLAC仍未完成，不能用这项免费外链测试替代会员验收。
