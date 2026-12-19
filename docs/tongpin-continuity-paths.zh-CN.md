# 同频 · 入口与操作验收

回到[本轮交付总表](tongpin-continuity-acceptance.zh-CN.md) · [浏览器操作索引](../output/continuity/evidence/controls.html) · [回归截图](../output/continuity/evidence/gallery.html)

在本地临时账户和隔离数据中，经典、液态玻璃各用 Chromium 和 WebKit 走一遍。表中每行按四个组合计数，点击名称可核对每次结果和命中标记。这里统计的是路径断言，不能据此推断每个按钮在所有状态都通过。以下 28 组的扫码、音乐目录、授权结果和邀请均由本机测试服务提供。12 月 19 日另用真实会员完成了[无扩展授权和三人房验证](tongpin-continuity-acceptance.zh-CN.md#netease)，两组数据分开统计。

## 28 组主要路径

| 路径和回执 | 从哪里触发 | 应有结果 | 实测 | 本轮处理 |
| --- | --- | --- | --- | --- |
| [01 账号注册](../output/continuity/evidence/flows/account-registration-login.json) | 320 px 先填两次不同的密码，再正确注册。刷新后换浏览器分别用错误和正确密码登录 | 错误有原因，注册和刷新后的身份一致 | 候选 4/4。两次错误均被拦截，刷新保留会话，另一浏览器可正确登录 | 登录卡在 320 和 651 px 与唱片避让，保留输入区 |
| [02 协议与本机音乐](../output/continuity/evidence/flows/consent-refusal-and-library-offline-entry.json) | 拒绝协议后重进。接受后从音乐库添加本机音频，离开再返回 | 拒绝后继续询问，离线文件可重播 | 候选 4/4。拒绝时退出，重新确认后成功解码，跨导航仍保留文件 | 补测老版本离线库升级 |
| [03 旧会话补密码](../output/continuity/evidence/flows/legacy-account-password-setup.json) | 载入未设密码的历史会话，完成一次设置 | 身份和资料延续 | 候选 4/4。提示设密，完成后仍是原用户并进入首页 | 沿用原账户迁移 |
| [04 会话过期](../output/continuity/evidence/flows/expired-auth-with-open-search.json) | 搜索结果打开时令隔离会话失效，重新登录后再查 | 旧弹层退出，新登录可使用搜索 | 候选 4/4。身份失效时退出旧搜索，重新登录后结果可用 | 授权失效不走网络宽限 |
| [05 首页和沉浸入口](../output/continuity/evidence/flows/home-search-play-lyrics.json) | 空搜、输入歌名、播放、点迷你播放器、打开更多再返回 | 空态可恢复，曲目与实际音频一致 | 候选 4/4。实际媒体起播，沉浸和更多均可关闭 | 选歌后收起来源面板，避免遮住播放器 |
| [06 歌词与待播](../output/continuity/evidence/flows/immersive-transport-queue-and-lyrics.json) | 键盘暂停和切歌，待播滚到底，返回后选择歌词、恢复跟随再点击跳转 | 快捷操作生效，焦点能回来，查看歌词不误跳 | 候选 4/4。控制键、队尾、跟随和第二次点击跳转通过 | 校正慢请求次序和封面延迟 |
| [07 歌词重试](../output/continuity/evidence/flows/lyrics-retry-keeps-keyboard-and-audio.json) | 歌词服务先失败，再用键盘重试 | 重试时音轨继续，焦点留在弹层 | 候选 4/4。重试后有歌词，播放时钟持续推进 | 保留独立歌词状态 |
| [08 搜索失败与返回](../output/continuity/evidence/flows/search-failure-keyboard-and-feed.json) | 矮屏进榜单换平台，用浏览器返回。键盘切全平台、我的音乐与 B 站，触发失败后重试 | 返回入口正确，可从错误恢复 | 候选 4/4。平台切换和重试均得到对应结果 | 保留榜单按钮身份，补齐搜索安全区 |
| [09 慢搜索与排下一首](../output/continuity/evidence/flows/search-platform-late-result-save-and-play-next.json) | 先后发两次检索，晚到旧响应，滚到末项并收藏到新歌单、设为下一首 | 新结果不回滚，收藏及待播实际保存 | 候选 4/4。检查新结果、末项入口及保存后的当前曲和下一首 | 快速连点只提交必要选择，保留后来输入 |
| [10 榜单故障](../output/continuity/evidence/flows/chart-unavailable-retry-and-keep-focus.json) | 热榜先不可用，键盘重试、点末项、切平台并返回 | 重试和焦点可用，操作落在目标列表 | 候选 4/4。重试按钮能恢复，末项和切换后返回均命中 | 慢响应不替换正在按下的标签和返回键 |
| [11 旧安卓更新桥](../output/continuity/evidence/flows/legacy-android-offline-update-bridge.json) | 旧版标志下触发离线入口提示 | 一次操作只请求一次更新 | 候选 4/4。模拟桥仅调用一次，无下载和安装 | 真实升级未操作 |
| [12 平台连接取消](../output/continuity/evidence/flows/account-qr-cancel-and-render.json) | 进入账号，打开模拟扫码，取消并逐层返回 | 关闭扫码后还能重新连接 | 候选 4/4。等待态、取消、回账号页和设置可用 | 另测 Android 原生触摸 |
| [13 紧凑歌名](../output/continuity/evidence/flows/song-title-hierarchy-at-compact-widths.json) | 窄屏装载长歌名，检查主标题与副信息 | 歌名优先，操作区不被挤出 | 起点初跑未全过，补测 4/4。候选首轮 0/4 达到原宽度要求。固定长标题后，两种主题、两款浏览器各三次通过。见下方复测。 | 保留初测，另外固定输入并核对真实两行高度 |
| [14 音乐库快捷操作](../output/continuity/evidence/flows/library-card-mute-favorite-and-reorder-next.json) | 从歌单统计进入，静音再恢复，收藏再取消，排下一首并用键盘调整 | 不打断当前曲，列表和收藏匹配 | 候选 4/4。收藏状态、顺序和媒体进度均符合操作 | 行尾按钮扩大并恢复焦点，收藏重试和多页更新见后文专项 |
| [15 收藏和导入](../output/continuity/evidence/flows/library-import-and-narrow-list.json) | 空收藏与历史、无效歌单、新建并从搜索加入、导入 45 首、空筛选和末行 | 空态有出口，非法输入被拒，末行可达 | 候选 4/4。第 45 行可聚焦，筛选和导入正常 | 窄屏菜单可滚动，避免遮挡 |
| [16 导入中刷新](../output/continuity/evidence/flows/playlist-import-reload-and-provider-retry.json) | 启动后台导入，刷新、关闭结果，后续更新先失败再重开 | 任务继续，旧数据保留，恢复后新数据落库 | 起点初跑未全过，补测 4/4。候选 4/4。失败时仍有 45 首，重开保存 44 首，刷新一致 | 保留原缓存策略 |
| [17 更新开关与移除](../output/continuity/evidence/flows/playlist-refresh-toggle-and-remove-confirmation.json) | 切换刷新，复制歌单，移除最后一曲，取消再确认删除副本 | 副本与来源独立，可取消 | 起点初跑未全过，补测 4/4。候选 4/4。来源歌单完整，副本实际删除 | 同类菜单共享焦点和触控处理 |
| [18 长待播](../output/continuity/evidence/flows/long-queue-order-save-clear.json) | 调整顺序，切随机、循环与续播，滚至末尾，保存歌单，取消再确认清空 | 当前曲不被清空，队列符合选择 | 候选 4/4。待播已清空，当前音频继续解码 | 补测自然切歌和单曲循环 |
| [19 B 站加入歌单](../output/continuity/evidence/flows/library-add-bilibili-track-to-existing-custom-playlist.json) | 自建歌单切 B 站搜索，添加同一首两次，用键盘返回 | 不会重复写入，返回原入口 | 候选 4/4。添加后阻止重复操作，焦点回到添加歌曲 | 外部目录为隔离夹具 |
| [20 建房与权限](../output/continuity/evidence/flows/room-join-permissions.json) | 两会话用非法口令建房、错码加入、正确加入、本机暂停、跟回和离房 | 错误可改，本机操作只影响本机 | 候选 4/4。访客离开后房主仍在，暂停和跟回均符合房间状态 | 恢复期提供明确的本机操作 |
| [21 设置下层入口](../output/continuity/evidence/flows/secondary-settings-source-and-account-dialogs.json) | 说明进入音乐账号，返回设置，关于进入开源资料再退出 | 返回同一层，焦点归还 | 候选 4/4。音乐账号与开源资料的往返通过 | 保留页面栈 |
| [22 邀请缓存丢失](../output/continuity/evidence/flows/room-copy-invite-after-cache-loss.json) | 删除隔离缓存，错码再改对，限制剪贴板权限后复制 | 先验证再显示手动复制选项，原房间不变 | 候选 4/4。拒绝错误口令，手动选择后还在同一房间 | 不在回执保存邀请内容 |
| [23 同房播放与投票](../output/continuity/evidence/flows/room-shared-track-invite-and-voting.json) | 邀请、房间歌单和回顾，双端播放后短断、长断、重连并投票 | 过期写入被拦截，另一端不被暂停 | 候选 4/4。短断继续，长断仅断线端停，恢复跟上当前曲，投票生效 | 校正重连、手动暂停及播放版本 |
| [24 协作歌单](../output/continuity/evidence/flows/room-playlist-collaboration.json) | 两端建歌单、添加、调序、改名，取消和确认删除 | 各端一致，未提交编辑保留 | 候选 4/4。跨端操作和确认分支均通过 | 复验历史版本的编辑草稿保护 |
| [25 我的与设置](../output/continuity/evidence/flows/profile-settings-and-help.json) | 逐层进入主题、说明、头像、名字、音源、音质，取消再执行退出 | 子页可返回，退出必须经过确认 | 候选 4/4。可返回，取消仍在线，确认回到登录 | 另测进出动画、中途反向及减少动态效果 |
| [26 网易云扫码](../output/continuity/evidence/flows/netease-qr-desktop-and-phone-label.json) | 分别在宽屏和手机打开模拟扫码，手动查询并取消 | 提示对应本次请求，手机可主动查状态 | 候选 4/4。两种视口均可取消并重进 | [另测浏览器免插件扫码、换码和撤销](../output/continuity/priority19/auth-receipt.json) |
| [27 头像与改名](../output/continuity/evidence/flows/profile-avatar-and-rename-save.json) | 头像过长、两字保存和还原，更新名字后刷新 | 错误可改，保存后保留本人登录 | 候选 4/4。校验、保存、恢复默认及改名刷新通过 | 未改账号存储 |
| [28 布局对照](../output/continuity/evidence/flows/layout-both-appearances.json) | 同一数据切主题，窄屏、平板、矮桌面至 1440 px 依次进入主页面，滚到设置最后一项 | 各层内容可见且末行可操作 | 候选 4/4。四个组合的布局断言通过 | 另测断点、横屏、遮罩和慢加载 |

起点 112 次初跑有 6 次未过，分布在紧凑标题、异步导入和副本删除三组。单独重走这三组，12 次都过。保留两批结果，不把再次通过记作产品修复。长标题按压位移等专项缺陷另有独立复现。

**主路径首轮。** 交付版 108/112。未过的四次均在首页检查歌名宽度。[首轮原图](../output/continuity/harness/ship-glass-library-webkit/song-title-hierarchy-at-compact-widths-failure-0.png)第一首是七字短标题，16 像素字号，完整显示占 112 像素，距菜单仍有 152 像素。脚本原定不低于 135 像素，首行内容却由每日推荐决定。[固定长歌名](../output/continuity/harness/wrapship-glass-1-webkit/home-title-320.png)后保留原门槛，另要求实际占两行。两版各 12/12，覆盖 320 和 412 像素、歌单长歌名、行尾点击区和迷你播放器。未为短标题修改产品样式。[首轮和补测数据](../output/continuity/evidence/title-repeat.json)

**旧离线音乐升级。** [首次](../output/continuity/ship-offline/offline-legacy-upgrade-checks.json)没传入旧脚本目录，页面使用新存储，未进入升级操作。补上 6065efb 的离线库和服务工作线程，先存入 Blob 并确认缓存版本 3，切换到缓存版本 4，断网重载后实际播放，再删除。三次均通过。[第一次](../output/continuity/ship-upgrade-1/offline-legacy-upgrade-checks.json) · [第二次](../output/continuity/ship-upgrade-2/offline-legacy-upgrade-checks.json) · [第三次](../output/continuity/ship-upgrade-3/offline-legacy-upgrade-checks.json)

## 反查页面和条件入口

本轮从 [8 个入口、140 个固定标记和 15 处动态声明](../output/continuity/source-final/source-inventory.json)反查。主路径操作日志直接覆盖 98 个固定标记，专项回放补齐 42 个。固定标记包括重复入口共用的动作名和弹窗标识。[逐项位置和用例](../output/continuity/evidence/control-lookup.json)和[补充执行目录](../output/continuity/evidence/supplementary.json)可交叉查找。动态声明含选择器、序号和房间标识，不按独立按钮重复计数。

| 页面 | 路径与复核点 | 证据 |
| --- | --- | --- |
| [app/page.tsx](../app/page.tsx) | 首页路由渲染和站内入口，核对生产构建及本地根响应 | [记录](../output/continuity/verified-heartbeat/stages.log) |
| [public/join.html](../public/join.html) | 邀请缺失、无效口令和进房分支，拒绝后留在原房 | [记录](../output/continuity/evidence/supplementary.json) |
| [public/local.html](../public/local.html) | 本机房间首次载入失败，重试恢复 | [记录](../output/continuity/evidence/supplementary.json) |
| [public/lyrics-embed.html](../public/lyrics-embed.html) | 嵌入歌词的键盘滚动和回到跟随 | [记录](../output/continuity/evidence/supplementary.json) |
| [public/lyrics-preview.html](../public/lyrics-preview.html) | 独立歌词页打开、返回和焦点 | [记录](../output/continuity/evidence/supplementary.json) |
| [public/music.html](../public/music.html) | 主应用的账号、播放、房间、歌单、个人与设置 | [记录](../output/continuity/evidence/controls.html) |
| [public/offline.html](../public/offline.html) | 本地音频、断复网与旧版 Blob 升级，播放后删除 | [记录](../output/continuity/ship-upgrade-1/offline-legacy-upgrade-checks.json) |
| [public/open-source.html](../public/open-source.html) | 从关于页进入开源说明并返回 | [记录](../output/continuity/evidence/flows/secondary-settings-source-and-account-dialogs.json) |

| 动态位置 | 交互或条件 | 实测对应项 |
| --- | --- | --- |
| [public/app.js 第 1722 行](../public/app.js#L1722) | 搜索行按范围决定播歌或房间点歌 | 05、09、23 |
| [public/app.js 第 1865 行](../public/app.js#L1865) | 携带当前房间标识的作用域 | 20、23、24 |
| [public/app.js 第 2500 行](../public/app.js#L2500) | 关闭弹层后查找原动作恢复焦点 | 06、21、25 |
| [public/mobile-shell.js 第 64 行](../public/mobile-shell.js#L64) | 通用菜单项和弹层展开状态 | 14、18、25 |
| [public/mobile-shell.js 第 541 行](../public/mobile-shell.js#L541) | 从个人设置子页返回 | 21、25 |
| [public/mobile-shell.js 第 605 行](../public/mobile-shell.js#L605) | 带搜索范围的页头入口 | 08、15、19 |
| [public/mobile-shell.js 第 1077 行](../public/mobile-shell.js#L1077) | 房间头部和成员操作 | 20、22、23 |
| [public/mobile-shell.js 第 1217 行](../public/mobile-shell.js#L1217) | 内容区行尾跳转按钮 | 05、14、25 |
| [public/mobile-shell.js 第 1393 行](../public/mobile-shell.js#L1393) | 按来源决定添加动作 | 14、15、19 |
| [public/mobile-shell.js 第 1406 行](../public/mobile-shell.js#L1406) | 列表选择与行内菜单动作 | 14、15、17 |
| [public/mobile-shell.js 第 1947 行](../public/mobile-shell.js#L1947) | Android 房间页签的返回焦点 | 320 和 1440 px 下直接点击、Enter 和模拟返回 |
| [public/mobile-shell.js 第 2038 行](../public/mobile-shell.js#L2038) | 音乐库二级视图的触发点恢复 | 14、15、17 |
| [public/offline-library.js 第 188 行](../public/offline-library.js#L188) | 离线列表键盘选项和焦点 | 02 与独立离线页 |
| [public/room-recaps-ui.js 第 116 行](../public/room-recaps-ui.js#L116) | 按序号把回顾曲目加入待播 | 房间回顾和历史操作专项 |
| [public/room-recaps-ui.js 第 162 行](../public/room-recaps-ui.js#L162) | 刷新回顾后恢复对应曲目的焦点 | 房间回顾专项 |

## 收藏结果、重试和多标签

[逐次数据](../output/continuity/evidence/favorites.json) · [歌曲菜单对照](../output/continuity/evidence/gallery.html#favorite-glass) · [两个标签页](../output/continuity/evidence/gallery.html#favorite-tabs) · [复验脚本](../scripts/verify-favorites-continuity.mjs) · [客户端边界](../tests/favorites-continuity.test.js) · [接口兼容](../tests/api.test.js)

同一用户连续收藏第 7、8 首，服务端都已保存。先返回第 8 首的整份收藏列表，再交付第 7 首较早的列表，当前页就会丢掉第 8 首。更容易误操作的是收藏第 9 首后确认丢失，页面仍显示「收藏」，再点一次会删掉刚保存的歌曲。两个标签页同时从空心图标点收藏时也会抵消。普通歌曲和 B 站视频共用同一份列表，交错回包会发生一样的覆盖。

现在同一页面只将收藏写入按顺序发送，播放、暂停、换歌不排在这条队列里。新请求在点击时确定想要的结果。服务端重复收到同一意图，不会反向切换或把已有项目移到最前面。旧客户端省略意图时继续切换。沿用收藏列表原有次序、500 项容量和账号隔离，不改表。加入新项目仍须校验来源。没有加第二个收藏入口。

- 连接中断、响应不可读时，普通歌曲只额外核对一次本账号的收藏结果。保存已发生时不必重按。查不到或仍未保存时保留原错误，可在原位重试。明确的拒绝不会自动重发。旧请求排队期间如果账号或播放环境已变化，直接作废。
- 同一浏览器的页面之间仅发送变更提示，不传账号、歌名、链接或列表。收到提示的页面独立向本机服务核对当前账号，旧的查询不得撤销更新的保存。浏览器禁用跨标签通信时，当前页仍可正常使用，另一页需重新加载才能取得新结果。没有实现跨设备实时推送。

### 起点逐例

| 入口和原始记录 | 迟到回包 | 确认丢失 | 双页收藏 | 另一页看到第 12 首 | 重开 | 完成情况 |
| --- | --- | --- | --- | --- | --- | --- |
| [Chromium · 经典](../output/continuity/favor-start/chromium/favorites.json) | 失败 | 失败 | 失败 | 失败 | 通过 | 已跑完 |
| [Chromium · 玻璃](../output/continuity/favor-start/chromium/favorites.json) | 失败 | 失败 | 失败 | 失败 | 通过 | 已跑完 |
| [WebKit · 经典](../output/continuity/favor-start/webkit/favorites.json) | 失败 | — | — | — | — | TimeoutError |
| [WebKit · 玻璃](../output/continuity/favor-start/webkit/favorites.json) | 失败 | — | — | — | — | TimeoutError |

起点的 WebKit 两种外观均在迟到回复后再次展开菜单时等待超时。另一次[较早试验](../output/continuity/favor-base/webkit/favorites.json)也停在这里。未执行的步骤没有列为通过。重开核对的是最后一次操作后的实存列表，不能证明此前误取消的歌曲已经恢复。

### 完整操作复验

| 版本与记录 | 连续两首 | 确认丢失 | 拒绝时未改 | 重试成功 | 双页收藏 | 双页取消 | 另一页同步 | 重开 | 播放不受扰 | 视频加歌曲 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 起点 [C](../output/continuity/favor-start/chromium/favorites.json) · [W](../output/continuity/favor-start/webkit/favorites.json) | 0 / 4 | 0 / 2 | 2 / 2 | 2 / 2 | 0 / 2 | — | 0 / 2 | 2 / 2 | 2 / 2 | 0 / 4 |
| 修正菜单后 [C](../output/continuity/favor-before/chromium/favorites.json) · [W](../output/continuity/favor-before/webkit/favorites.json) | 0 / 4 | 0 / 4 | 4 / 4 | 4 / 4 | 0 / 4 | — | 0 / 4 | 4 / 4 | 4 / 4 | — |
| 中间版 1 [C](../output/continuity/favor-done-1/chromium/favorites.json) · [W](../output/continuity/favor-done-1/webkit/favorites.json) | 4 / 4 | 4 / 4 | 4 / 4 | 4 / 4 | 4 / 4 | 4 / 4 | 4 / 4 | 4 / 4 | 4 / 4 | 4 / 4 |
| 中间版 2 [C](../output/continuity/favor-done-2/chromium/favorites.json) · [W](../output/continuity/favor-done-2/webkit/favorites.json) | 4 / 4 | 4 / 4 | 4 / 4 | 4 / 4 | 3 / 3 | 3 / 3 | 3 / 3 | 3 / 3 | 4 / 4 | 4 / 4 |
| 中间版 3 [C](../output/continuity/favor-done-3/chromium/favorites.json) · [W](../output/continuity/favor-done-3/webkit/favorites.json) | 4 / 4 | 4 / 4 | 4 / 4 | 4 / 4 | 4 / 4 | 4 / 4 | 4 / 4 | 4 / 4 | 4 / 4 | 4 / 4 |
| 候选 1 [C](../output/continuity/favor-current-1/chromium/favorites.json) · [W](../output/continuity/favor-current-1/webkit/favorites.json) | 4 / 4 | 4 / 4 | 4 / 4 | 4 / 4 | 4 / 4 | 4 / 4 | 4 / 4 | 4 / 4 | 4 / 4 | 4 / 4 |
| 候选 2 [C](../output/continuity/favor-current-2/chromium/favorites.json) · [W](../output/continuity/favor-current-2/webkit/favorites.json) | 4 / 4 | 4 / 4 | 4 / 4 | 4 / 4 | 4 / 4 | 4 / 4 | 4 / 4 | 4 / 4 | 4 / 4 | 4 / 4 |
| 候选 3 [C](../output/continuity/favor-current-3/chromium/favorites.json) · [W](../output/continuity/favor-current-3/webkit/favorites.json) | 4 / 4 | 4 / 4 | 4 / 4 | 4 / 4 | 4 / 4 | 4 / 4 | 4 / 4 | 4 / 4 | 4 / 4 | 4 / 4 |

C 和 W 各含两种外观，分别代表 Chromium 与 WebKit，360 × 730 触摸视口。每格为通过数 / 实测数。表中「修正菜单后」为收藏逻辑仍旧的中间版，可以完整观察两种浏览器的迟到回复和确认丢失。候选不再放行乱序的写入，表中保留相同的按键间隔与首份回包限制，另核对第二次网络写入是否等到首份回复。首条回复在第二次点击后继续等待约 420 毫秒，设 5.2 秒的试验保护上限。试验保护上限与产品重试无关。

- 从空收藏开始，先确认歌单中没有已收藏的歌曲。再检查两首依次保存、确认丢失、503 拒绝、重试、取消、两页同时收藏、两页同时取消、另一标签页收到更新、重新载入并从歌单原入口进入。对照可见菜单标签、原生按钮状态、页面保存列表与服务器实际列表。提交被拒时还检查真实错误提示。播放从首项一直观察到单页操作结束，对比曲目播放版本、暂停标志和媒体时间，然后主动暂停并打开第二个标签页。
- 视频从「我的音乐」进入「收藏的 B 站视频」，在「添加链接」中提交隔离样例。接口已经保存视频但尚未交付回复时，通过同一个播放客户端收藏当前歌曲。核对按钮等待状态、成功后输入清空、视频与歌曲实际保存顺序。视频信息来自本地夹具，未连接真实 B 站。

候选普通歌曲共 12 场，120 个阶段。第一份回包实测延后 708–2047 毫秒。确认丢失后还需要手动重按收藏的场次为 0。
中间版 4bc75a2 的第二轮 WebKit 玻璃主题在六个阶段通过后，进入双标签操作时超时。保留[该次原始结果](../output/continuity/favor-done-2/webkit/favorites.json)。另外在[同轮 WebKit 早期尝试](../output/continuity/favor-done-2-early/webkit/favorites.json)和[Chromium 早期尝试](../output/continuity/favor-done-2-early/chromium/favorites.json)中各有一次普通曲目未进入正式检查阶段。没有把未完成的步骤记作通过。中间版和交付版分别列出，图集中用交付版作对照。

Android 16 模拟器另用系统触摸打开曲目菜单，两主题分别实测空状态、两次快速点击、回复丢失、拒绝、重试、取消和重新进入。在客户端请求完成后人为延迟交付或抛出网络错误，真实保存交给本机 HTTPS 服务，再用独立请求读取。拒绝由测试包装器在请求前返回。见[14 个检查阶段](../output/continuity/android/saved/favorites/favorites.json)与[系统触摸脚本](../output/continuity/android/favorites-device.mjs)。

### 单列的启动失败和复查

收藏修复后的 `6f671dd` 有两场未进入收藏操作。12 月 13 日 05 时 58 分至 59 分（北京时间），[Chromium 玻璃](../output/continuity/favor-done-2-early/chromium/favorites.json) 和 [WebKit 经典](../output/continuity/favor-done-2-early/webkit/favorites.json) 在准备三首曲目的 `queue` 步骤抛出错误。各自的收藏写入和校验阶段都是 0。那轮其余 6 场完成并通过。同期 [Android 双人测试](../output/continuity/history-6f671dd/android/saved/rooms-wav-initial/2-classic/room.json) 的桌面同伴 30 秒内未完成 HTTPS 首屏加载，尚未建房。原记录只定位到准备步骤，分不清搜索还是加入待播失败。这三次都保留，原因未定。当时已按同条件重做第二轮，另两轮及重做均通过。上表的候选三整轮随后用慢定位修复版重新执行。

交叉检查了 [并行的控制连接组](../output/continuity/history-6f671dd/candidate-favorite-1/control.json)，从 12-13 05:56:37.684 至 12-13 05:59:46.685 共 946 次取样，每次 8 个播放元素，最长取样间隔 203 毫秒。那组持续有响应。无法据此推断其他连接当时也畅通。

增加 [逐请求观测](../output/continuity/startup-trace/starts.json) 和 [汇总](../output/continuity/evidence/startup.json)，只留请求分类、耗时、响应状态和测试阶段。在另一对本机端口使用相同的 HTTPS 夹具与桌面登录步骤。普通歌曲路径则用两浏览器分别复跑搜索、三次入队、当前曲与余下两首的次序、启动和媒体时钟。下表为额外的准备步骤复查，不重复计入收藏或双人共听通过数。

| 流程 | 完成 / 尝试 | 首屏加载 | 搜索请求 | 单次入队 | 从启动到验证结束 |
| --- | --- | --- | --- | --- | --- |
| HTTPS 桌面同伴 | 16 / 16 | 2015 / 2015 | — | — | 2676 / 2676 |
| Chromium 经典 | 8 / 8 | 351 / 351 | 26 / 26 | 126 / 139 | 1688 / 1688 |
| Chromium 玻璃 | 8 / 8 | 292 / 292 | 14 / 14 | 67 / 93 | 1645 / 1645 |
| WebKit 经典 | 8 / 8 | 483 / 483 | 30 / 30 | 100 / 114 | 1987 / 1987 |
| WebKit 玻璃 | 8 / 8 | 336 / 336 | 31 / 31 | 115 / 131 | 1958 / 1958 |

单位为毫秒，每格是成功样本的 P95 / 最慢一次。首屏从开始观察页面算至 load，HTTPS 含测试账号注册等待。搜索与入队从请求发出算至收到响应头。启动总耗时含测试环境准备。校准脚本最初把当前曲也计入待播，三次成功响应后断言失败。校准时改为分别核对当前曲和余下两首的 ID 与次序，保留 [校准记录](../output/continuity/startup-probe/starts.json)。


## 补充场景

| 入口 | 触发与期望 | 结果及边界 |
| --- | --- | --- |
| [音乐库切页](../output/continuity/evidence/controls.html#collection-transition) | 窄屏和常规宽度进出详情，减少动效再做一次 | 转场期间没有重复页头，结束回到列表。8 组脚本通过 |
| [沉浸播放器](../output/continuity/evidence/controls.html#player-tinted) | 同首歌进入封面页，检查透明控制层和颜色 | 按键常驻，封面取色与控制层可见。4 组脚本通过 |
| [迷你进度](../output/continuity/evidence/controls.html#mini-progress-edge) | 常规进度条与原渐变互切 | 两种材质保留进度和对应显示。4 组脚本通过 |
| [长列表](../output/continuity/evidence/controls.html#list-overflow) | 滚向末项，检查底部工具栏和行尾入口 | 能到达最后一项。4 组脚本通过 |
| [公共材质](../output/continuity/evidence/controls.html#material-delta-audit) | 同一动作跨外观对照 | 两种材质的入口可操作。4 组脚本通过 |
| [图形上下文](../output/continuity/evidence/controls.html#runtime-glass-loss) | 运行中丢失，等待降级后点控制，再恢复 | 降级仍能点击，恢复后重新挂载。1 组脚本通过 |
| [播放中换主题](../output/continuity/evidence/controls.html#theme-continuity) | 同一个音轨播放时切界面 | 原媒体时钟继续推进。2 组脚本通过 |
| [设置同步](../output/continuity/evidence/controls.html#theme-browser) | 切玻璃、跨标签、刷新、资源失败及重试 | 设置保留，关闭清理，失败有回退。1 组脚本通过 |
| [主题内层](../output/continuity/evidence/controls.html#theme-nested) | 逐项切换外观实验和进度显示 | 实验不覆盖原有主题选择。2 组脚本通过 |
| [滚动播放](../output/continuity/evidence/controls.html#scroll-playback) | 切换外观时往返滚动并检查播放器 | 滚动期间仍能控制播放。2 组脚本通过 |
| [暗色降级](../output/continuity/evidence/controls.html#scroll-dark) | 暗色下禁用图形能力并滚动 | 基础控件及文字仍显示。2 组脚本通过 |
| [共听回顾](../output/continuity/evidence/controls.html#room-recaps-browser) | 刷新、展开历史、重加旧曲并投票 | 刷新焦点可恢复，两端从头播放归档歌曲。2 组脚本通过 |
| [房间到期](../output/continuity/evidence/controls.html#room-expiry) | 推进隔离时钟到过期阈值，复用口令 | 旧邀请拒绝，原房不受影响，新邀请可用。2 组脚本通过 |
| [房间条件入口](../output/continuity/evidence/controls.html#room-hidden-controls) | 邀请横幅、房间歌单、双端同时编辑 | 关闭横幅不离房，未提交草稿与焦点保留。2 组脚本通过 |
| [反馈与协议](../output/continuity/evidence/controls.html#feedback-consent) | 定位来源，先让提交失败再重试，跨标签限制频率并撤回协议 | 可重试，实际写入隔离接收端，撤回同步退出。4 组脚本通过 |
| [B 站链接](../output/continuity/evidence/controls.html#bilibili-extra) | 错链接、搜索失败重试、试听、加入队列与收藏 | 测试音频能解码，加入后结束试听。4 组脚本通过 |
| [平台授权卡](../output/continuity/evidence/controls.html#platform-card-actions) | 模拟连接、查询、重连和取消 | 状态和操作匹配，未使用真实授权。4 组脚本通过 |
| [换来源](../output/continuity/evidence/controls.html#source-versions) | 独听选择同曲来源，先失败再重试 | 可重试并选择对应版本。1 组脚本通过 |
| [独立页面](../output/continuity/evidence/controls.html#standalone_full-check) | 本机房间失败重试、歌词、关于和离线页 | 独立页面可恢复并返回。1 组脚本通过 |
| [邀请与离线](../output/continuity/evidence/controls.html#standalone_edges) | 错误邀请、断网、复网和缓存 | 出错仍能回到有效入口。1 组脚本通过 |
| [屏幕尺寸](../output/continuity/evidence/controls.html#layout-variants) | 切手机、平板和桌面窗口并滚动 | 宽度覆盖与主要入口布局检查通过。4 组脚本通过 |
| [布局断点](../output/continuity/evidence/controls.html#boundary-audit) | 断点两侧和矮窗口，核对导入界面及弹层 | 容器与操作区断言通过。4 组脚本通过 |
| [播放选择](../output/continuity/evidence/controls.html#playback-choices) | 逐层检查播放选项、睡眠和音质 | 可选择并返回上层。4 组脚本通过 |
| [播放控制](../output/continuity/evidence/controls.html#playback-controls) | 操作进度、音量和播放选项 | 显示状态与操作一致。4 组脚本通过 |
| [音乐库补测](../output/continuity/evidence/controls.html#library-extra) | 收藏、历史和重复整理 | 状态可重新读取。4 组脚本通过 |
| [歌单菜单](../output/continuity/evidence/controls.html#collection-menu-extra) | 长歌单末行和整理入口 | 能从深层返回列表。4 组脚本通过 |
| [每日推荐](../output/continuity/evidence/controls.html#daily-extra) | 模拟登录过期、空结果、失败和迟到回包 | 重试后可用，旧推荐不能覆盖新结果。4 组脚本通过 |
| [嵌套入口](../output/continuity/evidence/controls.html#nested-edge) | 进入深层弹窗和平台验证状态，检查触控与返回 | 操作中心可命中，状态可取消。4 组脚本通过 |
| [平台卡对比度](../output/continuity/evidence/controls.html#pa-contrast) | 检查平台操作和提示在两主题下的显示 | 脚本范围内对比度通过。4 组脚本通过 |
| [播放外观子页](../output/continuity/evidence/controls.html#nested-playback-appearance) | 从播放设置进入外观选项，再逐层返回 | 嵌套选项和返回正常。2 组脚本通过 |
| [离线旧库](../output/continuity/evidence/controls.html#offline-legacy-upgrade) | 旧版本存储本地 Blob，升级后再播放和移除 | 升级后仍能解码并删除。3 组脚本通过 |
| [房间分栏](../output/continuity/evidence/controls.html#tabs-) | 320 和 1440 px 分别点击一起听、房间及系统返回 | 模拟 Android 分支的 Enter、点击和返回焦点均正常。2 组脚本通过 |
| [横屏 40 首](../output/continuity/evidence/controls.html#window) | 实际调整 Chromium 窗口，展开搜索后滚至末项加入 | 确认写入第 40 首，同房状态可见。1 组脚本通过 |

用例按启动脚本分组，同一脚本可能覆盖多个界面。通过的命中记录与失败样本分开保留。Chrome 直接改模拟视口后横屏滚轮的失败详见[限制与复验](tongpin-continuity-acceptance.zh-CN.md)。
