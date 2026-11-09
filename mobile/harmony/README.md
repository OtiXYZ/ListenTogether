# 同频 HarmonyOS 测试包

应用 ID 为 `xyz.otisuki.tongpin`。当前版本为 `0.1.0`，使用 DevEco Studio 26.0.0 和 API 26 SDK 构建，工程声明最低 API 17。

```sh
cd /Users/otixyzowo/Documents/ListenTogether/web/mobile/harmony
./build.sh
```

脚本使用 `/Applications/DevEco-Studio.app` 内的 SDK、Node、JBR 和 Hvigor。若安装位置不同，将 `DEVECO_CLI_STUDIO_PATH` 指向实际的 `.app`。脚本每次从 `../shared/netease-bridge.js` 复制适配器，构建后从 HAP 内读取并与共享源逐字节比较。

成品为 `/Users/otixyzowo/Documents/ListenTogether/output/mobile/tongpin-harmony-0.1.0-unsigned.hap`。这是无签名调试包。可以在鸿蒙模拟器试用，真机安装需在 DevEco Studio 配置该设备的调试签名。首启协议由使用者确认。

## 异地真机安装

如果测试者身边有电脑，手机无需连接开发者的 Mac：

1. 手机上在「设置 → 关于手机」连续点 7 次软件版本号，按提示重启。在「开发者选项」打开 USB 调试，用数据线连接身边的电脑，并在手机上确认授权。[华为开发者选项说明](https://consumer.huawei.com/cn/support/content/zh-cn02842747/)
2. 在电脑端使用 [华为 HDC](https://developer.huawei.com/consumer/cn/doc/HarmonyOS-Guides/hdc/)，执行 `hdc list targets` 确认设备连接，再用 `hdc shell bm get --udid` 取得 64 位 UDID。只需将 UDID 和 HarmonyOS 软件版本私下发给开发者。[华为设备注册说明](https://developer.huawei.com/consumer/cn/doc/App/agc-help-add-device-0000001946142249/)
3. 开发者在 HarmonyOS 开发者中心为 `xyz.otisuki.tongpin` 注册该设备并选用调试证书，下载包含该 UDID 的[调试 Profile](https://developer.huawei.com/consumer/cn/doc/app/agc-help-debug-profile-0000002248181278/)。在 DevEco Studio 的 Project Structure → Signing Configs 配置对应 `.p12`、`.cer` 和 `.p7b`，构建并验签。现有 `build.sh` 只导出未签名包，不能当作签名出包入口。
4. 仅交付签名 HAP。测试者在电脑上运行 `hdc install "Tongpin-Harmony-0.1.0-signed.hap"`（文件名以收到的为准），在手机上打开同频，依次验证登录、加入房间和实际出声。[华为真机安装说明](https://developer.huawei.com/consumer/cn/doc/harmonyos-faqs/app-debugging-faq-0005/)

如果测试者只有手机，用[官方邀请测试](https://developer.huawei.com/consumer/cn/doc/app/agc-help-invite-test-overview-0000002287701773/)向指定用户分发：提交发布版 `.app`，外部首版审核通过后，测试者在手机上从邀请链接安装，无需提供 UDID。[指定设备发布](https://developer.huawei.com/consumer/cn/doc/app/agc-help-internal-test-guide-0000002295325149/)的自托管安装仅支持企业开发者。

## 安装后试用

1. 启动后打开同频网页，并登录同频。
2. 点原生顶栏的「网易云官网登录」，在应用内打开网易云官方页面，由本人完成平台登录。
3. 返回同频，在「音乐账号」中点「连接官网登录」，再在 App 中确认。应用使用同频既有连接协议提交加密后的授权，网页会显示服务端验证结果。

网易云官网页使用单独的临时 WebView 会话。只有同频 HTTPS 页面可以取得本次文档专用的消息端口。授权确认后，应用从自己的网易云会话选取 `MUSIC_U`，用部署公钥和一次性密钥封装，网页只收到密文。没有通用网页 Cookie 接口。

此版本的播放仍由内嵌网页完成。HAP 构建、资源完整性与消息适配器已经验证。模拟器、物理手机、网易云真人登录、会员实播和锁屏同步仍待验收。
