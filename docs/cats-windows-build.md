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

## 持续集成与真实生命周期验收

`.github/workflows/catstv-windows-ci.yml` 是 CatsTV Windows 的独立 CI，支持 `pull_request` 路径触发和 `workflow_dispatch` 手动触发：

- `windows-contract`：在 Windows runner 上运行 `scripts/test_smoke_desktop_installer.py`（编译 BeefTV 与 CatsTV 两套 NSIS 安装包并校验产品契约）、`go test ./internal/desktopupdate ./cmd/update-release ./internal/webviewlock`、PowerShell 语法校验和工作流 YAML 校验。
- `windows-lifecycle`：先用 `--probe-only --product catstv` 验证 WebView2 缓存探针、NSIS 目录锁重试与安装互斥量；随后在不注入任何 CatsTV 更新配置的情况下构建 `CatsTV.exe`、NSIS 安装包和便携 ZIP，再运行完整的安装生命周期验收。

真实生命周期验收只在干净的 Windows runner 上执行（脚本要求 `GITHUB_ACTIONS=true`，不会在开发者本机自动安装或卸载）：

1. 启动便携版，确认 SQLite 数据位于 `%APPDATA%\CatsTV`，并确认真实 CatsTV 使用 `%APPDATA%\CatsTV.exe\EBWebView`。
2. 在 `%LOCALAPPDATA%\Programs\BeefTV`、`%APPDATA%\BeefTV`、`%APPDATA%\BeefTV.exe`、桌面与开始菜单快捷方式、BeefTV 卸载项和 `beeftv://` 协议下创建 BeefTV 哨兵快照。
3. 静默安装 CatsTV，校验卸载项、快捷方式、`catstv://` 协议和安装目录中的完整载荷哈希。
4. 启动已安装的 CatsTV；在程序运行时再次执行安装，确认旧实例自动退出并完成覆盖升级。
5. 持有安装目录锁时验证升级失败不改变旧程序，释放后重试成功；持有 `Local\CatsTV.Installation` 互斥量时，安装器与卸载器都拒绝并发执行。
6. 卸载后确认 CatsTV 程序文件、快捷方式、协议和卸载项被清除，而 `%APPDATA%\CatsTV`、WebView 缓存以及全部 BeefTV 哨兵逐字节保持不变。重新安装、启动并最终卸载后，用户项目和草稿仍然保留。

CI 不读取 `CATSTV_UPDATER_PRIVATE_KEY`、`CATSTV_UPDATER_PUBLIC_KEY` 或 `CATSTV_UPDATER_FEED_URL`，PR 构建的自动更新保持关闭。`release-catstv-windows.yml` 在生成签名清单之前也会运行同一个 CatsTV 生命周期脚本。维护者可在 Actions 页面手动触发 `CatsTV Windows CI`。

## 发布前检查

CatsTV Windows CI 已自动覆盖以下安装、升级与共存检查；正式交付前仍需在干净的 Windows 环境补充人工确认：

1. 安装到默认目录，确认开始菜单、桌面快捷方式和 `catstv://` 注册正确。
2. 启动 `CatsTV.exe`，确认窗口、数据目录、WebView2 目录和版本资源都显示 CatsTV。
3. 安装 BeefTV 后再安装 CatsTV，确认两个程序、协议和数据目录互不影响。
4. 覆盖升级、卸载及删除用户数据后的重装行为符合预期。
5. 对最终 EXE 使用 CatsTV 发布主体签名并验证 Authenticode。

## 自动更新与签名发布

CatsTV 与 BeefTV 使用完全分开的更新身份。CatsTV 不继承 BeefTV 的更新源、镜像域名、公钥、私钥或临时目录。

### 更新信任规则

- CatsTV 只有在构建时同时注入 `CATSTV_UPDATER_FEED_URL` 与 `CATSTV_UPDATER_PUBLIC_KEY` 才启用自动更新；两者都未配置时正常构建并保持更新功能关闭，只配置其一时构建脚本直接报错。
- `CATSTV_UPDATER_FEED_URL` 必须是带目录层级的 HTTPS 地址，例如 `https://updates.example.com/catstv/desktop-update-v2.json`。
- 清单中的安装包和增量包只能来自该 feed 的同一 HTTPS 源，且路径必须位于 feed 所在目录之下。例如上述 feed 只信任 `https://updates.example.com/catstv/...`。
- CatsTV 不接受 `updates.beefapi.com`、`cnb.cool`、BeefTV 腾讯 COS 域名或 BeefTV 更新包文件名，即使清单签名本身有效。
- CatsTV 提供 Windows 平台更新，安装包必须是包含 `CatsTV.exe` 的便携 ZIP；产物命名为 `CatsTV-vX.Y.Z-windows-amd64.zip`，增量包命名为 `CatsTV-vX.Y.Z-windows-amd64-from-vOLD.delta.zip`。
- Windows 更新器使用 `.CatsTV.update.lock`、`.catstv-update-*`、`CatsTV-update-helper.exe`、`.catstv-failed` 和 `%APPDATA%\CatsTV`，不会扫描、加锁或清理 BeefTV 的文件。

