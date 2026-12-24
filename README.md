# 同频 · ListenTogether

同频打开后进入个人音乐首页，可从推荐、搜索或歌单直接播放。和朋友一起听时，输入对方的房间口令，或创建房间并把口令发给朋友。网页版支持 QQ 音乐和网易云搜索、歌单导入以及房间同步播放。`mobile/` 包含 Android 和鸿蒙客户端。

## 本地运行

需要 Node.js 24 或以上。第一次启动会构建 Folia 歌词渲染器，需要访问其源码和锁文件中的构建依赖。生成的网页资源由同频提供。

```sh
npm run install:ci
npm run dev:local -- --host 127.0.0.1
```

打开 [本地简版](http://127.0.0.1:4180/)或[完整网页界面](http://127.0.0.1:4180/music.html)。本地服务使用 SQLite 保存房间状态，通过 SSE 推送更新。运行参数见[本地多人播放说明](docs/local-playback.md)。

## 测试与打包

```sh
npm run check
npm test
node scripts/package-selfhost.mjs
```

发布包生成在 `output/selfhost/`。账号授权、房间口令和签名私钥在各自环境配置。浏览器连接器、Android 安装包和网页更新包按发布说明生成。

- [服务器部署和更新](docs/self-hosting.md)
- [网易云浏览器连接器](docs/netease-browser-bridge-r021.md)
- [Android 客户端](mobile/android/README.md)
- [鸿蒙客户端](mobile/harmony/README.md)

历史文档中的用户昵称、网络地址和部署路径已替换为示例。部署前请按[自托管说明](docs/self-hosting.md)配置自己的站点和路由。

## 开源许可

同频按 [GNU AGPL 3.0](LICENSE) 发布。歌词模式使用 [Folia v0.7.28](https://github.com/chthollyphile/folia-major/tree/a44758bbc02929225ca7304b5a4c4580d7b4e87b) 的渲染器。适配补丁和构建配置在 [vendor/folia](vendor/folia/)。`npm run build:folia` 按固定提交和 SHA-256 构建，保留 Folia 和渲染资源各自的许可声明。
