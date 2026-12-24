# CatsTV Windows 构建与打包

Windows 版以 **CatsTV** 身份单独构建和分发。构建产物与现有 BeefTV 安装并存，安装器只操作 CatsTV 自己的程序目录、快捷方式、卸载项和 `catstv://` 协议。

## 环境

构建机需要：

- Windows 10/11 x64。
- Go 1.25 或更高版本，并启用 CGO；如果 Go 不在 `PATH`，可用 `BEEFTV_GO_DIR` 指向包含 `bin\go.exe` 的工具链目录。
- Bun，用于前端和随包运行时。
- Python 3，用于调用 NSIS 打包。
- 可被 `gcc`、`clang` 或 `CC` 找到的 C 编译器，供 SQLite 驱动编译。
- NSIS 3（`makensis.exe` 在 `PATH`，或位于 `C:\Program Files (x86)\NSIS`）。
- WebView2 运行时；Windows 11 通常已安装。

脚本不会自动安装这些工具，也不会修改系统级 `PATH`。

## 一条命令构建

在仓库根目录运行：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\build-catstv-windows-release.ps1
```

默认先构建原生 Windows 载荷，再在临时目录生成两个文件；两个都成功后才移动到 `dist\`：

```text
dist\CatsTV-vX.Y.Z-windows-amd64-setup.exe
dist\CatsTV-vX.Y.Z-windows-amd64.zip
```

可用 `-OutputDir D:\artifacts\catstv` 改输出目录。安装包只接受稳定版本号（`VERSION` 形如 `vX.Y.Z`）。

原生载荷来自已有的 Wails 构建流水线，CatsTV 配置会：

- 生成 `backend\cmd\desktop\build\bin\CatsTV.exe`。
- 让可执行文件的 ProductName、FileDescription 和协议元数据使用 CatsTV。
- 收集 `plugin-packages\*.beeftv-plugin`、`cli\beeftv.exe`、`agent-host\`、捆绑插件、媒体运行时和许可证。
- 构建完成后恢复仓库中的 `wails.json`，不改变 macOS/Linux 的 BeefTV 工程身份。

便携 ZIP 只收录 `CatsTV.exe`、`plugin-packages\`、`cli\`、`agent-host\` 及可选的 `media-runtime\`，不会把调试文件、配置、数据库或用户数据打进包。

## 安装器行为

NSIS 模板由 BeefTV 与 CatsTV 共用，产品参数由打包脚本传入。CatsTV 安装器：

| 项目 | CatsTV 值 |
| --- | --- |
| 显示名称 | `CatsTV` |
| 主程序 | `CatsTV.exe` |
| 默认安装目录 | `%LOCALAPPDATA%\Programs\CatsTV` |
| 应用数据目录 | `%APPDATA%\CatsTV` |
| WebView2 配置目录 | `%APPDATA%\CatsTV.exe\EBWebView` |
| 安装日志 | `%LOCALAPPDATA%\CatsTV\Installer` |
| 协议 | `catstv://` |
| 卸载注册表项 | `HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\CatsTV` |

安装器按当前用户运行，不请求管理员权限，支持覆盖升级、保留用户项目、卸载和自定义目录。它只关闭或清理 CatsTV 与随包 CLI，不读取、迁移或删除 BeefTV 的安装和数据。

## 发布前检查

脚本成功只证明本机完成了编译和归档。正式交付前还必须在干净的 Windows 环境验证：

1. 安装到默认目录，确认开始菜单、桌面快捷方式和 `catstv://` 注册正确。
2. 启动 `CatsTV.exe`，确认窗口、数据目录、WebView2 目录和版本资源都显示 CatsTV。
3. 安装 BeefTV 后再安装 CatsTV，确认两个程序、协议和数据目录互不影响。
4. 覆盖升级、卸载及删除用户数据后的重装行为符合预期。
5. 对最终 EXE 使用 CatsTV 发布主体签名并验证 Authenticode。

当前构建不注入自动更新公钥，也不会继承 BeefTV 的更新源。自动更新在拥有 CatsTV 独立更新源与签名密钥后再启用；在此之前通过安装包或便携 ZIP 手动更新。