### 独立密钥与变量

签名工具按产品选择环境变量，不会在 CatsTV 缺少自己的私钥时回退读取 BeefTV 私钥。

| 用途 | CatsTV 名称 | BeefTV 名称（不得混用） |
| --- | --- | --- |
| 签名私钥 | `CATSTV_UPDATER_PRIVATE_KEY` | `BEEFTV_UPDATER_PRIVATE_KEY` |
| 验签公钥 | `CATSTV_UPDATER_PUBLIC_KEY` | `BEEFTV_UPDATER_PUBLIC_KEY` |
| 更新 feed | `CATSTV_UPDATER_FEED_URL` | `BEEFTV_UPDATER_FEED_URL` |
| 下载前缀 | `CATSTV_UPDATER_DOWNLOAD_BASE` | `UPDATER_DOWNLOAD_BASE` |

维护者在自己的受控机器或密钥系统中生成 CatsTV 专用 Ed25519 密钥对：

```powershell
Set-Location backend
go run ./cmd/update-release gen-key `
  --private-key D:\secure\catstv-updater.private `
  --public-key D:\secure\catstv-updater.public
```

私钥文件只保存到受控密钥存储或 GitHub Environment Secret，不提交到仓库，也不上传为构建产物。仓库和测试只使用临时生成的测试密钥。

### 手工发布工作流

`.github/workflows/release-catstv-windows.yml` 是独立的 CatsTV 发布入口，只支持从 `main` 手工触发，并要求输入与 `VERSION` 相同的 `confirm_version`。

维护者需要在 GitHub 仓库设置中完成以下配置：

1. 新建名为 `cats-release` 的 Environment，并配置 Required reviewers。审批在作业读取 CatsTV 私钥之前生效。
2. 在 `cats-release` 中设置 Environment Secret `CATSTV_UPDATER_PRIVATE_KEY`，值为 CatsTV 专用私钥全文。
3. 在 `cats-release` 中设置三个 Environment Variables：`CATSTV_UPDATER_PUBLIC_KEY`、`CATSTV_UPDATER_FEED_URL`、`CATSTV_UPDATER_DOWNLOAD_BASE`。
4. 保护 `main` 分支，防止未审查的改动改变构建脚本或工作流后直接取得签名资格。

工作流执行顺序：

1. 校验版本、HTTPS 地址、公钥格式和 CatsTV 专用私钥是否存在。
2. 在 Windows runner 上构建原生载荷、NSIS 安装包和便携 ZIP，并把 CatsTV feed 与公钥注入程序。
3. 生成 schema 2 的 CatsTV 更新清单并用 CatsTV 私钥签名，再立即使用 CatsTV 公钥和 feed 策略验签。
4. 只上传 Actions artifact 供维护者下载、复验和人工审批发布。

该工作流不会自动创建 GitHub Release、激活公网 feed、上传 R2/CNB/COS，也不会调用任何 BeefTV 发布脚本。实际对外发布和 feed 切换由维护者在产物验收后通过 CatsTV 自己的发布流程完成。

### 手工签名命令

维护者本地或受控发布机可以显式指定 CatsTV 产品：

```powershell
Set-Location backend
go run ./cmd/update-release sign `
  --product catstv `
  --schema 2 `
  --version v1.6.0 `
  --commit <完整 Git SHA> `
  --changelog ..\CHANGELOG.md `
  --feed-url https://updates.example.com/catstv/desktop-update-v2.json `
  --download-base https://updates.example.com/catstv `
  --expect-public-key $env:CATSTV_UPDATER_PUBLIC_KEY `
  --require-platforms windows-amd64 `
  --asset windows-amd64=..\dist\CatsTV-v1.6.0-windows-amd64.zip `
  --output ..\dist\CatsTV-v1.6.0-windows-amd64-desktop-update-v2.json

go run ./cmd/update-release verify `
  --product catstv `
  --feed-url https://updates.example.com/catstv/desktop-update-v2.json `
  --public-key-text $env:CATSTV_UPDATER_PUBLIC_KEY `
  --envelope ..\dist\CatsTV-v1.6.0-windows-amd64-desktop-update-v2.json
```

上述 `example.com` 仅用于说明格式。正式 CatsTV 域名由维护者在启用自动更新前配置；本仓库不内置、不猜测 CatsTV 生产域名。
