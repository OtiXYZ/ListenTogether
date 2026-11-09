# 恢复目标后的无人值守路线复查

- 项目：`/Users/otixyzowo/Documents/ListenTogether/web`
- 时间：2026-11-06（Asia/Shanghai）
- 范围：只读公开源码和现有研究；2条搜索查询、1次仓库树请求、3个固定版本源码请求。未触碰音乐凭据、未生成二维码、未发平台账号请求、未修改产品或部署。
- 本文不能证明会员播放成功。当前平台授权有效性以根代理新实测为准，不能仅由房间登录状态推导。

## QQ：续期需要真实平台凭据，先查有效性

新增交叉来源为 [Music Assistant QQ provider](https://github.com/music-assistant/server/blob/478ca9356914e01154366697a888dc13465417e3/music_assistant/providers/qqmusic/__init__.py)，固定仓库树SHA `478ca9356914e01154366697a888dc13465417e3`，不是此前已读QQMusicApi文档的重复转述。

该文件176–216行从保存的Credential JSON初始化QQClient，189–192行要求已有`musicid`、`musickey`、`encrypt_uin`；缺失时要求重新认证。301–326行实现：有效性检查以300秒间隔和锁合并，先执行`login.check_expired(credential)`；只有确实过期才执行`login.refresh_credential(credential)`，成功后保存返回的完整Credential。刷新失败归为重新认证，代码没有从匿名状态创造会员凭据。

这是维护者实际实现的交叉证据，不是QQ官方公开稳定协议承诺。它提供两个有用区分：

1. 房间sid失效和QQ音乐grant失效是不同层次。可以在不恢复房间身份、不转绑、不公开音源的前提下，进一步核验本项目已授权保存的平台grant是否仍有效；本文没有执行该凭据诊断。
2. 正常刷新依赖已有真实Credential及平台返回的刷新材料。当前项目原先只保存网页Cookie，不能因Python适配器有refresh方法，就补造`refresh_key`、`refresh_token`或原生设备字段。需先追到实际底层检查/刷新协议并确认当前保存字段满足条件。

本次网络预算内未追到QQMusicApi底层`check_expired`/`refresh_credential`的具体module/method，因此**没有据此猜接口或实现刷新**。已有 [QQMusicApi研究](music-source-research.md) 仍适用于普通FLAC签发、104003权限拒绝及Web/Android凭据区别。

根代理随后读取固定版本 [login.py 75–173行](https://github.com/L-1124/QQMusicApi/blob/27861e51432ea6b6e88dc35c4e8c8e239c0339e8/qqmusic_api/modules/login.py#L75)：Web检查使用官方c6.y.qq.com的profile接口，携真实网页Cookie及身份/CSRF派生参数；refresh使用另一音乐登录方法及已有刷新材料。没有据此虚构原生设备或刷新令牌。匿名无Cookie/uin0基线实际HTTP200、code1000、58 bytes；这只是拒绝对照，不是原平台grant检查。只读诊断应加同uid匿名对照；两者均code0时仍判unknown，避免把公共资料接口当作授权证明。

## 网易云：Music Assistant并未提供独立免登录无损来源

[Music Assistant网易云provider，同一固定版本](https://github.com/music-assistant/server/blob/478ca9356914e01154366697a888dc13465417e3/music_assistant/providers/neteasecloudmusic/__init__.py) 中，NcmApiClient向配置的`_base_url`请求；350–405行用已提供Cookie调用该后端的`/login/status`，必要时再调用`/user/account`确认UID。447行开始从setup数据读取保存的Cookie/UID。它依赖用户已有授权及对应NCM API后端，不是另一个免授权曲库。

1889行起的音源流程请求后端`/song/url/v1`，携带当前Cookie、曲目ID和请求档位；1915行使用`_with_pc_os_cookie`选择格式。321–328行注释明确这是格式选择提示，权益仍由上游账号/歌曲权限判断。不能以该提示代替会员授权，也不能将其视作8821登录风控解决方案。本项目没有有效网易云Cookie时，部署这一整套适配器仍不能完成四首会员目标。

没有启动额外Python服务、常驻浏览器或音频中转；这些改变会增加低配服务器成本，且未解决授权缺口。

## 公开FLAC与四首商业录音的对应边界

已有CC0 IETF测试文件只证明浏览器能解码FLAC。它不对应网易云`287398`《我不难过》、`167691`《天龙八部之宿敌》，或QQ`0039MnYb0qxYhV`《晴天》、`003aAYrm3GE0Ac`《稻香》的录音、歌手和专辑版本。不能把该文件、同名翻唱、现场或其他平台试听映射为上述曲目。

此前作者公开页仅为Calc.作品线索，未证明与原平台专辑录音一致或存在许可明确的FLAC直链。此次未发现可独立满足四首商业目标、完整且权限明确的新公开来源；这是有界研究结果，不能声称互联网上绝不存在。

## 可验证的下一步

- 新增有价值假设是**服务器内只读检查已保存QQ平台grant**，不要把房间会话失效直接等同平台撤销。仅根代理当前授权边界审查和真实平台结果能决定是否可继续会员解析；绝不据此向新房间身份授予该账号。
- 若平台grant有效且存在真实刷新材料，可再按已核验的正常协议测试续期和目标曲目；若缺少材料或平台拒绝，继续保留未完成，不猜请求、不扩张权限。
- 网易云无有效grant时，当前MA适配器不构成无人值守授权替代。公开解码素材也不计入VIP验收。

## 恢复后补查：QQ登录有效与会员权益分开核验

另一个有界4请求阶段只读检索了明确的VIP检查协议，未执行平台账号请求、未使用凭据。

- [QQMusicApi固定版本 user.py 71–84行](https://github.com/L-1124/QQMusicApi/blob/27861e51432ea6b6e88dc35c4e8c8e239c0339e8/qqmusic_api/modules/user.py#L71)：`VipLogin.VipLoginInter` / `vip_login_base`，请求param为空对象，只使用已有credential。它是已登录接口，不是通过传会员标志申请权限。
- [对应响应模型332–365行](https://github.com/L-1124/QQMusicApi/blob/27861e51432ea6b6e88dc35c4e8c8e239c0339e8/qqmusic_api/models/user.py#L332)：分别保留identity与userinfo，还有svip/star/ystar等字段。
- [另一维护者的Web实现说明](https://github.com/chongya369/qqmusic-api-py/blob/main/docs/API%E8%B0%83%E7%94%A8%E8%AF%B4%E6%98%8E.md) 记录同一接口用于Web Cookie会员查询；会员身份应检查identity，userinfo旧摘要可能返回0/-1而实际会员仍有效。该文档是维护者实测记录，不能取代本项目真实权益结果或QQ官方稳定契约。

可验证假设：已保存grant使profile登录检查成功，并不能证明VIP仍有效。先使用真实已验证Web comm与Cookie、空param查询上述权益接口；只保留会员标志及到期是否未来等脱敏结果。若identity显示有效会员而普通F000仍104003，才能将“账号登录有效、会员有效、签发拒绝”作为三个分别成立的事实继续定位；不能仅由歌曲详情pay字段、头像或Cookie存在推导。

尚未取得官方网页SDK对此权益请求的独立源码佐证，也没有新证据说明把Web请求改成Android身份或编造设备字段能合法修复104003，因此本记录不建议这些变更。新签发接口和原Web接口的既有真实拒绝应继续保留，不用猜CDN路径掩盖。

本轮服务器入口实况：已有SSH批处理认证失败；已授权雨云面板查看现有密码时要求额外邮箱、手机或动态令牌验证，未执行并关闭提示。未取得或导出新的服务器/音乐凭据。服务器内原grant检查因此仍未执行；这与音乐grant本身无效是不同结论。

## 已交付的只读运维工具

`scripts/audit-music-grant.mjs` 仅使用Node内置模块，不是HTTP端点，不进入公开资源或音源缓存。默认离线盘点；不调用有chmod/生成key/prune副作用的AccountVault构造器。私有文件有类型、权限、大小、篡改和变更检查；错误为固定码，不输出sid、昵称、Cookie、账号ID、签名URL或原始响应。没有凭据导出、登录、转绑、刷新、权限修改。

本地运行：

```sh
node scripts/audit-music-grant.mjs
```

服务器已有访问恢复后，需将该单文件置于服务器非公开、服务账号可读的位置，再运行（**本轮未执行**）：

```sh
runuser -u listentogether -- /usr/local/bin/node /opt/listentogether/tools/audit-music-grant.mjs --directory /var/lib/listentogether/music-accounts --db-path /var/lib/listentogether/tongpin.sqlite --check-qq
```

只有唯一未过存储TTL的QQ候选才发请求，多条不猜选；对照请求同uid且不带Cookie。固定官方主机、不跟随重定向、最多2请求、共享10秒期限、响应各不超过512KiB、不重试。auth0且匿名1000才报告authenticated；auth1000只报告not_authenticated、不猜过期原因；双0、陌生业务码、网络/格式错误保持unknown。平台认证有效不代表会员、音源签发或网页访问恢复。

SQLite只读连接也可能改WAL共享内存，见 [SQLite官方说明](https://www.sqlite.org/wal.html#read_only_databases)。工具检测到WAL文件头或WAL/SHM/journal就不打开数据库，owner状态保持unknown。ownerPresent只表示sessions表的行存在，不证明TTL、白名单或平台权益有效；网页访问始终标记未恢复。没有为诊断生成数据库快照。

新增9项聚焦回归覆盖文件字节/mode/mtime不变、孤立grant不转绑、WAL/SHM保持、错误脱敏、匿名对照、非法Cookie/多候选不请求、响应上限和总超时。根代理完整测试 **243/243通过**，npm run check及脚本语法检查通过。本地实际CLI输出vault空、平台请求0，前后受检文件未变，证据 `output/music-grant-local-inventory.json`；脚本hash见 `output/music-grant-audit-manifest.json`。模拟测试不是服务器原grant有效的证据。

当前服务器访问因人工二次验证受阻，工具仅本地交付，**未部署也未执行服务器凭据诊断**。R014服务未改动；四首VIP与平台实际无损仍未完成。账户可观察周额度仍剩48%，短时窗口未提供；没有购买或重置额度。

恢复执行后的第三次目标核验：SSH批处理认证仍被拒绝，无法无人值守完成雨云二次验证，也没有新的可用授权/音源证据。目标已再次设为blocked，停止自动重试；原QQ平台grant仍为未知，并非已判撤销。防休眠进程已确认退出。

用户随后提供SSH访问，服务器诊断已真实执行：原QQ grant仍有效，常规会员权益未确认，两首VIP签发全104003，免费同曲控制可签发128k。此前服务器访问阻塞已解除；完整结果以 [原QQ授权真实核验](qq-grant-real-verification.md) 为当前依据。没有把授权转绑给新房间身份。
