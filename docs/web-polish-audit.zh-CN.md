# 同频 Web 全站打磨验收

候选从 `bb92386` 开始，和 `f2b5db9` 的正式版源码及现有 4181 预览分别对照。用真实浏览器操作隔离账号、内存 SQLite、同源模拟 API、可解码的测试音频和可控网络。浏览器回执会列出已点到的控件、检查结果和截图。源码清单用来反查遗漏，界面通过状态以实测为准。

## 测试入口与证据

- `output/web-polish/source-inventory.json` 由 `inventory.mjs` 从入口、控件标记和弹窗触发点生成。动态模板需结合实际状态另查。
- `node output/web-polish/server-fixture.mjs . 43986` 启动使用模拟平台的本机服务，测试音频的 HTTP Range 同样由夹具处理。`node output/web-polish/browser-audit.mjs http://127.0.0.1:43986 candidate chromium` 运行浏览器验收。最后一个参数可换成 `webkit`，也可以再加正则表达式来选场景。结果按名称和浏览器写入 `output/web-polish/`。
- [Liquid Glass 变更对照](web-polish-liquid-glass-delta.zh-CN.md) 逐项记录材质、共有修复和独立实验变体的归属。

## 已有回执

| 界面 | 已实测 | 继续核对 |
| --- | --- | --- |
| 登录与注册 | 320 px 注册两次密码不一致、注册成功、刷新保持会话和另一浏览器错误及正确密码。Chromium 和 WebKit 均从旧会话设密码并保留身份。登录后继续邀请进入指定房间。 | 更少见的会话和输入组合。 |
| 首页、平台推荐和搜索 | 870×510 榜单切平台及浏览器退出。全平台、我的音乐、B 站标签的键盘切换。空搜索、临时错误、重试和结果。减少推荐，再撤销恢复。 | 日推真实授权、结果为空和授权到期后的恢复。 |
| 一起听 | 两独立会话创建和进房、非法和错误口令、本机暂停及跟回、成员离房。现有房间切换与无效邀请保留成员关系。两端 WAV 解码、待播和投票切歌。固定房间回顾及邀请手动复制。协作歌单新建、添加、调序、改名和删除，同伴更新时草稿、选区与焦点仍在。 | 房间自然过期和真实跨网络恢复。 |
| 播放器与歌词 | 实际音频、沉浸更多、嵌入歌词跟随恢复。两种材质运行封面和歌词布局、切换选项不中断播放、睡眠定时选项、音量与音质、弱网和减少动效。 | 真实设备切网、授权实播及更长时间播放。 |
| 音乐库与待播 | 收藏、取消收藏及空状态。真实媒体结束后在最近播放重播。45 首导入、筛选、复制为自建、跨平台重复整理和删除。长待播键盘调序、随机、循环、自动续播、保存及清空时保留当前曲。B 站无效链接、模拟收藏、搜索重试和实际解码试听，加入后试听停止。独听同曲切换音源失败时保留原音频，重新切换成功。 | 真实 B 站平台响应和断网下的歌单写入。 |
| 我的和设置 | 320 px 个人页、关于、主题、播放说明、头像保存与重置、改名保存与刷新、音质和退出。模拟 QQ 扫码成功、断开、到期、重开和取消后归还焦点。Bug 反馈 503 重试、实际隔离接收及跨标签 429；协议查看、撤回后同步退出及重新同意。4181 上 QQ 真实登录并实播。 | 网易云的无扩展网页授权及真实账号实播。 |
| 独立 Web 入口 | 邀请深链、离线页 503、404、真实断网、复网及本地音频，嵌入与独立歌词，开源页、本地轻量房间失败恢复。保留 320 与 1440 px 的前后截图。 | 实体设备上的离线行为。 |
| 主题和实验设置 | Chromium 默认原外观、开启与关闭玻璃、关闭后清理、刷新和跨标签同步、无 WebGL、资源失败提示与重试、进度条四组合。WebKit 验证不可写存储、五项实验切换及同一音频不中断。两种材质与两引擎完成 320 到 1440 px 的窗口检查。 | 实体设备、环境限制下未触发的异常组合。 |

