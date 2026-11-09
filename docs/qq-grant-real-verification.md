# 原 QQ 授权的真实服务器核验

2026-11-06，用户提供服务器访问凭据后，SSH访问恢复。没有在项目或交接中保存SSH密码。以下是本轮真实官方接口结果，不是模拟测试；原QQ Cookie只在服务器内存中使用，没有导出、转绑、恢复房间sid或返回公开音源。

## 登录确实有效，会员权益仍未满足验收

新运维工具已安装到非公开目录 `/opt/listentogether/diagnostics-20261106-grant-a01/audit-music-grant.mjs`，hash与本地一致。以listentogether服务用户运行，vault可读且有1个未过存储期限QQ条目、0个网易云条目。WAL数据库未打开，room owner保持unknown。

QQ官方profile接口对原授权返回code0，同uid匿名对照code1000。因此旧QQ平台登录态仍有效；白名单变更不能作为平台授权撤销证据。这个结果不恢复网页房间访问，也不证明会员或音源权限。

随后用真实Web Cookie/身份与既有Web comm请求 `VipLogin.VipLoginInter/vip_login_base`，HTTP200、外层及请求code均0。平台返回：

| 观察项 | 实际结果 |
| --- | --- |
| identity.vip / HugeVip | 均0 |
| yearflag / HugeYearFlag | 均0 |
| top svip / star / ystar | 均0 |
| ChildVip / ExpVip / GroupVipFlag / CPLoverFlag | 均0 |
| overdate / HugeVipEnd / eightEnd是否在未来 | 均否 |
| AdVipFlag | 1，未据此认定会员完整播放权限 |

结论仅为：**当前保存的这个授权没有被接口确认常规音乐会员权益**。不能推导用户其他帐号没有会员、会员从未存在，或广告等特殊权益完全无效；也没有购买、续费或变更任何权益。

接口与字段语义参考固定版本维护者源码：[VIP方法](https://github.com/L-1124/QQMusicApi/blob/27861e51432ea6b6e88dc35c4e8c8e239c0339e8/qqmusic_api/modules/user.py#L71)、[会员字段模型](https://github.com/L-1124/QQMusicApi/blob/27861e51432ea6b6e88dc35c4e8c8e239c0339e8/qqmusic_api/models/user.py#L241)。它们不是QQ承诺永久稳定的公开接口契约，未知字段不按0补齐。

## 两首会员曲仍没有可用完整音源

| QQ曲目 | 元数据FLAC字节数 | 请求目标 | 真实签发 |
| --- | --- | --- | --- |
| 0039MnYb0qxYhV，晴天 — 周杰伦 / 叶惠美 | 55397039 | lossless，许可范围内降档 | F000/M800/M500/C400全部104003、purl空 |
| 003aAYrm3GE0Ac，稻香 — 周杰伦 / 魔杰座 | 26012257 | lossless，许可范围内降档 | F000/M800/M500/C400全部104003、purl空 |

两首元数据匹配且音源接口HTTP200、外层及req code0；单文件拒绝仍是最终结果。解析分别约506/400ms，均AUDIO_UNAVAILABLE。没有签名URL、音频文件、起播或无损成功证据，不能把FLAC大小当文件已取得。

额外同接口匿名对照发现，旧 `get_song_detail_yqq` 对晴天无论有无授权都返回pay_play0。这一字段不能单独证明会员权益；此前使用另一元数据接口确认的会员样本不能因此改称免费曲。

## 免费对照排除“所有签发均坏掉”

既有免费样本 `000v8ubl4VVuEb`、standard偏好，在原授权和匿名两种方式下，M500均result0并签发full/MP3 128000bps。这个结果说明当前普通签发通道能工作；它不证明两首会员曲拒绝的唯一内部原因，也不能代替VIP或无损验收。本阶段仅核验签发，没有再次做浏览器完整播放。

总计19次平台只读请求，没有获取整首音频、音频中转、预取歌单或连续重试。未修改、伪造会员/设备/地区信息。

## 保留与下一步

生产仍为 `listentogether-20261106-quality-r014`，service active、health200。只安装独立诊断代码，没有修改产品运行文件或重启服务；加密账号文件与R014服务器私有备份逐文件相同，没有对房间发变更操作。脱敏证据见 `output/qq-grant-real-diagnostics-20261106.json`。

会员完整播放和平台FLAC/Hi-Res仍**未完成**。下一步需要能被平台确认对应歌曲权限的正常授权/权益，或版本匹配且授权明确的其他音源；本轮不生成二维码、不要求人工验证码，也不把用户的会员声明改成支付事实或虚构会员标志。网易云当前仍没有已保存有效授权，不能用QQ免费对照替代其验收。

本阶段收尾：临时防休眠已解除；可观察周额度剩47%，短时额度未提供。目标仍未完成，不是达到30%阈值。SSH控制连接暂留当前active目标的收尾审计，停止目标时关闭，不保存密码。


## 用户询问当前歌曲后的补充核验

从服务器私有内存一致快照读取到房间停在《勇敢的人》（草东没有派对，QQ `000c9NFn0dS36q`），暂停220/220秒，队列0；未为检查改变该状态。其旧CgiGetVkey标准档M500/C400在真实授权和匿名下均104003/purl空。

又按维护者普通文件源码请求 `music.vkey.GetVkey/UrlGetVkey` 的M500（不使用加密文件EVKEY/私有解码器），真实授权与匿名仍104003，响应曲目和文件名严格匹配。新旧接口对照也未取得当前歌的地址。因此当前歌确实不能从这些正常接口播放，不能把它解释成“只是没有点开始收听”，也不能由此推导所有QQ歌曲都不可播。平台只读请求累计28次，未下载音频或修改房间。

用户随后建议研究GitHub网易云第三方播放器，已另开有界源码对照，见 `netease-player-route-research.md`（独立研究进行中）；不把QQ当前结论当作网易云路线已经完成。
