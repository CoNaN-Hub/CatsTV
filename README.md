# Cat’s TV

Cat’s TV 是面向影视创作的本地工作台。通过 Chat 和 SuperAgent 整理创意，在画布里编排图像、视频、配音和音乐。

## 工程目录

- `web/` 包含首页、画布、Chat 和设置。
- `backend/` 包含本机服务、桌面端和 `catstv` 命令行工具。
- `agent-host/` 负责 Agent 会话和任务执行。
- `tools/catstv-browser-bridge/` 是浏览器扩展目录。
- `plugin-packages/` 和 `plugins/catstv-skills/` 分别保存插件源码和 Agent 技能。

## 本地预览

已配置本地工具包和依赖的开发环境可运行 `bash scripts/catstv-preview.sh all`。预览会在本机启动前端、后端和工具服务。单独检验后端和 CLI 构建可运行 `bash scripts/catstv-preview.sh build`。

默认数据目录为工程同级的 `CatsTV-Data`。可以通过 `CANVAS_BACKEND_DATA_DIR` 指定其他目录。迁移旧工作区前先关闭服务并备份完整数据目录。数据库、凭据和素材留在本机。

## 命名与兼容

产品显示名为 Cat’s TV，工程名为 `CatsTV`，命令行与文件前缀为 `catstv`，环境变量使用 `CATSTV_` 前缀。外部服务地址、已保存的模型渠道标识、协议版本和旧格式读取逻辑保留兼容性。

许可及上游归属见 [LICENSE](LICENSE)、[NOTICE](NOTICE) 和 [第三方声明](THIRD_PARTY_NOTICES.md)。
