# 同频 Android

APK 自带同频界面的 HTML、JavaScript、CSS 和图标。房间、歌单和共听同步通过 `https://otisuki.xyz/music/` 的线上 API，沿用现有会话。Android 9（API 28）起可安装。网易云连接功能需要支持 WebView 消息监听和文档起始脚本的新版 Android System WebView。

## 系统空间音频

Android 13 及以上版本连接支持空间音频的耳机后，在系统耳机设置中开启空间音频和头部追踪，再切到下一首。系统允许空间化时，网易云、QQ 音乐、酷狗的受支持 HTTPS 直连整曲使用原生音乐解码。仅当系统、耳机和实际声道布局都允许时才会产生空间效果。系统默认通常只空间化多声道内容，部分设备可处理双声道。

原生解码期间，同频按原声道输出，停用网页端的预解码衔接和淡入淡出混音，切换音质在下次加载时生效。开启均衡器、设备不支持、需要网页代理或原生准备失败时由 WebView 播放。

复测时在同一副耳机上分别试用固定和头部追踪模式，核对转头效果，再检查暂停、拖动、切歌和断开耳机。可用 `adb logcat -s SpatialOutput` 查看是否选中原生输出及头部传感器的可用性，实际追踪效果需在耳机上确认。

## 构建调试 APK

需要 JDK 17 或更高版本、Android SDK API 36 与 Build Tools 36.0.0。已安装 SDK 和独立 JDK 时，直接在此目录运行以下命令。若使用 Gradle 下载的 JDK 17，把 JAVA_HOME 指向该 JDK 的 Contents/Home。

```sh
export JAVA_HOME="$(/usr/libexec/java_home -v 17+)"
export ANDROID_HOME="$HOME/Library/Android/sdk"
./gradlew :app:assembleDebug :app:lintDebug
"$ANDROID_HOME/build-tools/36.0.0/apksigner" verify --verbose --print-certs app/build/outputs/apk/debug/app-debug.apk
```

`app/build/outputs/apk/debug/app-debug.apk` 使用本机 Android 调试证书。此证书适用于本地安装测试。

默认构建使用 `https://otisuki.xyz/music/`。构建直连版时，运行 `./gradlew -PtongpinDirect=true :app:assembleDebug :app:lintDebug`。直连版使用 `https://music-direct.otisuki.xyz/music/`，两版共用线上房间，分别保留各自域名的登录会话。直连版首次进房需要在该域名登录。

## 检查和安装更新

1.2.0（代码 41）开始，冷启动的原生加载页会并行查询更新。若 2.5 秒内没有可用结果，会继续打开本机保存的网页。发现可用新版时可选择更新或稍后处理。「我的 → 检查更新」可手动查询，前台恢复也会按间隔检查。

网页更新在 App 内下载整个签名资源包。App 校验发行签名、原生版本兼容范围、摘要、资源路径和大小。启动时确认可在打开房间前使用新版，从「我的」确认则等下次打开同频。新版通过页面就绪检查后才保留，启动失败会自动恢复到上一个可用版本。网页资源更新沿用已有房间会话，App 包内的网页保留作启动兜底。构建时使用 `-PtongpinWebBaselineRevision=2` 这类参数声明随 APK 发布的网页修订号。公钥随 APK 保存，签名私钥应单独保管。

从包含 Folia 的源码构建时，Gradle 同步网页之前通过 Node.js 24 或以上构建歌词渲染器。可用 `-PtongpinNode=/absolute/path/to/node` 指定 Node。首次构建需要访问 Folia 源码和依赖。包含 `folia/` 的网页更新只能发给支持这些资源路径的 Android 壳。现网版本码 48 及更早的 APK 需要先升级原生壳。

涉及原生代码的更新继续使用 APK。直连发行包 1.0.10（代码 37）起支持 APK 更新。1.0.9 及更早版本需要先下载并覆盖安装一次。[下载同频 APK](https://music-direct.otisuki.xyz/music/downloads/Tongpin-Android-latest.apk)

发现新版 APK 后，可选择稍后处理或下载安装。首次由同频发起安装时，Android 会要求在设置允许该来源。App 核对下载大小、SHA-256、包名、版本和签名后打开系统安装界面。覆盖安装沿用现有签名与应用数据。[Android 安装权限说明](https://developer.android.com/reference/android/content/pm/PackageManager#canRequestPackageInstalls())

发布步骤见 [服务器 APK 更新](../../docs/self-hosting.md#服务器-apk-更新)和[服务器 Android 网页资源更新](../../docs/self-hosting.md#android-网页资源更新)。

## 启动与重试

启动时会先显示本地加载页。登录界面随 APK 渲染，房间连接失败时可以在界面重试。连接超过 12 秒仍可继续等待或重试。加载诊断位于 `TongpinLoad` 日志标签，记录阶段、耗时和错误码。网页资源更新和回退记录于 `TongpinWebUpdate`。

## 网易云连接

1. 登录同频并打开音乐账号页面。点「打开网易云官网」，在网易云官方手机登录页完成登录。官网完成后跳转到移动首页时，App 自动返回同频。登录页加载失败时可在当前窗口重试。
2. 在同频的音乐账号页面点「连接官网登录」，阅读并确认 App 提示。
3. 同频服务器会验证网易云账号并绑定当前同频会话。

网易云官方页使用独立 WebView 存储。App 只在确认后从该存储读取 `MUSIC_U`，并使用与线上浏览器连接器相同的固定公钥和一次性授权协议。网页收到密文。若连接器公钥轮换，需要同步更新 App 的公钥与共享适配脚本。

开始播放后，Android 的媒体控件会显示曲名和播放状态。播放、暂停、进度与下一首沿用房间规则，下一首会发起投票。
