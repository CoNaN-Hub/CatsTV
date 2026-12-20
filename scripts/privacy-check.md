# 本地提交和桌面发布检查

新克隆在仓库根目录执行 `git config --local core.hooksPath .githooks`，需要 Python 3.9 以上和 Git。已有其他 hooks 时先合并。Git 不会自动给其他克隆启用这项设置。

- pre-commit 读取暂存区的对象，pre-push 读取待推送范围，包括后来已删除的文件和提交说明。
- `python3 scripts/privacy-check.py source` 检查工作树中的跟踪文件、未忽略的新增文件、根目录和 web 的环境配置。桌面构建脚本首先调用它。
- `python3 scripts/privacy-check.py payload 路径` 检查应用目录及嵌套 ZIP。安装包和更新包生成前使用这项检查。
- `python3 scripts/privacy-check.py history --all` 检查本地所有引用。审计 GitHub 时先完整获取需要审计的远端引用。浅克隆或缺失对象会导致检查失败。

命中时只报告类型、路径和短对象 ID。先检查文件来源，把个人数据移到仓库外。privacy-samples.json 按作用域和规则保存测试样例、公开文档、引用编号和依赖示例的 SHA-256。禁止直接把新扫描结果批量加入例外。应用内的第三方公开标识单独按摘要匹配。

规则识别常见凭据格式、个人路径、特定邮箱和手机号格式、数据库和私人文件路径。依赖包的常规署名文件不做邮箱筛查。历史中的本机邮箱会报错，其余非 GitHub 署名按数量提示。这些检查无法识别所有自定义格式、图片中的文字、加密文件或离线不可见的引用。Git hooks 仅在启用的克隆内运行，可以被跳过。
