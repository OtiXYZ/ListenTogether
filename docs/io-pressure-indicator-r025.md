> 历史记录：用户随后要求移除指示器。已随R026a移除UI、轮询及采样API；本文保留当时验收/测量，不代表现行功能。

# 侧栏 I/O 压力指示器 R025

项目：/Users/otixyzowo/Documents/ListenTogether；2026-11-07。

用户要求在电脑侧栏品牌下面增加小型 I/O 压力指示，并询问开销。采用细线与一位小数百分比；低/中/高采用柔和绿、赭黄、橙红，阈值10/30仅为界面配色，不是系统健康保证。721–1120px缩成窄栏显示I/O与百分比；手机/compact隐藏，不扩展原移动布局。

指标为服务器全机PSI some avg10，保留full avg10供检验；[Linux官方定义](https://docs.kernel.org/accounting/psi.html)是I/O等待导致任务停顿的时间占比，不能说成磁盘容量、读写速率或本应用独占的压力。未知、未支持、超时均为“—”，不伪装成0%。

## 低开销与生命周期

- 固定只读/proc/pressure/io，异步最多4096B、250ms超时；进程共享10秒缓存，成功/失败均缓存、并发合并，底层忽略取消时仍不叠加读取。导入不读文件、无常驻采样计时器。
- 已鉴权GET /api/system/io-pressure仅返回5个非敏感统计字段/no-store；仍查真实持久会话和白名单，但不touch presence、不更新last_seen、不清理持久过期行。保留R024的真实操作持久化与SQLite Worker，不缓存授权、不改变播放/账号绑定。D1缺provider返回未知。
- 可见侧栏每15秒单飞读取，4秒客户端超时；页面隐藏、手机模式、退出/重新登录立即取消。连续resize不重复发起；会话revision、abort、DOM连接守卫阻止旧响应回写。只改局部文本和进度条，不重新渲染播放器。沉浸歌词覆盖侧栏时仍可能按15秒读取，后台标签会停止。

## 验证与测量

448/448测试、npm run check、新前后端模块语法和diff通过。13项新测试覆盖真实0/未知、解析和边界、读缓存/并发/超时、已撤销会话拒绝、无PRESENCE也不写库、客户端隐藏/resize/停止和晚到响应。独立只读审查无阻塞。

本地隔离内存库使用合成37.4%做视觉验收，不能当服务器实测。品牌下面位置正确，1000px窄栏无溢出，390px指示器隐藏且单audio，已恢复默认视口。证据output/io-indicator-r025-ui-proof.json与io-indicator-r025-qa-sidebar.png。

开销对照使用scripts/benchmark-io-indicator.mjs，12个隔离HTTP/SSE会话、每15秒心跳，关闭/开启指示器各30秒；统计同进程HTTP客户端+服务端+SQLite Worker的CPU，额外响应body字节、采样次数、WAL长度及total_changes。真实Linux运行使用TMPDIR=/dev/shm的独立tmpfs fixture、WAL/FULL，隔离生产DB/音乐账号；逻辑0写入不等于整机物理I/O为0。单次顺序对照不是置信区间或CPU容量保证，body字节不含HTTP/TLS头；不把主机既有高I/O压力归因于本组件。

发布候选listentogether-20261107-io-r025，包SHA256 176fd4f7ced824332e0c1ca3d28185ea31d520b363e34ca06193f26a68c36199，bundle app.d2499945432b7f09.js，55文件。现已上线，实际发布/测量结论见下节。

## 线上结果与实测收尾

R025已正式上线，R024保留回滚。55运行文件及hash、active、路由/账号/key/env/room-library-playlists保留通过；公网HTML/bundle/CSS无缓存/hash一致，匿名指标401/源码404。正式Edge新bundle显示真实81.5%→72.5%，已确认自动更新；原曲暂停239.999979秒、readyState4无错误，没有播放或改队列。

Linux真实12人对照全部连接保留且无失败，两阶段各30秒，开启额外24GET、2304B响应正文、2次/proc读取(244B)，数据库total_changes和WAL增长均为0。4核整体测试进程CPU占比0.5526%→0.4793%（含模拟客户端/Worker），不能把负差宣称优化；单次顺序短测未能分辨明确增量，不能可靠保证固定百分比。临时库位于tmpfs，不是整机物理磁盘压力实验；响应body不含协议头。原始output/io-indicator-r025-linux-benchmark.json。

线上证据output/io-indicator-r025-live-proof.json、io-indicator-r025-live-sidebar.png、io-indicator-r025-public-proof.json；升级及数据保留回执output/selfhost/io-indicator-r025-{upgraded,preservation}.json。全机I/O压力仍高，本轮并非云盘根因修复。

收尾已关闭4215临时服务、测试页、SSH和独立caffeinate，恢复正常休眠，正式站保留。可观察周额度剩36%，短时窗口未提供，未使用重置券或购买额度。
