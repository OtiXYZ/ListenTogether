# 同频网易云连接器（待用户确认后安装）

此目录是可审阅的 Manifest V3 源码模板。默认公钥、keyId和扩展ID均为空，连接功能禁用；没有安装扩展、申请权限或读取真实 Cookie。

本连接器仅面向桌面版Chrome/Edge。连接票绑定发起操作的当前同频会话，手机或其他浏览器会话不会自动继承本次授权。当前需求是用户自有网易云会员授权；QQ没有会员，本连接器也不提供QQ会员或权益。

发布构建须以固定服务器SPKI公钥填写`config.js`，设置与`manifest.key`对应的稳定扩展ID，再生成有hash的用户审阅包。网页不能提供或替换公钥。运行时配置或扩展ID不符时不打开读取确认，也不读取凭据。不要直接加载占位模板作为生产包。

## 用户会看到什么

从`https://otisuki.xyz/music/`的音乐账号入口发起后，扩展确认小窗明确说明：只读取`MUSIC_U`，密文经当前同频网页交给该自有服务保存。每次必须再次点击确认，浏览器随后决定是否授予临时可选权限。不需要复制Cookie。

权限为`cookies`及`https://music.163.com/*`。**浏览器的权限粒度是相应站点的Cookie，可读写，并不能物理限定为只读某个名称**；本代码仅调用一次`cookies.get`读取MUSIC_U，不修改Cookie。没有content script、全站权限、otisuki主机访问、webRequest、debugger或浏览记录权限。操作结束撤销两个可选权限；撤销不能确认时返回错误而不交付信封。

扩展不会检查密码、读取其他网站凭据、修改网易云安全设置或解决验证码。若当前浏览器官网没有有效网页登录态，应先正常官方登录；扩展不能凭空获得会员或无损权益。

## 数据边界

- 仅接受指定HTTPS网页的顶层tab消息；UUIDv4 flowId、32字节base64url nonce、16hex keyId及120秒内期限需匹配。最多4个待确认请求，FIFO一次只显示一个窗口。
- nonce保留在service worker内存；小窗URL只有随机requestId。关窗、原网页关闭/加载、取消、过期均终止请求。Worker重启不恢复凭据或待确认请求，并撤销遗留权限。
- 确认页面不接触MUSIC_U。Worker用固定公钥RSA-OAEP-SHA256封装新AES256-GCM密钥，12字节随机IV；AAD固定绑定版本、同频origin、`/music/`、平台和flowId。
- 明文仅为`{flowId,nonce,cookieValue}`。Cookie值为至多4096字节ASCII，无分号/控制字符，完整JSON编码至多8192字节。网页仅得到`{envelope}`；不能解密凭据。没有原始Cookie、nonce的URL、扩展存储、剪贴板、日志或第三方网络请求。
- 服务端仍须核验单次sid绑定票、期限和平台账户后才能保存；原始MUSIC_U只交用户自有服务。服务端不得因解密成功就宣称会员或实际无损已验证。

MV3回调显式返回`true`保留异步消息通道，不依赖Chrome148新增的Promise listener。确认按钮直接调用`permissions.request`以保留真实点击手势。自动化测试仅用mock Cookie与权限，并用真实WebCrypto验证信封；不等于已安装、真实浏览器权限或会员播放验收。

官方API依据：[Cookie权限](https://developer.chrome.com/docs/extensions/reference/api/cookies)、[网页消息](https://developer.chrome.com/docs/extensions/develop/concepts/messaging#external-webpage)。
