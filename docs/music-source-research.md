# 音源与会员验收样本研究

- 项目：`/Users/otixyzowo/Documents/ListenTogether/web`
- 更新时间：2026-11-06 00:14（Asia/Shanghai）
- 范围：只读源码、公开元数据及已保存歌单；未读取或使用真实音乐凭据，未生成二维码、注册服务、下载整首音频或改共享房间。本文件不代表会员播放已完成。

## QQMusicApi：可作为协议参考，不能提供额外曲库权益

用户指定仓库 [L-1124/QQMusicApi](https://github.com/L-1124/QQMusicApi)，本轮固定版本 `27861e51432ea6b6e88dc35c4e8c8e239c0339e8`。GitHub 元数据显示未归档，最近推送 2026-10-05，最近提交为分页器重构。README 与 pyproject 声明 GPLv3-or-later；仓库含 GPLv3 许可证文本，README 另有研究用途及尊重音乐版权说明。代码许可不能替代歌曲播放或再分发授权。本轮只读参考，未将该库代码或其完整 Python 运行时加入本项目。

固定版本来源：

- [README 与许可声明](https://github.com/L-1124/QQMusicApi/blob/27861e51432ea6b6e88dc35c4e8c8e239c0339e8/README.md)
- [完整许可证](https://github.com/L-1124/QQMusicApi/blob/27861e51432ea6b6e88dc35c4e8c8e239c0339e8/LICENSE)
- [文件类型、普通签发接口及 CDN 调度](https://github.com/L-1124/QQMusicApi/blob/27861e51432ea6b6e88dc35c4e8c8e239c0339e8/qqmusic_api/modules/song.py)
- [单文件结果码模型](https://github.com/L-1124/QQMusicApi/blob/27861e51432ea6b6e88dc35c4e8c8e239c0339e8/qqmusic_api/models/song.py)
- [凭据与无交互续期说明](https://github.com/L-1124/QQMusicApi/blob/27861e51432ea6b6e88dc35c4e8c8e239c0339e8/docs/tutorial/credential.md)

普通无损枚举为 `F000` / `.flac`，与另列的 `F0M0` / `.mflac` 加密文件不同。普通文件经 `music.vkey.GetVkey/UrlGetVkey` 请求，参数为真实账号 uin、guid、songmid、songtype、ctx、filename。提供 media_mid 时文件名为 `F000{media_mid}.flac`，否则库采用 `F000{mid}{mid}.flac`。CDN 调度模块为 `music.audioCdnDispatch.cdnDispatch/GetCdnDispatch`，参数 guid、uid=0、use_new_domain=1、use_ipv6=1；示例仅拼接平台实际返回的 CDN 与非空 purl。

请求承载端点仍是 QQ 官方 `https://u.y.qq.com/cgi-bin/musicu.fcg`，不是第三方解析站。`104003` 在该版本的单文件授权模型中明确标为无权限，`104004` 为 VKey 获取失败，`104013` 为播放设备受限。软件支持某个枚举、会员账号存在或文件 size_flac 非零，都不能推导出签发成功。已有授权若仍返回104003，不能拼接猜测 CDN、换共享会员凭据或改请求身份来冒充平台已许可。

该库默认请求平台是 Android，Web 可以单独指定；其凭据文档区分 musicid/musickey 和可选 refresh_key/refresh_token。当前同频保存的真实网页音乐会话不能仅通过改 ct、UA 或虚构设备字段就视作原生客户端会话。只有正常平台交换返回的字段才可用于后续请求；没有刷新材料时不声称已具备无交互续期能力。

## 有界自主取样：20 首候选、无真实凭据

从本机 `.local/tongpin.sqlite` 的已保存歌单读取公开曲目信息，再只读请求官方元数据。总计20首候选：网易云10首（fav前6与热歌榜前4）、QQ原示例歌单的前8首及另外2首明确会员播放候选。没有批量解析整份歌单、没有音源请求，也没有改变用户歌曲或队列。

元数据请求：

- 网易云 `https://music.163.com/api/v3/song/detail?c=…`，批量只含10个公开歌曲ID，返回 code=200；并非被浏览器阻止的官网首页或风险页面。
- QQ `music.trackInfo.UniformRuleCtrl/CgiGetTrackInfo`，使用正常 Web 公共参数、匿名 uin=0，mids/types/modify_stamp/ctx/client，两个小批次均返回外层及 req_0 code=0。

以下是**待验收样本**，未取得可播放地址、没有实际 FLAC 或 VIP 完整播放成功证据。

| 平台/ID | 曲名与全部歌手 | 专辑 | 元数据时长 | 会员与音质证据 |
| --- | --- | --- | --- | --- |
| 网易云 `287398` | 我不难过 — 孙燕姿 | 未完成 | 320400 ms | fee=1；匿名 payed=0、pl=0、fl=0、cp=0；sq 36097193 bytes、44100 Hz，元数据标 maxBrLevel=lossless |
| QQ mid `0039MnYb0qxYhV`，id `97773` | 晴天 — 周杰伦 | 叶惠美 | 269 s | pay_play=1、pay_month=1、price_album=0、pay_status=0、time_free=0；media_mid `003Qui1q2u1Zho`，size_flac=55397039，size_hires=0 |
| QQ mid `003aAYrm3GE0Ac`，id `449205` | 稻香 — 周杰伦 | 魔杰座 | 223 s | pay_play=1、pay_month=1、price_album=0、pay_status=0、time_free=0；media_mid `0020wJDo3cx0j3`，size_flac=26012257，size_hires=0 |

QQ 两首均不是数字专辑 price_album>0 的样本，但 pay 字段仍不能替代账号实际授权及最终完整文件验证。size_flac 只说明平台元数据列出文件，不能证明当前会话已获得它，更不能证明录音源本身未经历有损编码。

取样中 Calc.、70 Minutes Fighters、いつかのDJ MIX、Quantum-dot、共感覚おばけ、オノマトペメガネ均 fee=0；热榜的 Hong Kong (feat. 王菲季候风)、无 意、海屿你为 fee=8。它们不计入本任务 fee=1 的 VIP 完整播放验收。原 QQ 示例歌单前8首 pay_play 均为0；其中付费下载字段存在，也不能替代 VIP 播放样本。

受20候选上限约束，本阶段只确认了一首网易云 fee=1 样本，**第二首网易云会员播放样本仍未完成**。本地热歌榜已保存 `167691`《天龙八部之宿敌》—许嵩／同名专辑／约263秒，可供主任务下一阶段核其实际 fee 与无损字段；本轮没有追加其在线查询，不将记忆中的属性写成已确认。

## 公开作者来源与免费无损边界

[ジミーサムP／OneRoom 在 Piapro 的原作者页](https://piapro.jp/OneRoom) 及其 [Calc.作品页](https://piapro.jp/content/zdnilujz4qwor8b8) 显示初音ミク原创、3:56、5.4MB，并有非营利许可标记。它可作为同作品的作者公开发布线索，但不能据此认定与网易云《MOER feat. Hatsune Miku -2nd anniversary-》237075ms版本是同一录音/母带，也未取得稳定、授权范围明确的独立 FLAC CDN 入口。直接读取作者页本轮遇到503；未靠抓登录或猜路径继续尝试。不能把翻唱、伴奏、短版或该页的普通音频冒充原平台 VIP 无损。

未在本轮有界研究中找到可独立取得、覆盖上述既有商业 VIP 原版录音且有明确使用授权的免登录无损替代源。多源适配代码许可同样不授予所聚合曲库的版权或会员权限；未知解析站与共享凭据路线不采用。

若只为隔离验证浏览器 FLAC 解码，可以使用 [IETF CELLAR 的 FLAC decoder testbench](https://github.com/ietf-wg-cellar/flac-test-files/tree/aa7b0c6cf32994c106ae517a08134c28a96ff5b2)，其顶层 README 对整个集合声明 CC0，并区分正常、罕见、损坏样本。小型正常样本 `subset/60 - mono audio.flac` 为47782 bytes，公开原始地址：

`https://raw.githubusercontent.com/ietf-wg-cellar/flac-test-files/aa7b0c6cf32994c106ae517a08134c28a96ff5b2/subset/60%20-%20mono%20audio.flac`

这仅是许可明确的解码测试素材，**不是用户歌单、VIP曲目或完整会员播放验收替代品**；本轮未下载或播放它，也未接入产品歌单。

## 当前结论与下一步

2026-11-06 后续核验更正：第二首网易云会员样本167691已由匿名官方元数据确认；QQ原授权绑定房间sid现已失效，不再执行下述既有授权查询。CC0 FLAC已用于独立解码验收。最新事实以 [无人值守验收记录](music-auth-unattended-results.md) 为准，以下保留研究时点结论。

1. 对既有QQ授权，先用上述两首会员曲按正常官方签发链路核验结果；返回104003即保留未完成，不以普通免费曲替代。
2. 网易云没有已保存有效会话时，会员登录是独立未完成事项；不发新码等待用户，也不把匿名公开元数据当授权。
3. 原版/完整/无损与低负荷要求没有找到可独立满足的其他来源时，应记录真实限制；不继续泛搜相同拒绝或扩展重型中转。
