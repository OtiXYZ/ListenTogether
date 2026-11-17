# 同频 iOS / iPadOS

iOS/iPadOS 17+ 原生容器。播放器 HTML、CSS、JavaScript、字体和图像在 Xcode 构建时从 `public/` 打包进 App；启动后只从 App 沙盒中的资源目录读取界面。Swift loopback 服务把 API 请求转发到同频服务器，并由原生 `URLSession` 持有 HttpOnly 登录会话 Cookie。页面脚本不会读取服务器 Cookie。音频仍由播放器直接连接来源 CDN，不经过本地代理。

## 构建

在 Xcode 打开 `Tongpin.xcodeproj`，选择 `Tongpin` scheme 和 iPhone/iPad 模拟器。构建会先生成 Folia 资源，再将所需网页静态资源复制到 App bundle。需要 Node.js 及仓库 npm 依赖。

命令行构建示例：

```sh
xcodebuild -project Tongpin.xcodeproj -scheme Tongpin -configuration Debug \
  -destination 'generic/platform=iOS Simulator' -derivedDataPath /tmp/tongpin-ios-build \
  CODE_SIGNING_ALLOWED=NO build
```

仅 Debug Simulator 可用 `-TongpinServerURL http://127.0.0.1:4181/` 把 API 指向本机预览服务器；网页本身仍从 App bundle 加载。正式版 API 连接 `https://otisuki.xyz/music/`。

## 更新

界面资源随 iOS App 版本发布，通过 TestFlight 或 App Store 安装更新。iOS 不从服务器热替换 App 的 JavaScript/CSS。音乐、歌单、账号和播放状态继续通过同频服务器 API 获取。

Safari 网易云连接器尚未加入此 App。后续将作为随 App 分发的 Safari Web Extension 单独实现，并经过用户授权后只连接用户自己的网易云账号。
