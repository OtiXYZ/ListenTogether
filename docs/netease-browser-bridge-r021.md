> 2026-11-06续行：用户已手动加载连接器；正常确认后当前正式Edge会话已实际连接网易云Xenithoxetine。此前待安装/NE0是历史快照。会员完整播放与FLAC文件、CDN兼容修复和正式实播见 [R022](netease-member-r022.md)；手机/其它sid不会自动继承。

# 网易云网页登录连接器 R021（待安装许可）

2026-11-06。用户已扫码，并更正为只有网易云有会员、QQ没有。本次正式页面仍为verification_required、没有官方验证入口；服务器只读inventory仍为QQ1、网易云0，不能把扫码视为授权成功。

本轮改用正常官方网页登录后的受限浏览器桥。没有安装扩展、请求真实浏览器权限或读取真实Cookie，尚无新网易云会员音频或FLAC实播证据。

## 已上线的具体结果

- 正式网站音乐账号新增“连接官网登录”和连接器下载。PC扫码仍保留。
- 可安装ZIP：https://otisuki.xyz/music/netease-browser-bridge.zip
- ZIP SHA256：072277087519e8c9211bef0042b82fb86760b55694baba914aeebfcee2299118；12,351字节，8个文件。
- 已配置的解压目录：`web/output/netease-browser-bridge-r021b-579d5e134f0352aa`。`deploy/netease-browser-bridge`是安全禁用的源码模板，不能直接作为生产安装包。
- 固定扩展ID `fhjnfobdepadfckkeneahcmbgeajjnkg`，固定服务器公钥标识 `579d5e134f0352aa`。ZIP只含公钥，没有私钥或音乐授权。

## 权限与数据路径

仅桌面Chrome/Edge，当前同频会话授权；手机、其他浏览器或同名新会话不会自动继承。连接器不提供QQ会员，也不能创造网易云会员权益。

Manifest仅声明可选cookies权限、`https://music.163.com/*`可选主机权限，和只允许`https://otisuki.xyz/music/*`的外部消息。没有content script、全站权限、otisuki主机权限、webRequest、debugger或浏览记录权限。浏览器权限粒度可访问网易云站点Cookie，不能物理限制为只读一个名称；代码只调用一次cookies.get(MUSIC_U)，不写Cookie。每次用户点确认才请求/使用权限，操作后移除临时权限；撤权失败不交付密文，网站显示固定撤权说明。

当前同频已鉴权页面发起120秒单次nonce，绑定sid；扩展固定生产公钥以RSA-OAEP-SHA256+AES256-GCM封装MUSIC_U，AAD绑定版本/origin/path/平台/flowId。页面仅转发密文，经原有同源JSON POST进入服务器。服务器先原子消费意图、解密与核验，再请求固定网易云account接口；异步后重新DB鉴权及检查撤销状态，最后同步写现有加密vault。解密成功不等于账号/会员验证成功，失败不覆盖旧授权。

原始MUSIC_U不进入普通网页、日志、剪贴板或扩展存储。nonce只在短期内存，确认页只收随机requestId。私钥在服务器account私有目录、600权限，未导出；现有账号加密文件与原key不变。卸载扩展不会自动删除已保存的服务器授权，应在同频音乐账号“断开连接”清除。

## 验证

- 最终425/425测试通过，npm run check、新模块/扩展JS语法与diff检查通过。含WebCrypto→Node真实信封互通、nonce重放/跨sid/篡改、验证途中logout/cancel/超时、失败保留旧授权、可选权限拒绝不读Cookie、权限事件竞态、慢撤权中取消/导航/过期、固定公钥/AAD及大小边界。全部凭据为假值，未用测试代替真实登录。
- Edge真实隔离网页的入口、下载链接、缺扩展固定错误通过；当前未安装时不会误报连接。没有真实Cookie读取。
- 确认页仅以普通本地HTML安全预览；440×640无横向溢出，确认按钮475–522px可见。它不是已安装扩展或浏览器权限弹窗的验收。
- 正式Edge刷新app.f885db0d7c4a26e8.js，看到新入口及下载；原NE《共感覚おばけ》仍203.146667秒、暂停203、readyState4，无音频错误。未改变生产歌曲/队列或启动音频。

## 部署与保留

已上线listentogether-20261106-browser-r021，包SHA256 08202935b974a3adcec68e50ad1666ad3e4ddd5b04865e17f619d939bb62f6d8，51运行文件hash一致，service active。公网HTML/bundle/ZIP均no-store及hash一致，未登录bridge401、私有源码/私钥404。R020保留回滚。

room1/library6/playlists6逐行不变；升级前后全部账号/加密文件（含新桥私钥）、env与受保护路由配置不变。桥私钥是本轮在服务器生成的新文件，不是从用户浏览器取得的凭据。无音频中转/转码、新运行依赖或常驻桌面容器；没有新增CPU/流量基准。

证据：output/browser-r021-tests.log、browser-r021-targeted.log、netease-browser-bridge-build.json、output/selfhost/*browser-r021*.json。browser-r021-confirm-preview.png为安全预览，browser-r021-live-entry.png为正式入口。

## 下一步

先让用户审阅具体ZIP/源码及权限，再获得安装与读取本人MUSIC_U并交自有服务的明确当场许可。之后由用户正常官方登录/验证码，连接器传递真实会话，核验账户与现有会员；再做两首网易云会员曲与实际FLAC/位深采样率/原生解码/完整时长/刷新/跳转验收。当前目标未完成。手机独立会话授权仍需后续安全方案，不把本机授权说成手机自动具备。

收尾关闭本轮4212内存QA、SSH、防休眠；正式服务和当前账号面板保留。可观察周剩39%，短时未提供；没有用重置券或购买额度。

依据：[Chrome外部网页消息](https://developer.chrome.com/docs/extensions/develop/concepts/messaging#external-webpage)、[可选权限](https://developer.chrome.com/docs/extensions/reference/api/permissions)。协议事实与自有实现分开，未执行外部未审阅脚本。
