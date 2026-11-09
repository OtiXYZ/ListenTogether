# R015：先恢复普通歌曲播放

2026-11-06，按用户新优先级先做好普通可播，会员完整播放和无损另行继续。现已上线 [otisuki.xyz/music](https://otisuki.xyz/music/)，不承诺所有歌曲都可播放。

## 本次行为

网易云v1解析失败后，服务端另用匿名元数据确认**同一ID、fee0**，才提供固定官方公开外链候选。音频由客户端直接加载；客户端等待本次新音源的loadedmetadata，确认currentSrc匹配且实际时长与曲目相差不超过3秒，才允许播放。片段、错误或不匹配不能冒充完整音源。

外链不承诺码率、可指定档位、无损或有效期；切换到普通可解析源后恢复常规音质选项。没有新增音频中转、持续转码或伪IP。正常使用依据见 [固定版本播放器源码](https://github.com/JasonCHTT/dsh-netease-music/blob/4aab9fd1a5b566730ebc24609208dbd2fa0b1fa4/lib/client.js#L220) 与 [此前研究](netease-player-route-research.md)；源码使用模式不能替代本次真实验证。

## 已验证与待验收

最终 **259项测试通过，npm run check通过**。真实云端隔离服务使用memory DB、无音乐账号，双浏览器会话验证如下；没有修改生产房间来做这些播放测试。

| 曲目 | 实际媒体与结果 |
| --- | --- |
| 网易云Calc.，22774556 | 实际duration 237.075737秒；共享暂停120秒、跳转234秒、刷新恢复120秒通过；从234秒继续播放后，房间按声明时长推进到QQ。外链实际码率未确认，不标无损。 |
| QQ，000v8ubl4VVuEb | 实际duration 160.576032秒；两会话readyState4且进度实际推进，解析显示MP3 128kbps；从外链不可指定档位恢复普通音质菜单。连续播放至房间声明的160秒后自动暂停，无媒体错误；native ended=false，不能称为自然播至文件160.576032秒。 |

另一个正式HTTPS下的原生audio隔离测试，Calc.已自然播至237.075737秒结尾。390×844、320×568视口无横向溢出、页面单一audio；这是浏览器视口测试，**不是物理手机或双设备声学同步验收**。会员曲目完整播放与平台FLAC/Hi-Res仍未完成，以上免费样本不计入VIP验收。

截图 [桌面](../output/basic-r015-qa-desktop.jpg)、[手机视口](../output/basic-r015-qa-mobile.jpg) 来自隔离真实服务，并非生产房间。升级后Edge正式页的最后一次刷新被另一扩展界面阻止，未把它记为正式浏览器刷新验收；下面的公网HTTP核验已独立通过。

## 部署与数据保留

- 版本：`listentogether-20261106-basic-r015`，包SHA256 `6d39a96b56f434ee15d6a9405c88e9258ae644f44efb936219c6de9a20d0fe89`；入口`app.7e911ef440e54bfc.js`。
- service active；44个运行文件清单及全部hash一致。公网HTML/bundle为200及no-store，未登录room/resolve为401，临时QA页面已404。
- 备份与升级后逐行比对room=1、user_library=6、user_playlists=4均未变；加密账号、key及env字节未变，既有路由不变。未恢复旧队列或用本地旧库覆盖线上。
- R014保留作代码回滚。升级前私有备份仅在服务器`/root/listentogether-deploy/20261106-basic-r015/private-backup`，不公开；回滚软件不应覆盖新增用户数据。

无秘密回执：[实播](../output/basic-r015-real-playback.json)、[升级](../output/selfhost/upgraded-basic-r015.json)、[数据与文件核验](../output/selfhost/verified-basic-r015-preservation.json)、[公网检查](../output/selfhost/verified-basic-r015-public.json)。临时隔离服务、转发、原生测试页与测试浏览器页已清理，正式服务继续运行。

## 资源观察

5.005秒样本中，R014空闲CPU为0%（单核心口径）、RSS 71172KiB；R015隔离双会话实际播放时CPU为0.999%、RSS 94788KiB；R015正式服务空闲CPU为0%、RSS 64812KiB。负载与进程存续时间不同，**不能据此宣称优化或回归幅度**。应用音频出站字节未计量，架构无音频中转不等于已测流量为0。
