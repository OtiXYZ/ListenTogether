# 同频 · 液态玻璃与共用控件

[验收总表](tongpin-continuity-acceptance.zh-CN.md) · [浏览画面对照](../output/continuity/evidence/gallery.html) · [全站操作清单](tongpin-continuity-paths.zh-CN.md) · [Android 系统与 WebView 对照](tongpin-continuity-android.zh-CN.md)

## 怎样判断画面和操作

用相同数据分别选经典和液态玻璃。除了看截图，还检查手指落点、键盘焦点、事件顺序、最终请求、持久化内容、当前音频与媒体时间。画廊标明左右两栏是修复前后、两种主题，还是同个状态的两条截图通道。未执行的环境不作推断。起点为 `74b85f6`。独立功能回归会同时保留中间版本和更早的反例。

先处理能中断播放、关闭错误页面、点到别的歌或丢失输入的缺陷。封面、搜索和列表的状态逻辑由两种主题共用。材质适配集中在 [React 适配层](../components/tongpin-glass/index.tsx)、[资源加载](../public/liquid-glass-ui.js)与[玻璃样式](../public/liquid-glass-ui.css)。原有颜色、实验项和经典主题保留。未改动玻璃引擎、生成文件或另造渲染器。

## 1　登录、键盘与搜索

窄屏标题原来会挤成三行，平台标记伸出顶部区域。两栏布局中，短屏的唱片可能盖住标记。调整标题断行、字号、唱片相对尺寸和文案留白。检查 320、360、390、519、520、521、650、651、768、1024、1180 和 1440 px，另验证键盘操作。表内间距是装饰区域下沿到最后一排平台标记的距离，单位为 CSS px。负数表示被裁。两栏布局还单测可见唱片与文案是否重叠。

