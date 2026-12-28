# 同频桌面安装器模板

模板只依赖已组装的客户端。换版本时换输入目录，保留 art 里的图、窗口布局和按钮逻辑即可。两个构建器默认写入 dist，拒绝覆盖已有同名包。请从全新、无用户数据的构建目录打包。

## macOS

在 macOS 上执行，使用 Python 3 虚拟环境及系统自带的 hdiutil、lipo、codesign。

```bash
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
.venv/bin/python mac.py "/path/to/同频.app" --output dist
```

- 从 .app 的 Info.plist 读取名称、版本、主程序和图标，根据 Mach-O 确定 arm64、x86_64 或 universal。输入目录同级的 LICENSE 文件会放入磁盘映像的隐藏许可目录。
- 会校验应用签名、生成浅色网格 DMG、校验磁盘映像、只读回挂并复查应用签名与 Applications 软链接。不会改写输入的 .app。先准备好签名完整的应用，正式发行时使用开发者签名并办理公证。
- Finder 内容窗口 680 × 400，拖放图标中心为 (172,184) 与 (508,184)。替换背景要同步提供 art/grid.png 和 art/grid@2x.png，分别为 680 × 400、1360 × 800。修改坐标在 mac.py 中完成。

## Windows x64

在 Windows 11 的开发环境中，使用自带 .NET Framework 4.8 的 x64 C# 编译器和 WPF。普通用户即可执行，无需系统级安装构建工具。使用受信任且允许本地脚本的 Windows PowerShell 5.1。

```powershell
.\Build-Windows.ps1 -Payload 'D:\build\Tongpin-win32-x64' -Output 'D:\dist'
```

输入为完整 Windows x64 展开目录，根目录只有一个同频主 EXE，保留 Electron 的 DLL、locales、LICENSE 与 Chromium 许可证。resources/app/package.json 的 name 需要是 tongpin-desktop，version 使用 x.y.z，可选 buildNumber。版本号、可执行文件名、安装体积随输入读取。包内只放程序、客户端资源和许可文件。

如果使用上一阶段的 package-windows.mjs 生成的未签名目录，可以先给主程序套图标和版本信息。Node.js 22 以上，在模板目录运行以下两条命令。已完成品牌处理或已签名的应用直接进入上面的打包步骤。

```powershell
npm ci --ignore-scripts
node .\brand.mjs 'D:\build\Tongpin-win32-x64' 9
```

安装器使用当前登录用户的本机程序目录，固定为 %LOCALAPPDATA%\Programs\Tongpin\Desktop。默认添加开始菜单和桌面入口，桌面快捷方式可取消。安装器离线自包含。覆盖安装前应退出同频，旧便携版目录独立保留。更新时应用文件采用临时目录解包，再切换目录。卸载可以从系统设置的「已安装的应用」或 Uninstall.exe 进入，会保留用户配置。换版本请继续用相同的安装目录和注册表键。

- Window.xaml 管理安装、更新、完成、卸载页面的共同布局，Setup.cs 管理流程，setup.manifest 声明按当前用户执行。art/hero.png 是双倍尺寸背景，art/icon.png 与 art/app.ico 是品牌图标。
- 输出只有一个 Setup.exe。该模板包含本地覆盖更新与卸载，联网版本分发仍由客户端和发行流程负责。
- 正式外发需单独处理 Windows 代码签名。当前模板没有附带签名材料、证书或公证账号。

## 换包验收

1. 先在隔离工作目录完成桌面客户端构建，确认版本、架构、授权站点及桌面功能。记录输入产物哈希。
2. Mac 双击 DMG 核对网格和箭头，拖放至应用程序后检查启动与签名。Windows 分别核对安装页、开始菜单、安装记录、同版重装、卸载和旧便携版共存。
3. 在隔离用户中验证新版本的实际功能，特别是播放进度条、菜单栏歌词和窗口控制按钮。
4. 完成签名、公证与平台验收后再计算分发文件校验和。此模板不会上传文件或修改下载页面。