已复现并修复离线列表键盘焦点及长歌名超宽、嵌入歌词键盘滚动被播放进度拉回、独立歌词关闭后未归还焦点、本地房间加载失败的重试、歌单搜索的 Escape，以及同伴编辑房间歌单时刷新覆盖改名草稿。最后一项在 Chromium 和 WebKit 实测第三首歌从另一台浏览器加入，正在编辑的名字、选区和焦点保留。

## 构建与浏览器证据

- `output/web-polish/candidate-combined-chromium/browser-checks.json` 和 `output/web-polish/candidate-combined-webkit/browser-checks.json` 记录主流程和五种窗口尺寸。`layout-*-checks.json` 和 `playback-*-checks.json` 记录布局与播放设置专项。`theme-browser.json`、`theme-continuity-webkit.json`、`theme-nested-*.json` 记录玻璃卸载、重试、播放和焦点。
- `output/web-polish/standalone/full/checks.json` 记录独立 Web 入口。`android/webview-checks.json` 和 `android/asset-hashes.json` 记录隔离 Android 16／WebView 133 的登录、主题、进度条、音频、返回、扫码焦点及 APK 内容。
- `candidate-room-draft-fixed-*` 记录协作歌单并发编辑。`source-versions-chromium.json` 和 `bilibili-extra-*-checks.json` 记录音源版本、点播限制和 B 站试听。`feedback-consent-*-checks.json` 记录反馈和协议。`standalone/edges/checks.json` 记录邀请深链、HTTP 503、HTTP 404 及复网恢复。
- `npm test` 804 项通过，`npm run check`、`npm run build` 和 `git diff --check` 通过。Chromium 真实打开已构建根页，核验主题与主脚本加载、六个对话框容器，以及与静态音乐入口对齐的样式。回执在 `output/web-polish/built-root-check.json`。
- WebKit 刷新时曾伴有听歌统计请求错误。离开页面仅在需要上传时发保活请求，跳过无待上传数据的读取。注册刷新复测无错误，Node 回归验证前台仍读取，后台仍上传待同步间隔。

## 本地预览与回退

4181 由 `local.tongpin.web-polish-preview` 从候选工作树启动。匿名会话和两个入口的账号表单通过 Chromium 检查。11 项静态资源逐字节核对，预览库 inode `37922156` 且完整性检查通过。启动与浏览器回执分别在 `output/web-polish/preview-4181-checks.json` 和 `output/web-polish/preview-4181-browser.json`。

回退时移除 `local.tongpin.web-polish-preview`，等 4181 释放后，以 `local.tongpin.liquid-glass-ui-preview` 和原 `TONGPIN_PREVIEW_SOURCE=/Users/otixyzowo/Documents/ListenTogether/web/work/liquid-glass-ui` 重启项目的 `web/.local/shared-preview/serve.mjs`。继续使用同一份预览库，核对两个入口、源文件哈希、数据库 inode 与 `PRAGMA quick_check`。

## 真实平台授权

- 用户在手机确认 QQ 后，4181 显示已连接。《我不难过》实际加载约 298.1 秒的音轨，浏览器媒体时钟从 0.43 秒走到 6.58 秒，音质显示 FLAC 无损，验证后暂停。
- 网易云现有两种网页传输都从同一次二维码授权开始。桌面「在本机打开官方页面」仍使用该次二维码的登录链接。当前浏览器工具未能打开网易云官方登录页核对后续。4181 的网易云连接状态仍未授权。
- 无扩展路线是网易云批准应用的官方 H5 授权。授权页回到已登记的地址，应用服务端换令牌。合作 OpenAPI 令牌和同频现有解析器的网页登录会话是两类凭据。项目尚无 H5 客户端配置、获批回调或开放平台播放接入。下一步需确认获批应用、授权地址、回调规则及所给播放权限，再实作并校验令牌交换，秘钥留服务端。 [网易云信 H5 授权说明](https://doc.commsease.com/hardware-agent/server-apis/Dk1NTEyNzQ?platform=server) · [网易云开放平台接入说明](https://github.com/NetEase/skills/blob/master/README.md#前置条件)

## 周额度

开工时整周已使用 5%，首轮为 6%，浏览器合并检查为 7%，扩展至房间歌单和个人资料保存为 8%，真实 QQ 播放与网易云 H5 核对为 9%。同一窗口于北京时间 12 月 18 日 00:12 重置。账户总用量包含同期工作，按总用量差计算可核实的保守消耗。