| 引擎 | 320 标题行数 | 320 间距 | 650 间距 | 通过数 | 记录 |
| --- | --- | --- | --- | --- | --- |
| Chromium | 3 → 2 | -11.3 → 41.1 | 2.9 → 11.4 | 12 / 26 → 26 / 26 | [起点](../output/continuity/effects-start/chromium/controls.json) · [候选](../output/continuity/latest/glass-controls/chromium/controls.json) · [320](../output/continuity/evidence/gallery.html#login-320-chromium) · [651](../output/continuity/evidence/gallery.html#login-651-chromium) |
| WebKit | 3 → 2 | -11.3 → 41.1 | 2.9 → 11.4 | 12 / 26 → 26 / 26 | [起点](../output/continuity/effects-start/webkit/controls.json) · [候选](../output/continuity/latest/glass-controls/webkit/controls.json) · [320](../output/continuity/evidence/gallery.html#login-320-webkit) · [651](../output/continuity/evidence/gallery.html#login-651-webkit) |

[登录与键盘用例](../scripts/verify-glass-controls.mjs)包含两种主题。初测只按标记和标题检查。上表两版都重新使用了包含唱片边缘的相同检查。

搜索原来只从视口顶部留 24 px。模拟 50 px 顶部安全区时，关闭和操作区偏高。现在在安全区内布局，末行还能滚出来。另一个故障是旧选择晚到会关闭刚新开的搜索，或把最后一次点选覆盖。现在按搜索会话和输入版本判断能否关闭，选择请求串行处理。已在服务器收到的第一笔写入不重放，后续只执行最后一次有效选择。点选 A → B → A 时，第一笔就是最终意图。先按系统暂停，搜索不替用户恢复播放。

下表的尺寸检查仅比较两套脚本都有的 10 种视口，每套主题各跑一次。操作列另列触摸末行选歌并归还焦点、慢选歌中换查询、关闭重进、连续选三首、反选首曲和系统暂停。核对实际解码来源、当前标题、时间推进和搜索框内容。

| 引擎 | 尺寸与命中 | 412 px 顶边 | 首个动作宽高 | 真实操作 | 记录 |
| --- | --- | --- | --- | --- | --- |
| Chromium | 0 / 20 → 20 / 20 | 24 → 74 | [36, 44] → [44, 44] | 12 / 12 | [起点](../output/continuity/base/search2/chromium/search.json) · [候选](../output/continuity/last-check/search/chromium/search.json) · [画面](../output/continuity/evidence/gallery.html#search-chromium) |
| WebKit | 0 / 20 → 20 / 20 | 24 → 74 | [36, 44] → [44, 44] | 12 / 12 | [起点](../output/continuity/base/search2/webkit/search.json) · [候选](../output/continuity/last-check/search/webkit/search.json) · [画面](../output/continuity/evidence/gallery.html#search-webkit) |

[回归脚本](../scripts/verify-search-safe-area.mjs) · [中间轮 WebKit](../output/continuity/review/search-safe-area/webkit/search.json)出现过一次正确曲目已载入、1.8 秒时媒体时间仍为零的失败。保留该样本，未降低起播要求。另三轮复测见 [第一轮](../output/continuity/validated/search-1/webkit/search.json)、[第二轮](../output/continuity/validated/search-2/webkit/search.json)、[第三轮](../output/continuity/validated/search-3/webkit/search.json)。

## 2　输入法、资源故障、切换与释放

Chromium 使用输入法合成接口，输入「同频」后保持拼音 ting 尚未提交，由另一标签切换主题，再提交「听」。旧适配层重挂输入框后补焦，光标虽然回来，拼音已被提前提交，得到「同频ting听」。现用原子移动保留编辑器，缺少该接口的旧 WebView 等失焦再移动。正反向和模拟旧接口都应得到「同频听」。WebKit 只检查焦点、值和选区，未模拟原生输入法。手机第三方输入法仍需真机。

玻璃资源请求如果一直挂起，原页面得不到加载失败通知。现在 8 秒后保留基础控件并显示原有重试入口，重试使用新请求标识。旧响应随后成功或失败都不应覆盖新选择。分别阻止主样式和脚本，检查手动重试后资源数量与音频是否改变。

| 引擎 | 旧常规检查 | 旧挂起检查 | 候选全部检查 | 样式 / 脚本出现重试的实测毫秒 | 记录 |
| --- | --- | --- | --- | --- | --- |
| Chromium | 5 / 7 | 0 / 2 | 15 / 15 | 8388 / 8380 | [输入前](../output/continuity/base/lifecycle/chromium/lifecycle.json) · [挂起前](../output/continuity/base/holding/chromium/lifecycle.json) · [候选](../output/continuity/latest/glass-lifecycle/chromium/lifecycle.json) · [输入](../output/continuity/evidence/gallery.html#type-chromium) · [样式](../output/continuity/evidence/gallery.html#css-chromium) · [脚本](../output/continuity/evidence/gallery.html#js-chromium) |
| WebKit | 6 / 6 | 0 / 2 | 14 / 14 | 8392 / 8393 | [输入前](../output/continuity/base/lifecycle/webkit/lifecycle.json) · [挂起前](../output/continuity/base/holding/webkit/lifecycle.json) · [候选](../output/continuity/latest/glass-lifecycle/webkit/lifecycle.json) · [输入](../output/continuity/evidence/gallery.html#type-webkit) · [样式](../output/continuity/evidence/gallery.html#css-webkit) · [脚本](../output/continuity/evidence/gallery.html#js-webkit) |

[切换与资源回归](../scripts/verify-glass-lifecycle.mjs)在播放中反复切换外观、打开设置、操作开关和关闭弹层共 12 轮。比较第 1 和第 12 轮，避免把首次加载脚本和框架的常驻内存当成每轮增长。动画帧是探针仍在等待的帧回调数。Chromium 在主动回收后测监听器、DOM 和 JS 堆，WebKit 未取得同口径内存。下表每处箭头分别连接相同状态的首末观测。

| 引擎 | 开启画布 | 关闭画布 / 外壳 | 关闭待执行帧 | 监听器 | 节点 | 堆 MiB | 媒体秒 / 实测秒 | 异常事件 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Chromium | 34 → 34 | 0 → 0 / 0 → 0 | 0 → 0 | 215 → 215 | 1543 → 1544 | 7.02 → 7.59 | 12.44 / 12.44 | 0 |
| WebKit | 34 → 34 | 0 → 0 / 0 → 0 | 0 → 0 | 未采集 | 未采集 | 未采集 | 18.13 / 18.24 | 0 |

堆大小会波动。12 轮只能说明本次复测是否出现累积，不能替代整日内存分析。切换中检查了暂停、重新加载、等待和错误事件。WebGL2 能力关闭、资源加载失败、运行中丢失图形上下文、禁止存储是四种单独的条件。

| Chromium 视口 | 丢失前命中 | 丢失后命中 | 恢复后命中 | 降级横向溢出 | 视觉缩放 |
| --- | --- | --- | --- | --- | --- |
| 1440 × 860 | 9 | 9 | 9 | 0 | 1.25 |
| 390 × 760 | 9 | 9 | 9 | 0 | 1.25 |

[图形上下文的运行时断开、恢复与菜单](../output/continuity/ship-ui/runtime-glass-loss-current.json) · [首次加载、取消、刷新与跨标签](../output/continuity/ship-ui/theme-browser.json) · [窄屏降级截图](../output/continuity/ship-ui/runtime-glass-current-390-lost-controls.png)

[手机开关绘制前后](../output/continuity/evidence/gallery.html#context-390) · [桌面开关绘制前后](../output/continuity/evidence/gallery.html#context-1440)

| 引擎 | 切换前后媒体秒数 | 播放与偏好 | 嵌套面板 | 暗色降级 |
| --- | --- | --- | --- | --- |
| Chromium | 0.212 → 0.634 | [音轨、元素与禁用写入](../output/continuity/ship-ui/theme-continuity-chromium.json) | [授权与退出框](../output/continuity/ship-ui/theme-nested-chromium.json) | [无 WebGL2 的暗色滚动](../output/continuity/ship-ui/scroll-dark-fallback-chromium.json) |
| WebKit | 0.212 → 0.85 | [音轨、元素与禁用写入](../output/continuity/ship-ui/theme-continuity-webkit.json) | [授权与退出框](../output/continuity/ship-ui/theme-nested-webkit.json) | [无 WebGL2 的暗色滚动](../output/continuity/ship-ui/scroll-dark-fallback-webkit.json) |

当前页面不能写偏好时，仍可选主题和进度样式，刷新按可用的存储或默认值恢复。确认框、授权面板遇到另一标签切换外观时，检查弹层保持、取消与焦点。缩放测试模拟浏览器视觉缩放，无法替代真实系统字体放大、软键盘和辅助技术的整机测试。

## 3　按住控件、换页与列表底部

首页曾在远端点歌时重建内容。列表即便回到同一个数字滚动位置，手指按下的按钮也已经是旧节点。现保留滚动容器，按区块更新变化的内容。按下搜索或榜单切换时，在另一端点歌，再抬手。另一次滚到 120 px 后让另一端点歌，检查节点和位置。每个浏览器、每种主题各一轮三场景。另做榜单请求恰好返回时同一按钮的按下和释放，检查平台、列表内容和第二次打开后的偏好。

| 引擎 | 另一端操作期间 | 节点与滚动 | 本页慢请求期间 | 按键和保存 |
| --- | --- | --- | --- | --- |
| Chromium | 0 / 6 → 6 / 6 | [起点](../output/continuity/home-update/before-chromium.json) · [候选](../output/continuity/latest/home-chromium.json) | 0 / 2 → 2 / 2 | [起点](../output/continuity/chart-check/chromium/checks.json) · [候选](../output/continuity/latest/chart-press/chromium/checks.json) |
| WebKit | 0 / 6 → 6 / 6 | [起点](../output/continuity/home-update/before-webkit.json) · [候选](../output/continuity/latest/home-webkit.json) | 0 / 2 → 2 / 2 | [起点](../output/continuity/chart-check/webkit/checks.json) · [候选](../output/continuity/latest/chart-press/webkit/checks.json) |

[远端更新用例](../scripts/verify-home-continuity.mjs) · [榜单用例](../scripts/verify-chart-press.mjs)

在 393 × 840 的 WebKit 页面滑到双行歌名的最后一首。默认的预估行高不足，最后一行在指针落下前由 y=639 移到 671，另一个列表由 615 移到 678，中心点落在底栏。短列表改为直接布局，长列表保留按需排版并为双行预留稳定高度。检查第 45 首的菜单、Esc、收藏和取消收藏、存到歌单再取消，纵横屏切换后仍须能选中最后一项。旧样本见[按下时的坐标变化](../output/continuity/list-interaction/classic-0.log)与[可见布局对照](../output/continuity/list-interaction/classic-1.log)。两段记录是定位试验。

640 × 320 的横屏菜单可用高度仅 140.08 px，旧弹层高 234 px，底端到了 406 px。现按组件给出的可用高度扣除边框和内边距，保留玻璃表面，列表内部滚动。记录见[原尺寸](../output/continuity/geometry/webkit-0.log)和[菜单回归脚本](../scripts/verify-collection-menu.mjs)。

| 引擎 | 主题 | 最小操作高度 | 横屏菜单高度 | 底边 y | 焦点与队列末项 | 记录 |
| --- | --- | --- | --- | --- | --- | --- |
| Chromium | 经典 | 44 | 190 | 198 | 通过 | [回执](../output/continuity/latest/collection-menu/chromium/menus.json) · [画面](../output/continuity/evidence/gallery.html#menu-chromium) |
| Chromium | 玻璃 | 44 | 140.81 | 311.81 | 通过 | [回执](../output/continuity/latest/collection-menu/chromium/menus.json) · [画面](../output/continuity/evidence/gallery.html#menu-chromium) |
| WebKit | 经典 | 44 | 190 | 198 | 通过 | [回执](../output/continuity/latest/collection-menu/webkit/menus.json) · [画面](../output/continuity/evidence/gallery.html#menu-webkit) |
| WebKit | 玻璃 | 44 | 140.08 | 312.08 | 通过 | [回执](../output/continuity/latest/collection-menu/webkit/menus.json) · [画面](../output/continuity/evidence/gallery.html#menu-webkit) |

### 正在看的那首歌能否继续操作

在 320 px 的列表和 640 × 320 的横屏里打开第 45 首。玻璃菜单之前只取按钮标题，既没有沿用图标，也没有把歌名和「将打开对话框」传给读屏软件。经典菜单中已在下一首的操作，朗读名称仍是「下一首播放」。现在装饰图标、名称、停用与收藏状态都取自同一组原按钮，操作仍交给原按钮。没有新建队列、收藏数据或偏好项。

以 `933617c` 为改前对照。下面按横屏四个动作与加入待播后四个动作，共八次检查计数。通过要求每项有图标、可访问名称中的动作与文字完全一致、带正确歌名。另查收藏填色、存到歌单的弹窗语义、禁用动作不改变队列以及焦点。

| 浏览器 | 主题 | 图标 / 8 | 动作与歌名 / 8 | 证据 |
| --- | --- | --- | --- | --- |
| Chromium | 经典 | 8 → 8 | 7 → 8 | [改前](../output/continuity/menu-repeat-base/chromium/menus.json) · [候选](../output/continuity/latest/collection-menu/chromium/menus.json) · [已加入](../output/continuity/evidence/gallery.html#menu-icons-queued-chromium) · [横屏](../output/continuity/evidence/gallery.html#menu-icons-landscape-chromium) |
| Chromium | 玻璃 | 0 → 8 | 0 → 8 | [改前](../output/continuity/menu-repeat-base/chromium/menus.json) · [候选](../output/continuity/latest/collection-menu/chromium/menus.json) · [已加入](../output/continuity/evidence/gallery.html#menu-icons-queued-chromium) · [横屏](../output/continuity/evidence/gallery.html#menu-icons-landscape-chromium) |
| WebKit | 经典 | 8 → 8 | 7 → 8 | [改前](../output/continuity/menu-repeat-base/webkit/menus.json) · [候选](../output/continuity/latest/collection-menu/webkit/menus.json) · [已加入](../output/continuity/evidence/gallery.html#menu-icons-queued-webkit) · [横屏](../output/continuity/evidence/gallery.html#menu-icons-landscape-webkit) |
| WebKit | 玻璃 | 0 → 8 | 0 → 8 | [改前](../output/continuity/menu-repeat-base/webkit/menus.json) · [候选](../output/continuity/latest/collection-menu/webkit/menus.json) · [已加入](../output/continuity/evidence/gallery.html#menu-icons-queued-webkit) · [横屏](../output/continuity/evidence/gallery.html#menu-icons-landscape-webkit) |

**更新到达时的点击**

第 1 首结束、第 10 首被收藏、系统或用户把第 2 首跳到第 3 首，都不影响第 45 首的操作。原来的整页换新会丢掉已打开的菜单，按下到抬起之间到达更新也会让「存到歌单」没有反应。现在比较装饰前的歌单结构和每行原始内容，只替换确实改变的行。权限、曲名或动作本身变化，过期的按钮必须失效，不能用原动作反转新收藏状态。输入内容单独保留。第一次尝试混入了搜索词，导致筛选后首次收到更新仍误关一次，详见[首次尝试](../output/continuity/menu-filter-first/webkit/updates.json)。

用同一首 32 秒的隔离音频，拖到第 30 秒，等第 2 首真正起播。再在列表里搜「连续播放 45」，更新第 10 首的收藏，切到第 3 首。最后按下第 45 首的收藏按钮，在松手前收到这首歌已收藏的更新。重新打开应为「取消收藏」。再按住存到歌单，期间更新第 9 首，松手后应打开保存窗并能取消。每次观察菜单和行节点是否仍连接、位置及最后曲目。菜单修复前后采用同一脚本。对照列来自 `933617c`。

| 浏览器 | 主题 | 未变行保留 / 3 | 按住期间更新仍打开 / 1 | 最大位移 px | 改变本歌后的旧菜单 | 证据 |
| --- | --- | --- | --- | --- | --- | --- |
| Chromium | 经典 | 0 → 3 | 0 → 1 | 0 | 已失效，焦点归还 | [改前](../output/continuity/menu-press-before/chromium/updates.json) · [候选](../output/continuity/latest/collection-playback/chromium/updates.json) · [同场景对照](../output/continuity/evidence/gallery.html#menu-update-chromium) |
| Chromium | 玻璃 | 0 → 3 | 0 → 1 | 0 | 已失效，焦点归还 | [改前](../output/continuity/menu-press-before/chromium/updates.json) · [候选](../output/continuity/latest/collection-playback/chromium/updates.json) · [同场景对照](../output/continuity/evidence/gallery.html#menu-update-chromium) |
| WebKit | 经典 | 0 → 3 | 0 → 1 | 0 | 已失效，焦点归还 | [改前](../output/continuity/menu-press-before/webkit/updates.json) · [候选](../output/continuity/latest/collection-playback/webkit/updates.json) · [同场景对照](../output/continuity/evidence/gallery.html#menu-update-webkit) |
| WebKit | 玻璃 | 0 → 3 | 0 → 1 | 0 | 已失效，焦点归还 | [改前](../output/continuity/menu-press-before/webkit/updates.json) · [候选](../output/continuity/latest/collection-playback/webkit/updates.json) · [同场景对照](../output/continuity/evidence/gallery.html#menu-update-webkit) |

原始 `74b85f6` 上，[Chromium 两种主题](../output/continuity/menu-press-base/chromium/updates.json)均丢失点击，玻璃取消保存后还丢失焦点。[WebKit](../output/continuity/menu-press-base/webkit/updates.json)在经典主题筛选后再次打开超时，测试没有执行完，不计成四组。首次局部更新在未筛选歌单里的结果见[Chromium](../output/continuity/menu-updates-after/chromium/updates.json)及[WebKit](../output/continuity/menu-updates-after/webkit/updates.json)。复跑用[播放中的歌单脚本](../scripts/verify-collection-playback.mjs)。

### Android 返回顺序

WebView 向 window 本身派发返回事件。先注册的页面处理器先于后注册的菜单捕获监听器执行。等菜单处理返回时，详情可能已经不存在。现在页面先同步让已打开的玻璃菜单消费返回。普通弹框和页面导航仍走原来的回退逻辑。菜单关闭或销毁后移除处理器，验证关闭后再次返回可以离开。经典菜单沿用系统弹出层。

`74b85f6` 里，[玻璃第1次](../output/continuity/android/matched/menu-3/glass.json)、[玻璃第2次](../output/continuity/android/matched/menu-4/glass.json)、[玻璃第3次](../output/continuity/android/matched/menu-5/glass.json)都退掉了 45 首歌的详情。[经典对照](../output/continuity/android/matched/menu-5/classic.json)仍在最后一行。首轮强停再开回到登录页，另一次先被 40 px 高度的断言拦住，均未发系统返回，不计入这三次。中间版 `933617c` 的[事件顺序](../output/continuity/android/wired/menu-trace/glass.json)记录了触摸、返回前的行数、焦点和菜单状态。[原版和候选按键前后对照](../output/continuity/evidence/gallery.html#back-collection)。

| 测试 | 主题 | 播放第几首 | 菜单返回 / 3 | 保存框返回 / 3 | 歌单返回 / 3 | 证据 |
| --- | --- | --- | --- | --- | --- | --- |
| 静止 | 经典 | 未起播 | 3 | 3 | 3 | [回执](../output/continuity/android/saved/idle-menus/back.json) |
| 静止 | 玻璃 | 未起播 | 3 | 3 | 3 | [回执](../output/continuity/android/saved/idle-menus/back.json) |
| 系统下一首 | 经典 | 2 / 4 / 6 | 3 | 3 | 3 | [回执](../output/continuity/android/saved/next-menus/back.json) |
| 系统下一首 | 玻璃 | 3 / 5 / 7 | 3 | 3 | 3 | [回执](../output/continuity/android/saved/next-menus/back.json) |

列表调整前，从系统发下一首后，[先测的经典菜单就消失了](../output/continuity/android/menuback/next-before/back.json)，后续步骤未执行。[调整前后](../output/continuity/evidence/gallery.html#android-list-update)对照相同操作。按键使用 adb 向隔离模拟器发送。脚本为 [Android 歌单返回与系统换歌](../scripts/verify-android-collection-back.mjs)。

音乐库从列表进入详情，再返回。按动画时间固定进出进度，比较页头和正文位于前层的页面、标题、退出快照不可操作及焦点归还。中途立即反向，再检查快照是否移除。减少动态效果时不保留过场快照。另在设置页打开退出确认，正常播放进退动画、快速关闭、启用减少动态效果，核对遮罩、焦点和原设置页。

| 引擎 | 外观 | 前层与标题一致 | 切页 | 退出确认场景 | 记录 |
| --- | --- | --- | --- | --- | --- |
| Chromium | 经典 | 8 / 8 | [逐帧](../output/continuity/ship-ui/collection-transition/chromium-classic-after-no-preference-393-checks.json) · [减少动态](../output/continuity/ship-ui/collection-transition/chromium-classic-after-reduce-320-checks.json) | 6 | [确认框](../output/continuity/latest/confirm-stack/chromium/results.json) · [跨标签](../output/continuity/ship-ui/theme-nested-chromium.json) |
| Chromium | 玻璃 | 8 / 8 | [逐帧](../output/continuity/ship-ui/collection-transition/chromium-glass-after-no-preference-393-checks.json) · [减少动态](../output/continuity/ship-ui/collection-transition/chromium-glass-after-reduce-320-checks.json) | 6 | [确认框](../output/continuity/latest/confirm-stack/chromium/results.json) · [跨标签](../output/continuity/ship-ui/theme-nested-chromium.json) |
| WebKit | 经典 | 8 / 8 | [逐帧](../output/continuity/ship-ui/collection-transition/webkit-classic-after-no-preference-393-checks.json) · [减少动态](../output/continuity/ship-ui/collection-transition/webkit-classic-after-reduce-320-checks.json) | 6 | [确认框](../output/continuity/latest/confirm-stack/webkit/results.json) · [跨标签](../output/continuity/ship-ui/theme-nested-webkit.json) |
| WebKit | 玻璃 | 8 / 8 | [逐帧](../output/continuity/ship-ui/collection-transition/webkit-glass-after-no-preference-393-checks.json) · [减少动态](../output/continuity/ship-ui/collection-transition/webkit-glass-after-reduce-320-checks.json) | 6 | [确认框](../output/continuity/latest/confirm-stack/webkit/results.json) · [跨标签](../output/continuity/ship-ui/theme-nested-webkit.json) |

[Chromium 进入](../output/continuity/evidence/gallery.html#in-chromium) · [Chromium 返回](../output/continuity/evidence/gallery.html#out-chromium) · [Chromium 退出确认](../output/continuity/evidence/gallery.html#confirm-chromium-390) · [WebKit 进入](../output/continuity/evidence/gallery.html#in-webkit) · [WebKit 返回](../output/continuity/evidence/gallery.html#out-webkit) · [WebKit 退出确认](../output/continuity/evidence/gallery.html#confirm-webkit-390) · [确认框用例](../output/continuity/confirm-stack.mjs)

## 4　封面、按钮和进度

沉浸播放器在换歌时曾保留上一首的封面和背景取色。新图延迟时先撤下旧图和色雾，只允许最新曲目的图片完成显示和染色。请求和备用来源同时失败时显示同频占位图，稍后有新图仍能恢复。覆盖浅色、深色、高饱和、金色、延迟、蓝色、迟到、缺失、恢复九个阶段。按返回、收藏、更多和播放等控件的命中位置、透明度与禁用状态复核。每引擎包括 390 和 1200 px，各做两种主题。

| 引擎 | 改前情形 | 候选情形 | 候选状态数 | 记录 | 对照 |
| --- | --- | --- | --- | --- | --- |
| Chromium | 0 / 4 | 4 / 4 | 36 | [起点](../output/continuity/covers-before/chromium/checks.json) · [候选](../output/continuity/latest/artwork-continuity/chromium/checks.json) | [延迟](../output/continuity/evidence/gallery.html#pending-chromium) · [缺失](../output/continuity/evidence/gallery.html#missing-chromium) · [高饱和](../output/continuity/evidence/gallery.html#saturated-chromium) |
| WebKit | 0 / 4 | 4 / 4 | 36 | [起点](../output/continuity/covers-before/webkit/checks.json) · [候选](../output/continuity/latest/artwork-continuity/webkit/checks.json) | [延迟](../output/continuity/evidence/gallery.html#pending-webkit) · [缺失](../output/continuity/evidence/gallery.html#missing-webkit) · [高饱和](../output/continuity/evidence/gallery.html#saturated-webkit) |

[封面时序脚本](../scripts/verify-artwork-continuity.mjs)记录图片、标题、占位、采样颜色与播放位置。起点脚本的末尾没有恢复步骤，结论按窗口和主题组合，不把两版帧数直接相减。

对迷你播放器的整幅渐变和独立细进度条分别查边缘与实际宽度。检查沉浸按钮常驻时的背景、返回、更多、收藏和播放控制。大列表还要保证操作不会被迷你播放器盖住。各项沿用原分支最近调整，以下是本轮复验。

| 引擎 | 外观 | 细条高 × 宽 | 播放器 | 其他视图 | 画面 |
| --- | --- | --- | --- | --- | --- |
| Chromium | 经典 | 2 × 325 | [迷你](../output/continuity/ship-ui/mini-progress-edge/chromium-classic-after-blue-checks.json) · [沉浸](../output/continuity/ship-ui/player-tinted/chromium-classic-after-blue-checks.json) | [长列表](../output/continuity/ship-ui/list-overflow/chromium-classic-checks.json) · [实验项](../output/continuity/ship-ui/material-delta-chromium-classic.json) | [进度](../output/continuity/evidence/gallery.html#mini-progress-edge-chromium) · [按钮](../output/continuity/evidence/gallery.html#player-tinted-chromium) |
| Chromium | 玻璃 | 2 × 325 | [迷你](../output/continuity/ship-ui/mini-progress-edge/chromium-glass-after-blue-checks.json) · [沉浸](../output/continuity/ship-ui/player-tinted/chromium-glass-after-blue-checks.json) | [长列表](../output/continuity/ship-ui/list-overflow/chromium-glass-checks.json) · [实验项](../output/continuity/ship-ui/material-delta-chromium-glass.json) | [进度](../output/continuity/evidence/gallery.html#mini-progress-edge-chromium) · [按钮](../output/continuity/evidence/gallery.html#player-tinted-chromium) |
| WebKit | 经典 | 2 × 325 | [迷你](../output/continuity/ship-ui/mini-progress-edge/webkit-classic-after-blue-checks.json) · [沉浸](../output/continuity/ship-ui/player-tinted/webkit-classic-after-blue-checks.json) | [长列表](../output/continuity/ship-ui/list-overflow/webkit-classic-checks.json) · [实验项](../output/continuity/ship-ui/material-delta-webkit-classic.json) | [进度](../output/continuity/evidence/gallery.html#mini-progress-edge-webkit) · [按钮](../output/continuity/evidence/gallery.html#player-tinted-webkit) |
| WebKit | 玻璃 | 2 × 325 | [迷你](../output/continuity/ship-ui/mini-progress-edge/webkit-glass-after-blue-checks.json) · [沉浸](../output/continuity/ship-ui/player-tinted/webkit-glass-after-blue-checks.json) | [长列表](../output/continuity/ship-ui/list-overflow/webkit-glass-checks.json) · [实验项](../output/continuity/ship-ui/material-delta-webkit-glass.json) | [进度](../output/continuity/evidence/gallery.html#mini-progress-edge-webkit) · [按钮](../output/continuity/evidence/gallery.html#player-tinted-webkit) |

### 房间正在播放的歌曲

房间卡片已经有一层浅色材质。内部的封面和标题共同作为打开播放器的按钮，原来按独立按钮处理。玻璃主题下，这里始终有一个直角灰色矩形，静止时也像被选中。试验过彻底移除涂层，但按下和键盘聚焦也会失去材质反馈。最后只在闲置时收起这层，操作时保留圆角、键盘轮廓和按下反馈。经典主题和无法启用 WebGL2 的降级入口继续使用原有功能。

两个真实页面先进入同一房间并开始播放，再检查卡片的左、中、右命中。用鼠标、Tab 和反向 Tab 检查状态，然后点击打开沉浸播放器并返回，要求同伴未暂停、播放版本相同、进度继续且没有新增房间写入。每轮为 390 和 1000 px 两个宽度，各跑经典、玻璃、禁用 WebGL2 三种情形。

| 引擎 | 起点 | 候选 | 候选共享写入 | 指标 | 画面 |
| --- | --- | --- | --- | --- | --- |
| Chromium | 4 / 6 | 6 / 6 | 0 | [起点](../output/continuity/room-current-base/chromium/checks.json) · [候选](../output/continuity/latest/room-current-glass/chromium/checks.json) | [静止和操作](../output/continuity/evidence/gallery.html#room-current-chromium) |
| WebKit | 4 / 6 | 6 / 6 | 0 | [起点](../output/continuity/room-current-base/webkit/checks.json) · [候选](../output/continuity/latest/room-current-glass/webkit/checks.json) | [静止和操作](../output/continuity/evidence/gallery.html#room-current-webkit) |

[复现实验](../scripts/verify-room-current-glass.mjs) · [改动的样式](../public/liquid-glass-ui.css)。起点 4 个不通过的样本集中在玻璃外观，房间播放和操作本身仍能完成。另见[服务结束时的异常](tongpin-continuity-playback.zh-CN.md)。

### 短提示的第一帧

在逐张复核反馈入口的画面时，发现脚本能按文字找到提示，页面上却只剩一个浅色空框。[原始 WebKit 截图](../output/continuity/review-scenes/feedback-consent-webkit-glass-feedback-retry.png)记录了它。原来的消息更新会替换整个状态区，包括已经挂好的玻璃画布。材质就绪后又会把底色设为透明，下一幅画面尚未合成时，浅色文字就落在了浅色页面上。[未主动冻结动画的时序](../output/continuity/toast/webkit_live/checks.json)里约 34 毫秒的图几乎全白，约 120 毫秒时已经恢复。现保留同一个消息区、底色和材质，只在其内更新文字。仍使用原有状态声明和关闭时间。

[逐张像素检查](../scripts/verify-toast-contrast.mjs)从个人页实际点反馈，先让隔离接口失败，再成功，最后触发重试间隔。每种提示分别在文字出现后立即截图，和再等 260 毫秒后截图。两浏览器各测 390 浅绿、320 夜间、1200 浅蓝，经典、玻璃和无 WebGL2 三组。检查开启减少动态效果时可见的首张图。这里的对比数取内框像素相对中位亮度的明暗分位，至少 24 个像素对比达到 3，最亮或最暗的 1% 处对比也须达到 3。用于发现空白和严重闪烁，不代表完整无障碍评估。

| 引擎 | 版本 | 显示时可读 | 稳定后可读 | 最低实测对比 | 玻璃层被移除 | 回执 | 画面 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Chromium | 起点 | 23 / 27 | 27 / 27 | 1.01 | 15 | [回执](../output/continuity/toast-base/chromium/checks.json) | [第一张](../output/continuity/evidence/gallery.html#toast-chromium) |
| Chromium | 候选 | 27 / 27 | 27 / 27 | 10.92 | 0 | [回执](../output/continuity/latest/toast-contrast/chromium/checks.json) | [第一张](../output/continuity/evidence/gallery.html#toast-chromium) |
| WebKit | 起点 | 22 / 27 | 27 / 27 | 1.01 | 10 | [回执](../output/continuity/toast-base/webkit/checks.json) | [第一张](../output/continuity/evidence/gallery.html#toast-webkit) |
| WebKit | 候选 | 27 / 27 | 27 / 27 | 10.92 | 0 | [回执](../output/continuity/latest/toast-contrast/webkit/checks.json) | [第一张](../output/continuity/evidence/gallery.html#toast-webkit) |

### 播放动效和返回键

320 px 原来一排放三个，首项「经典 · AM 风格」在经典外观换成两行，在玻璃外观占了三行。三个播放设置页面的返回键都叠着直角材质。窄于 480 px 时改为两列，保持原有字级，宽屏继续三列。玻璃返回键改用圆角和图标内边距。没有改动 19 种动效的文件、标识、偏好键或已保存的设置。

320、360、390、479、480、481、600 和 1200 px 分别测量名称行数、溢出、标题中心和返回命中，再回 320 px 滚到末项，触摸选择「静止」，返回并重新打开，核对单选状态和保存值。表中两种主题各 8 个宽度和 1 次末项操作。其余动效的选择、刷新、条件开关和减少动态效果另见[全站复验](tongpin-continuity-paths.zh-CN.md)。

| 引擎 | 起点 | 候选 | 玻璃首项行数 | 返回键高 | 到标题间距 | 回执 | 画面 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Chromium | 7 / 18 | 18 / 18 | 3 → 1 | 44 | 24 | [起点](../output/continuity/effects-start/chromium/controls.json) · [候选](../output/continuity/latest/glass-controls/chromium/controls.json) | [同场景对照](../output/continuity/evidence/gallery.html#effects-chromium) |
| WebKit | 7 / 18 | 18 / 18 | 3 → 1 | 44 | 24 | [起点](../output/continuity/effects-start/webkit/controls.json) · [候选](../output/continuity/latest/glass-controls/webkit/controls.json) | [同场景对照](../output/continuity/evidence/gallery.html#effects-webkit) |

### 搜索弹窗的画布开销和降级

下表记录缩小位图时的阶段对照，保留原始数值。后续在模拟器观察到小按钮绘制时的像素回读，输出修复版只为这些按钮恢复旧的阴影参数。最终面板消耗、帧间隔和复验见 [Android 交替测试](tongpin-continuity-android.zh-CN.md) 和[两版分段图](../output/continuity/evidence/search-latency.html)。

在 Android 上通过原生点击搜索结果，发现页面上有 43 个画布，26 个属于弹窗。弹窗背后 17 个画布仍挂载，不能由画布数推断每帧都在重绘。单是弹窗背景就有 856×3056 个像素。控件为外部阴影保留了很大一块区域，同频的容器又会把它裁掉。搜索范围的三个按钮各建了一层不可见的材质。禁用 WebGL2 后，切换器中还挂着一张内部 300×150、显示 0×0 的空画布，不拦截点击。

[同频适配层](../components/tongpin-glass/index.tsx)在这个阶段对带裁切的有色玻璃关闭了内部多余的外阴影。保留容器外观、封面与播放器的透明折射、首页播放按钮的阴影。搜索范围共用原来的选中镜片，图形能力缺失时保留 CSS 高亮。组件引擎、着色器和动效未改。

| 引擎和宽度 | 弹窗背景像素 | 减少 | 弹窗内总像素 | 弹窗内画布 | 同一搜索结果 |
|---|---:|---:|---:|---:|---|
| Chromium 390 | 604,940 → 341,040 | 43.6% | 922,660 → 481,398 | 23 → 20 | [对照](../output/continuity/evidence/gallery.html#search-cr-390) |
| Chromium 320 | 381,024 → 215,712 | 43.4% | 666,274 → 333,764 | 19 → 16 | [对照](../output/continuity/evidence/gallery.html#search-cr-320) |
| Chromium 1080 | 850,584 → 480,736 | 43.5% | 1,227,142 → 663,544 | 31 → 28 | [对照](../output/continuity/evidence/gallery.html#search-cr-1080) |
| WebKit 390 | 604,940 → 341,040 | 43.6% | 887,060 → 457,190 | 22 → 19 | [对照](../output/continuity/evidence/gallery.html#search-wk-390) |
| WebKit 320 | 381,024 → 215,712 | 43.4% | 637,674 → 314,316 | 18 → 15 | [对照](../output/continuity/evidence/gallery.html#search-wk-320) |
| WebKit 1080 | 850,584 → 480,736 | 43.5% | 1,166,342 → 622,200 | 30 → 27 | [对照](../output/continuity/evidence/gallery.html#search-wk-1080) |

箭头从这次修改前的 `50bf9bc` 指向候选。只计浏览器画布自身宽乘高，未换算显存或每帧耗时。图集中另有原始起点。每个宽度测全平台、我的音乐、B 站搜索、从末项回到首项再向右。触摸、End、方向键、选中状态、面板、中心命中、切回经典后的清理共 **18/18 组**。320 宽使用减少动态效果。

初次比较 36 对同尺寸全页截图。12 对玻璃中 0 对完全相同，首轮全部画面每个 RGB 通道最大差 2，刻度为 0–255。图像比较仅覆盖本节两张静止取样，打开、关闭和操作顺序另验。最早试跑用 B 站测试曲匹配全平台搜索，未等到结果，已保留超时记录。匹配对照统一改用隔离的网易云格式曲目，没有请求真实平台。

**经典和降级初次逐像素检查 23/24，未达到完全相同。** [修改前](../output/continuity/search-scope/scope-50-cr/320-classic.png)和[候选](../output/continuity/search-scope/scope-final-cr/320-classic.png)的 Chromium 320×646 经典主题搜索界面有 3 个像素不同。坐标从左上角的零点开始，(7, 30)、(9, 28) 靠近弹窗左上圆角，(32, 115) 靠近范围按钮圆角。差异仅涉及 5 个颜色通道，各相差一级，未见文字或按钮位置变化。相同视口的键盘操作后截图完全相同。WebKit 的经典与降级均相同。

之后不改源码、用例、浏览器和判定条件，完整复跑 Chromium 三轮，各 9 组交互。每轮重新检查 12 对经典和降级截图，结果依次是 [10/12](../output/continuity/search-scope/repeat-cr/1/checks.json)、[10/12](../output/continuity/search-scope/repeat-cr/2/checks.json)、[10/12](../output/continuity/search-scope/repeat-cr/3/checks.json)。这是对首轮差异的单独核对，保留[首轮严格失败](../output/continuity/search-scope/initial-exact.log)和[像素坐标与各轮差值](../output/continuity/evidence/search-repeat.json)。

首轮之后的三次候选复跑还在 1080 像素宽的经典主题读到 17–22 个差异像素，每个通道最多相差 5 级，超过了首轮对玻璃采用的 4 级参考值。差异集中在结果行按钮的圆角。为了区分版本与重复渲染，按 `50bf9bc` 的代码和当期构建资源再现同一测试，核对应用校验值。第一次整理副本时漏了隔离数据库的迁移目录，[启动中断](../output/continuity/search-scope/repeat-50-missing/1.log)，没有进入试验。补齐后按原脚本做了三轮，旧版应有的绘制面积和降级镜片失败仍然保留。

同一个旧版与自己的首轮相比较，经典和降级逐像素相同的对数依次为 9/12、10/12、9/12，最大通道差 7。再把两版第 1、2、3 轮按序配对，结果为 10/12、10/12、10/12，最大通道差 7。9/27 组旧版与 27/27 组候选通过交互和资源的联合要求。见[同版、跨版与全部复跑的统计](../output/continuity/evidence/search-repeat.json)。

[回归脚本](../scripts/verify-glass-search.mjs) · [各组能力、判定和逐图差值](../output/continuity/evidence/search-glass.json) · [Android 拆分](tongpin-continuity-android.zh-CN.md)

### 同一首歌有多个来源时的结果数

[独听前后](../output/continuity/evidence/gallery.html#count-solo) · [房间点歌](../output/continuity/evidence/gallery.html#count-room) · [检查结果](../output/continuity/evidence/search-counts.json) · [可复跑脚本](../scripts/verify-search-counts.mjs)

Android 点歌实测中，最后一行是第 12 首，标题显示 24 首。全平台的两个来源合在一行，标题仍按服务返回的原始条目计数。现在以可操作行数为准，在实际合并时附上合并前的数量。搜索状态提示也报行数，空结果只留可用的换词提示。保留原有匹配规则、歌曲编号和来源选择。歌单需要逐个保存版本，不合并选项，旧数据无需迁移。

| 入口 | 返回条数 | 可选行 | 原提示 | 交付提示 | 对照画面 |
| --- | ---: | ---: | --- | --- | --- |
| 独听 | 24 | 12 | 全平台 · 24 首结果 | 全平台 · 12 首（合并前 24 条） | [起点](../output/continuity/count-compare/before/webkit/glass-solo.png) · [交付](../output/continuity/count-compare/current/webkit/glass-solo.png) |
| 仅 QQ 音乐 | 12 | 12 | QQ 音乐 · 12 首结果 | QQ 音乐 · 12 首结果 | [起点](../output/continuity/count-compare/before/webkit/glass-single.png) · [交付](../output/continuity/count-compare/current/webkit/glass-single.png) |
| 部分合并 | 15 | 14 | 全平台 · 15 首结果 | 全平台 · 14 首（合并前 15 条） | [起点](../output/continuity/count-compare/before/webkit/glass-partial.png) · [交付](../output/continuity/count-compare/current/webkit/glass-partial.png) |
| 空搜索 | 0 | 0 | 全平台 · 0 首结果 | 全平台 · 0 首结果 | [起点](../output/continuity/count-compare/before/webkit/glass-empty.png) · [交付](../output/continuity/count-compare/current/webkit/glass-empty.png) |
| 添加歌曲到歌单 | 24 | 24 | 全平台 · 24 首结果 | 全平台 · 24 首结果 | [起点](../output/continuity/count-compare/before/webkit/glass-playlist.png) · [交付](../output/continuity/count-compare/current/webkit/glass-playlist.png) |
| 房间点歌 | 24 | 12 | 全平台 · 24 首结果 | 全平台 · 12 首（合并前 24 条） | [起点](../output/continuity/count-compare/before/webkit/glass-room.png) · [交付](../output/continuity/count-compare/current/webkit/glass-room.png) |

Chromium 与 WebKit 在 320 × 568 下，经典和玻璃各测 6 种情形。两版都保留同平台独立条目，现场版也能单独找到。起点及计数调整前各有 8/24 项通过，12 项计数错误，4 项空结果仍提示找到了 0 首并说明音质。输出修复版 24/24 项通过。每组另选最后一首的 QQ 音乐来源，确认重开后仍在自建歌单，点歌后两端的待播里各有一份。未连接真实音乐平台。第一次脚本准备自建歌单时使用了格式错误的请求编号，服务正确拒绝。改用服务端生成的编号后重跑，不计入上表。

<a id="mini-quality"></a>
### 迷你音质按钮的玻璃图层每半秒被移除一次

在模拟器里观察搜索结果时，全页画布数在 39 和 40 间来回变化，搜索区域始终是 23 个。进一步记录发现迷你播放器的音质按钮一直在，反复脱离的是里面的玻璃图层。旧版每次更新进度都重写整个按钮的文字，连同玻璃节点一起移除。两端改用独立的文字节点，音质变化也保留玻璃。窄屏同时扩大了音质的可点范围。原先搜索计数少一个的那一次没有保留节点归属，无法证明是同一个问题。

[逐场查看按钮变化](../output/continuity/evidence/mini-quality.html) · [原始记录索引](../output/continuity/evidence/mini-quality.json) · [两版同屏](../output/continuity/evidence/gallery.html#quality-webkit-glass) · [回归脚本](../scripts/verify-mini-quality.mjs) · [触摸步骤](../output/continuity/mini-input.mjs)

Chromium 和 WebKit，320、390、1280 像素，经典与玻璃，8 kHz WAV、44.1 kHz WAV 和 AAC。每版 36 场，进入播放后每场取约 5.3 秒。记录节点进出和逐帧状态，最后用点击或回车核对详情，再退出并确认继续播放。测到节点离开文档无法推算人眼看到闪动的次数。

| 实测 | 输出修复版 `cec9123` | 交付版 `abfc0e1` |
| --- | --- | --- |
| 玻璃图层出现脱离的场次 | 18/18 | 0/18 |
| 玻璃节点脱离次数 | 189，间隔中位 501 毫秒 | 0 |
| 观察时画布已离开的动画帧 | 188/5746 | 0/5749 |
| 手机宽度下按钮高度，桌面高度 | 13、27 像素 | 24、27 像素 |
| 手机宽度下中心正上方和正下方 10 像素命中检测 | 0/48 | 48/48 |
| 媒体事件与时钟通过 | 36/36 | 36/36 |
| 所有条件同时通过 | 6/36 | 36/36 |
| 独立触摸试验，中心位置点开详情 | 12/12 | 12/12 |
| 独立触摸试验，向上和向下偏 10 像素点开详情 | 24/24 | 24/24 |
| 回车打开，退出后焦点回到按钮 | 12/12、12/12 | 12/12、12/12 |

坐标检测查询该点在文档中属于哪个元素，实际触摸还受到浏览器对附近控件的命中修正。不能将旧版的坐标检测结果当成漏点次数。独立触摸试验用浏览器的触摸输入，320、360、390 像素各跑双主题和双引擎。开始时无曲，随后播放，再检查每次打开内容是否对应实际解码信息。交付版播放不中断 12/12。最后单独向本地渲染回调送入限档、Hi-Res、普通无损、音质未确认、长标签、空白和恢复原值，显示与读屏名 12/12，布局 12/12。后一步只证明显示规则，未实际获取平台高音质文件。

5.3 秒系列把媒体时钟推进超过 4.5 秒、每帧播放就绪、同媒体同曲和没有暂停、等待、定位、重载、结束及出错事件合并判断。两版媒体推进范围分别为 5166–5306 和 5296–5307 毫秒。[更早一次 8 kHz WAV 试跑](../output/continuity/badge-before/webkit/results.json)中 WebKit 玻璃有两场在 5,304 和 5,306 毫秒里只推进 4,170 和 4,171 毫秒。未记录到对应暂停事件，未采集逐帧时钟，保留为独立异常。上述短测均未监听设备外放。

#### 窄屏与布局断点

保持同一首歌和同一个音频元素，轮换 14 个视口，从 320 × 568 到 1440 × 900。两浏览器和两主题共 56 种组合。每次先读真实 WAV 音质，再仅切换显示为 FLAC Hi-Res 检查位置，随即还原。记录播放、歌名、音质与待播按钮中心的命中目标，检查歌名、封面、来源和按钮的边界。共 112 次布局检查，没有重叠、控件越界、页面横向溢出或媒体暂停、定位、等待事件。长标签试验单独统计。

[尺寸和文件指纹](../output/continuity/evidence/mini-fit.json) · [检查过程](../output/continuity/mini-fit.mjs) · [全部位置记录](../output/continuity/fit-after/fit.json)

| 引擎与主题 | 320 px | 355 px | 356 px | 667 px | 720 px | 721 px | 1280 px |
| --- | --- | --- | --- | --- | --- | --- | --- |
| WebKit · 液态玻璃 | [320](../output/continuity/fit-after/webkit-glass-320.png) | [355](../output/continuity/fit-after/webkit-glass-355.png) | [356](../output/continuity/fit-after/webkit-glass-356.png) | [667](../output/continuity/fit-after/webkit-glass-667.png) | [720](../output/continuity/fit-after/webkit-glass-720.png) | [721](../output/continuity/fit-after/webkit-glass-721.png) | [1280](../output/continuity/fit-after/webkit-glass-1280.png) |
| WebKit · 经典 | [320](../output/continuity/fit-after/webkit-classic-320.png) | [355](../output/continuity/fit-after/webkit-classic-355.png) | [356](../output/continuity/fit-after/webkit-classic-356.png) | [667](../output/continuity/fit-after/webkit-classic-667.png) | [720](../output/continuity/fit-after/webkit-classic-720.png) | [721](../output/continuity/fit-after/webkit-classic-721.png) | [1280](../output/continuity/fit-after/webkit-classic-1280.png) |
| Chromium · 液态玻璃 | [320](../output/continuity/fit-after/chromium-glass-320.png) | [355](../output/continuity/fit-after/chromium-glass-355.png) | [356](../output/continuity/fit-after/chromium-glass-356.png) | [667](../output/continuity/fit-after/chromium-glass-667.png) | [720](../output/continuity/fit-after/chromium-glass-720.png) | [721](../output/continuity/fit-after/chromium-glass-721.png) | [1280](../output/continuity/fit-after/chromium-glass-1280.png) |
| Chromium · 经典 | [320](../output/continuity/fit-after/chromium-classic-320.png) | [355](../output/continuity/fit-after/chromium-classic-355.png) | [356](../output/continuity/fit-after/chromium-classic-356.png) | [667](../output/continuity/fit-after/chromium-classic-667.png) | [720](../output/continuity/fit-after/chromium-classic-720.png) | [721](../output/continuity/fit-after/chromium-classic-721.png) | [1280](../output/continuity/fit-after/chromium-classic-1280.png) |

### 在模拟器重新查缺少的那一层玻璃

在相同的 Android 16 模拟器上测两版。每版 3 轮玻璃与经典各测一次，再做 6 轮玻璃并记录画布归属。打开搜索、播放、再打开搜索、点「下一首」、关闭。全部 12 场核对媒体和点击时的总数，玻璃预期 40，经典预期 0。额外的 6 场核对按钮命中和搜索面板维持 23 个画布、媒体未暂停时的迷你音质层。归属采样发生在数量变化、点击与指定动画帧，分母会随变化次数增加。不得将这些采样点的比例换算成时间占比。

| 候选提交 | 播放与切歌 | 点击时总数吻合 | 键可用且点中 | 观察点 | 音质层缺失点 | 重复点 | 曾缺失的场次 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `cec9123` | 12/12 | 12/12 | 6/6 | 123 | 40 | 0 | 6/6 |
| `abfc0e1` | 12/12 | 12/12 | 6/6 | 47 | 0 | 0 | 0/6 |

[对照原始记录、画布归属和触发时刻](../output/continuity/evidence/badge-surface.json) · [模拟器复验步骤](../output/continuity/android/next-badge.sh) · [统计方法](../output/continuity/android/badge-surface.py)

### 搜索列表变动时，松手仍然选对歌

| 版本 | 鼠标松开后未入队 | 空格松开后未入队 | 触摸未入队 | 原按钮和其余行保留 | 收藏变化后选错歌 |
| --- | --- | --- | --- | --- | --- |
| 起点 `74b85f6` | [24/24](../output/continuity/selection-hold/base/solo-chromium/1-classic-mouse.json) | [24/24](../output/continuity/selection-hold/base/solo-chromium/1-classic-keyboard.json) | [0/12](../output/continuity/selection-hold/base/solo-chromium/1-classic-touch.json) | [0/60](../output/continuity/selection-hold/base/solo-chromium/1-classic-keyboard.json) | [12 次未触发](../output/continuity/selection-hold/shift-base/insert-chromium/1-classic.json) |
| 按住操作修正前 `7971fae` | [24/24](../output/continuity/selection-hold/pre/solo-chromium/1-classic-mouse.json) | [24/24](../output/continuity/selection-hold/pre/solo-chromium/1-classic-keyboard.json) | [0/12](../output/continuity/selection-hold/pre/solo-chromium/1-classic-touch.json) | [0/60](../output/continuity/selection-hold/pre/solo-chromium/1-classic-keyboard.json) | [12/12](../output/continuity/selection-hold/shift-pre/insert-chromium/1-classic.json) |
| 隔离试改 | [0/8](../output/continuity/selection-hold/stage/solo-chromium/1-classic-mouse.json) | [0/8](../output/continuity/selection-hold/stage/solo-chromium/1-classic-keyboard.json) | [0/4](../output/continuity/selection-hold/stage/solo-chromium/1-classic-touch.json) | [20/20](../output/continuity/selection-hold/stage/solo-chromium/1-classic-keyboard.json) | [0/4](../output/continuity/selection-hold/shift-stage/insert-chromium/1-classic.json) |
| 交付 `cec9123` | [0/24](../output/continuity/selection-hold/final/solo-chromium/1-classic-mouse.json) | [0/24](../output/continuity/selection-hold/final/solo-chromium/1-classic-keyboard.json) | [0/12](../output/continuity/selection-hold/final/solo-chromium/1-classic-touch.json) | [60/60](../output/continuity/selection-hold/final/solo-chromium/1-classic-keyboard.json) | [0/12](../output/continuity/selection-hold/shift-final/insert-chromium/1-classic.json) |

数字是事件次数和试验次数。点数字可看一场记录，所有样本见[逐次请求、队列和按键记录](../output/continuity/evidence/search-hold.json)。起点的跨页收藏未在每次 7 秒的等待中同步，手指下的歌曲没有更换。这 12 次无法评估移位后的误选，未计为通过。引入跨页收藏同步后，`7971fae` 能稳定复现。起点、修正前和输出修复版各做 3 轮，试改做 1 轮。经典和玻璃使用相同内容，桌面鼠标和空格覆盖 Chromium 与 WebKit，触摸用 Chromium 的触摸事件。窗口 390 × 812，使用隔离的可解码测试歌曲。

- 独听时把第 17 首设成下一首，暂缓它的回包，按住第 18 首的同一个动作，再放回包并松手。房间内改由房主点第 17 首，听众按住第 18 首。原来重画 18 行会丢掉鼠标或空格的按下对象。现在只替换有变化的那一行。输出修复版 60 场都保留另外 17 行，独听按最后设定的顺序排两首，房间两端按点歌先后显示。逐次检查写请求的数量、当前曲目、两端队列和空格焦点。
- 「我的音乐」中按住第二行的「下一首」，在同账号另一页新增或删除收藏后再松手。原实现会把触摸交给刚刚挪过来的另一首。一次实测按下第 9 首，实际发的是第 10 首。这里编号按夹具歌曲顺序。输出修复版 12 次都取消了已经失效的动作，未写入待播。再明确点选一次，12 次都只写入新选择的那首。
- 行比较使用当前搜索请求下、装饰玻璃之前的内容。输入新词、切换范围、重开或显示空状态时不复用旧请求。原有歌曲编号、收藏、待播、点歌顺序和权限规则均沿用，无需迁移数据。

回归脚本为[未松手时另一首先入队](../scripts/verify-search-hold.mjs)和[按住期间收藏变化](../scripts/verify-search-shift.mjs)。脚本头部列出参数。每轮使用新的输出目录和测试账号，仅保存测试歌曲序号。


### 房间点歌面板的拖动条与末项

[静止时的两版画面](../output/continuity/evidence/gallery.html#grip-cr-initial) · [键盘焦点](../output/continuity/evidence/gallery.html#grip-wk-keyboard) · [滚到第 18 首](../output/continuity/evidence/gallery.html#grip-cr-bottom) · [逐项计数](../output/continuity/evidence/room-grip.json) · [双人回归脚本](../scripts/verify-room-search-sheet.mjs)

点歌面板顶端是一个按钮，实心短条由它的伪元素绘制。原来玻璃把整个拖动热区也按普通按钮处理，出现 64 × 31 的方形底色。切到玻璃时，同一部位也会多一块画布。键盘焦点框向上超过面板边界，经典和玻璃分别有 7 和 5 像素被裁。已用组件现成的忽略标记跳过该按钮，保留原本 33 × 4 的短条、热区、点按、拖动与展开说明。两种主题的键盘焦点都改为内收，最上方距容器边缘 1 像素。无需改动渲染引擎。

| 引擎 | 初始主题 | 批次 | 状态严格通过 | 初始拖动条画布 | 焦点上沿相对容器 px | 末项命中 | 双端写入与焦点归还 |
|---|---|---|---:|---:|---:|---:|---|
| Chromium | 经典 | [起点](../output/continuity/search-scope/grip-base-cr/chromium/checks.json) | 6/8 | 0 | -7 | 9/9 | 通过 |
| Chromium | 玻璃 | [起点](../output/continuity/search-scope/grip-base-cr/chromium/checks.json) | 1/8 | 1 | -5 | 9/9 | 通过 |
| Chromium | 经典 | [候选](../output/continuity/search-scope/grip-final-cr/chromium/checks.json) | 8/8 | 0 | 1 | 9/9 | 通过 |
| Chromium | 玻璃 | [候选](../output/continuity/search-scope/grip-final-cr/chromium/checks.json) | 8/8 | 0 | 1 | 9/9 | 通过 |
| WebKit | 经典 | [起点](../output/continuity/search-scope/grip-base-wk/webkit/checks.json) | 4/6 | 0 | -7 | 9/9 | 通过 |
| WebKit | 玻璃 | [起点](../output/continuity/search-scope/grip-base-wk/webkit/checks.json) | 1/6 | 1 | -5 | 9/9 | 通过 |
| WebKit | 经典 | [候选](../output/continuity/search-scope/grip-final-wk/webkit/checks.json) | 6/6 | 0 | 1 | 9/9 | 通过 |
| WebKit | 玻璃 | [候选](../output/continuity/search-scope/grip-final-wk/webkit/checks.json) | 6/6 | 0 | 1 | 9/9 | 通过 |

- 每组进「一起听」创建并加入同一房间，从「点一首歌」搜索，先点按展开，再用空格键收起，鼠标拖动展开。Chromium 另外向下、向上各触摸拖动一次。面板打开时切换主题再切回。玻璃出现方块和焦点框不完整均判失败。起点可完成点歌。
- 每组做 9 次视口检查，包括起始和最终相同的 390 × 844。重复经过窄屏、矮横屏、安全区、699 和 700 像素高的布局边界，滚到末项并抽查按钮上中下三个点。最终直接轻触第 18 首，核对两端只出现一份、面板自动收起、焦点回到原入口。最小可见高度是页面尺寸模拟，不代表系统键盘或输入法的真实执行。
- 早期 [Chromium](../output/continuity/search-scope/sheet-check/chromium/checks.json) 和 [WebKit](../output/continuity/search-scope/sheet-wk/webkit/checks.json) 另有四次脚本超时。两端均已收到点歌，测试在面板自动关闭过程中又去点关闭键。移除这次多余动作后，[原尺寸](../output/continuity/search-scope/sheet-final-chromium/chromium/checks.json)与[更矮的视口](../output/continuity/search-scope/sheet-narrow-wk/webkit/checks.json)都能自动关闭。这些补测用的是拖动条修改前的 `beb186a`。上表已在起点和输出修复版重跑。
- 首页搜索与点歌面板分开核对。前面搜索范围的首次像素对照使用 `beb186a`。点歌拖动条修复后，[Chromium](../output/continuity/search-scope/scope-shipped-cr/checks.json) 与 [WebKit](../output/continuity/search-scope/scope-shipped-wk/checks.json) 再次运行 18 组，操作与资源检查均通过。普通搜索与 `beb186a` 对照，经典和降级静态图 14/24 逐像素相同，颜色通道最大差 100 级。所有 36 对原图路径和差值见逐项计数。

在 WebView 输入拼音时还专门检查了取消、确认及光标。每个主题三轮，没提交之前未请求搜索，确认后每次只请求一次。使用了调试接口模拟合成。[玻璃界面](../output/continuity/evidence/gallery.html#compose-glass)与[经典界面](../output/continuity/evidence/gallery.html#compose-classic)均记录到提交后的列表和末行操作。
#### 回看宽屏搜索差异

点歌手柄改过标记和焦点样式，后续调整同一录音的多平台数量提示。此处选择首页普通搜索，只有一个平台返回的 10 行，不触发合并，也没有点歌手柄。1080 × 738 下，用 Chromium、WebKit 独立比对起点和输出修复版。两种主题中，面板、输入框、三个范围标签、10 行结果和 40 个操作目标的位置尺寸都和起点一致。

在调整数量提示前的 [805ef6d 对照](../output/continuity/history-805ef6d/evidence/search-pixels.json)，Chromium 经典主题与 `beb186a` 第一次截图有 17 个像素不同，单通道最大差 5 级，均在结果按钮的圆角，离圆弧不到 0.5 像素。WebKit 玻璃主题相差 6,439 个像素，每个通道最大差 1 级。旧记录中的图片相对目录使用 [当时目录](../output/continuity/history-805ef6d/manifest.json)。下表重新比较 `beb186a` 与输出修复版。同一版本再拍 3 轮，均与该版本首张图比较。差值包括全部像素，没有遮去文字或动画区。

| 引擎和主题 | 前后截图 | 变化像素数 | 通道最大差 | 同版三轮的变化像素数 | 原始位置数据 |
| --- | --- | ---: | ---: | --- | --- |
| Chromium 经典 | [之前](../output/continuity/search-scope/scope-final-cr/1080-classic.png) · [交付](../output/continuity/search-scope/scope-shipped-cr/1080-classic.png) | 330 | 5 | 0、16、0 | [起点](../output/continuity/search-scope/bounds-base-cr/checks.json) · [交付](../output/continuity/search-scope/bounds-cr/checks.json) |
| Chromium 玻璃 | [之前](../output/continuity/search-scope/scope-final-cr/1080-glass.png) · [交付](../output/continuity/search-scope/scope-shipped-cr/1080-glass.png) | 399 | 1 | 0、0、0 | [起点](../output/continuity/search-scope/bounds-base-cr/checks.json) · [交付](../output/continuity/search-scope/bounds-cr/checks.json) |
| WebKit 经典 | [之前](../output/continuity/search-scope/scope-final-wk/1080-classic.png) · [交付](../output/continuity/search-scope/scope-shipped-wk/1080-classic.png) | 64 | 90 | 0、0、0 | [起点](../output/continuity/search-scope/bounds-base-wk/checks.json) · [交付](../output/continuity/search-scope/bounds-wk/checks.json) |
| WebKit 玻璃 | [之前](../output/continuity/search-scope/scope-final-wk/1080-glass.png) · [交付](../output/continuity/search-scope/scope-shipped-wk/1080-glass.png) | 153 | 100 | 6439、6439、0 | [起点](../output/continuity/search-scope/bounds-base-wk/checks.json) · [交付](../output/continuity/search-scope/bounds-wk/checks.json) |

两次拍摄跨过上海时区的午夜。沿用上一批 17 个角落像素的断言会失败。保留了完整画面，补拍时不改系统或页面时间。对起点、`beb186a`、`7971fae`、输出修复版各测 2 个引擎、3 种宽度、3 种材质。复用相同脚本，只在截取静态图后读首页推荐卡日期文字的实际坐标。两个历史版本按提交还原变更文件并重新构建玻璃资源，逐项核对当时的资源摘要。临时目录不提供源码下载包。

| 同日对照 | 经典差异像素与最大色差 | 玻璃差异像素与最大色差 | 玻璃弹窗画布数 | 弹窗内位图像素合计 | 原图 |
|---|---:|---:|---:|---:|---|
| Chromium 320 | 0 / 0 | 82 / 1 | 16 → 16 | 333,764 → 356,810 | [同日画面](../output/continuity/evidence/gallery.html#date-cr-320) |
| Chromium 390 | 3 / 1 | 82 / 1 | 20 → 20 | 481,398 → 512,368 | [同日画面](../output/continuity/evidence/gallery.html#date-cr-390) |
| Chromium 1080 | 17 / 5 | 6,499 / 1 | 28 → 28 | 663,544 → 702,838 | [同日画面](../output/continuity/evidence/gallery.html#date-cr-1080) |
| Webkit 320 | 0 / 0 | 101 / 2 | 15 → 15 | 314,316 → 337,362 | [同日画面](../output/continuity/evidence/gallery.html#date-wk-320) |
| Webkit 390 | 0 / 0 | 101 / 2 | 19 → 19 | 457,190 → 488,160 | [同日画面](../output/continuity/evidence/gallery.html#date-wk-390) |
| Webkit 1080 | 0 / 0 | 6,528 / 2 | 27 → 27 | 622,200 → 661,494 | [同日画面](../output/continuity/evidence/gallery.html#date-wk-1080) |

上表同日对照为 `beb186a` 到 `cec9123`，变化像素数按 RGB 任一通道不同计，最大色差按 0–255 级的单通道最大差计。画布数和位图像素只统计搜索弹窗内。普通按钮恢复原阴影参数后分配增加，整块面板仍保持缩小。与本轮起点 `74b85f6` 比，6 组弹窗位图总像素仍减少 42.7%–49.0%。12 对玻璃截图最大通道差 2 级。实际点击与长任务见 [Android 对照](../output/continuity/evidence/search-latency.html)。

- [WebKit 同一版跨日](../output/continuity/evidence/gallery.html#date-change-wk)的经典主题宽屏图有 64 个像素不同，全部在日期最后一位的文字范围内。同一天复拍，`beb186a` 与输出修复版这两张经典截图逐像素相同。玻璃主题仍有轻微色差。
- 同日的经典和关闭 WebGL2 共 24 对，逐像素相同 22 对。另两对为 Chromium 经典主题。1080 宽的差异均在按钮圆角，距圆弧不足半个像素，三次重拍仍差 17、13、17 个像素。390 宽有两次重拍完全相同。另取同日更早一批的同一旧版，对应五个资源的摘要一致。旧版自己重拍的差异完全复现，两张更早的图均与输出修复版首图逐像素相同。
  - [较早版本](../output/continuity/search-scope/same-day/beb186a-chromium/390-classic.png) · [390-classic.png](../output/continuity/search-scope/same-day/cec9123-chromium/390-classic.png)。3 个像素不同，单通道最大差 1 级。[同一旧版较早的原图](../output/continuity/history-57fc39c/search-scope/same-day/beb186a-chromium/390-classic.png) · [图像对照](../output/continuity/evidence/gallery.html#date-cr-classic-390)
  - [较早版本](../output/continuity/search-scope/same-day/beb186a-chromium/1080-classic.png) · [1080-classic.png](../output/continuity/search-scope/same-day/cec9123-chromium/1080-classic.png)。17 个像素不同，单通道最大差 5 级。[同一旧版较早的原图](../output/continuity/history-57fc39c/search-scope/same-day/beb186a-chromium/1080-classic.png) · [图像对照](../output/continuity/evidence/gallery.html#date-cr-classic-1080)

- 输出修复版两种浏览器各重复 3 轮，每轮 9 种宽度和材质，54 组交互均通过。每组包括静止和键盘聚焦两幅画面。[布局、原始差值和 108 对重拍](../output/continuity/evidence/search-pixels.json)。
- 同日增测起点 6/18 达到全部交互和资源要求，旧版失败项包括不可见画布。两个中间版本和输出修复版分别 18/18。[同日的所有比较与日期位置](../output/continuity/evidence/same-day.json) · [测量脚本](../output/continuity/date-window.mjs) · [固定历史代码与校验方法](../output/continuity/search-scope/same-day.py)。

## 按住菜单时，另一首歌的状态变了

先把歌曲设为下一首，在回包前按住另一首歌的省略号，或者先展开另一首的菜单。回复到达后检查原按钮、按下位置、当前菜单、重新打开时的已加入状态。每格包括 Chromium、WebKit，经典、玻璃，各三次。[逐次操作与路径](../output/continuity/evidence/home-rows.json)。

| 入口 | 按住时 · 起点 | 按住时 · 候选 | 已展开 · 起点 | 已展开 · 候选 |
|---|---|---|---|---|
| 首页推荐 | 0/12 | 12/12 | 0/12 | 12/12 |
| 热歌榜 | 0/12 | 12/12 | 0/12 | 12/12 |
| 每日推荐 | 0/12 | 12/12 | 0/12 | 12/12 |

起点首页有 24 次收到成功回包后原按钮被移出文档。热歌榜、每日推荐各有 18 次原本可命中，另有 6 次 WebKit 玻璃在回包之前首行就不可点击，其中 3 次连展开步骤都没有完成。不能把这些都归因于丢失焦点。候选比较玻璃装饰之前的原始标记，标题、权限或同一行的可用动作变化会更新，其他按钮保持连接。[原版菜单消失](../output/continuity/row-exercise/start-webkit-glass-1/1/webkit-glass-after.png) · [候选保留菜单](../output/continuity/row-exercise/final-webkit-glass-1/1/webkit-glass-after.png)。

### WebKit 玻璃的首行空白

每次在同一位置检查 6 次，持续约 2.2 秒。旧版按钮有 44 px 宽，实际命中列表容器，首行内容为空。单独复用节点仍失败。移除这两种短列表的 `content-visibility: auto` 后，首行子节点可见且按下命中。长歌单的渲染策略保持不变。

| 对照 | 子节点可见 | 实际命中 | 完成操作 | 记录 |
|---|---|---|---|---|
| 起点 · 榜单 | 0/18 | 0/18 | 0/3 | [逐帧](../output/continuity/row-exercise/vis-start-chart/1/webkit-glass-checks.json) · [按下时](../output/continuity/row-exercise/vis-start-chart/1/webkit-glass-held.png) |
| 只改节点复用 · 榜单 | 0/18 | 0/18 | 0/3 | [逐帧](../output/continuity/row-exercise/vis-unchanged/1/webkit-glass-checks.json) · [按下时](../output/continuity/row-exercise/vis-unchanged/1/webkit-glass-held.png) |
| 额外强制可见 · 榜单 | 18/18 | 18/18 | 3/3 | [逐帧](../output/continuity/row-exercise/vis-force/1/webkit-glass-checks.json) · [按下时](../output/continuity/row-exercise/vis-force/1/webkit-glass-held.png) |
| 候选 · 榜单 | 18/18 | 18/18 | 3/3 | [逐帧](../output/continuity/row-exercise/vis-final-chart/1/webkit-glass-checks.json) · [按下时](../output/continuity/row-exercise/vis-final-chart/1/webkit-glass-held.png) |
| 起点 · 每日 | 0/18 | 0/18 | 0/3 | [逐帧](../output/continuity/row-exercise/vis-start-daily/1/webkit-glass-checks.json) · [按下时](../output/continuity/row-exercise/vis-start-daily/1/webkit-glass-held.png) |
| 候选 · 每日 | 18/18 | 18/18 | 3/3 | [逐帧](../output/continuity/row-exercise/vis-final-daily/1/webkit-glass-checks.json) · [按下时](../output/continuity/row-exercise/vis-final-daily/1/webkit-glass-held.png) |


### 两个独立账号同时点歌

起点的 [双端测试](../scripts/verify-home-menu-continuity.mjs) 严格通过 0/24。[Chromium](../output/continuity/row-exercise/pair-start/chromium-1.json) · [WebKit](../output/continuity/row-exercise/pair-start/webkit-1.json)。
候选的 [双端测试](../scripts/verify-home-menu-continuity.mjs) 严格通过 24/24。[Chromium](../output/continuity/row-exercise/pair-final/chromium-1.json) · [WebKit](../output/continuity/row-exercise/pair-final/webkit-1.json)。

房主依次点同一栏的第三首、第二首和第一首。听众先按住第一首，再让菜单保持展开。前两次应保持可操作，第三次原入口必须失效。重新打开第一首确认「已在播放列表」禁用，防止重复提交。起点在第一步就失去原按钮。

未刻意扣住响应时，原来的 Chromium 玻璃菜单全流程在中间版通过 7/10，最终复跑通过 10/10。[中间版](../output/continuity/row-exercise/original/status) · [复跑](../output/continuity/row-exercise/recheck/status)。

### 区分页面问题和测量问题

- 393 px 视口最后半像素，Chromium 在 x ≥ 392.5 返回空命中。[逐点扫描](../output/continuity/row-exercise/edge-scan/1/chromium-glass-after-no-preference-393-checks.json)两次一致。改用仍处在重叠区的 x=392.45，转场 90% 时约 0.70 px 交叠，页头和内容都在正确层。[玻璃](../output/continuity/row-exercise/edge-safe/1/chromium-glass-after-no-preference-393-checks.json)、[经典](../output/continuity/row-exercise/edge-safe-classic/1/chromium-classic-after-no-preference-393-checks.json)各三次。
- 运行时关闭 WebGL 后，原探针按短名称找菜单项，9 次没有发出加歌点击。用实际辅助功能名称找同一项，3 次均收到成功响应。[短名称记录](../output/continuity/row-exercise/runtime-live/1/runtime-glass-loss-current.json) · [完整名称](../output/continuity/row-exercise/runtime-exact/1/runtime-glass-loss-current.json)。


## 5　网易云扫码与短屏弹窗

从「我的 → 设置 → 音乐账号」打开网易云，选择免插件扫码。首次测试中，320 × 480 竖屏及 667 × 375、844 × 390 横屏会裁掉新码。首次修正让二维码自动进入视野，随后发现滚动对话框本身会让玻璃背景跟着移走。最终保留外层材质和固定标题，把滚动交给内部内容。仅展示新码时才调整位置，状态轮询不反复拉走用户的滚动位置。到期或取消即清除旧图。第一屏仍保留普通扫码。

| 核对 | Chromium | WebKit |
| --- | --- | --- |
| 11 种视口 × 2 主题，修复前完整可见且中心可点 | [16 / 22](../output/continuity/priority19/initial-chromium/report.json) | [16 / 22](../output/continuity/priority19/initial-webkit/report.json) |
| 只修正滚动落点，仍发现材质被带走 | [22 / 22](../output/continuity/priority19/repair1-chromium/report.json) | [22 / 22](../output/continuity/priority19/repair1-webkit/report.json) |
| 固定外层后，二维码完整、命中且无横向溢出 | [22 / 22](../output/continuity/priority19/repair2-chromium/report.json) | [22 / 22](../output/continuity/priority19/repair2-webkit/report.json) |
| 玻璃背景相对弹窗保持稳定 | 11 / 11 | 11 / 11 |

主按钮最小高度由 40 增至 44 CSS px。短屏缩短页头并保留关闭按钮。以下截图一律使用不可登录的模拟图形。[三阶段并排看](../output/continuity/evidence/delivery.html#glass) · [竖屏原始](../output/continuity/priority19/initial-chromium/glass-320x480-qr.png) · [竖屏修复](../output/continuity/priority19/repair2-chromium/glass-320x480-qr.png) · [横屏中间版](../output/continuity/priority19/repair1-webkit/glass-667x375-qr.png) · [横屏修复](../output/continuity/priority19/repair2-webkit/glass-667x375-qr.png)

## 6　仍需分开判断

- Android 反向滚动在系统截图和网页截图中有不同表现。前台播放、滚动帧耗时、画布数量与局部错位见 [Android 专项](tongpin-continuity-android.zh-CN.md)。桌面浏览器通过不能消除模拟器仍出现的局部异常。
- 截图只覆盖记录列出的视口、帧和数据。按下、选区、故障、遮罩命中等结果以事件记录和最终保存结果为准。未把没有截图、只有自动化记录的步骤当成已逐帧目测。
- 界面矩阵使用模拟授权。另有一次[真实网易云扫码与会员供给](tongpin-continuity-acceptance.zh-CN.md#netease)，该次没有触发额外的人机验证。没有实测手机拼音键盘选词、实体机合成和锁屏、扬声器音质，也没有改 iOS 外壳。
