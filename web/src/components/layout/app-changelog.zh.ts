/** 应用内只记录 Cat’s TV 的产品更新。发布流程使用仓库根目录的 CHANGELOG.md。 */
export const appChangelogZh: { version: string; changes: { title: string; text: string }[] }[] = [
    {
        version: "v1.0.1",
        changes: [
            {
                title: "图层拆分",
                text: "在「工具 → 图像创作」打开图层拆分。可以分别选择看图模型与拆分模型，也可以手填前景清单，核对生成任务数后再拆分。",
            },
            {
                title: "项目会话",
                text: "同项目的画布共享 Gemini、Google Flow 和 Flow Music 的网页会话。切回项目后可以继续。保持浏览器运行，关闭网页后下次任务会尝试重新打开原会话。",
            },
            {
                title: "Flow Music",
                text: "适配新版音乐模型选择和歌曲回填。取回结果时只查找原任务，找不到时不会再次生成。",
            },
            {
                title: "扩展升级",
                text: "请在浏览器中重新加载 0.1.42 版扩展。若此前选用了旧目录，可在「设置 → CLI 接入」定位新目录。使用 Flow Music 需要单独授予网站访问权限。",
            },
        ],
    },
    {
        version: "v1.0.0",
        changes: [
            {
                title: "画布菜单",
                text: "右键点击空白处或点底部加号，可添加六种节点或上传素材。",
            },
            {
                title: "3D 导演台",
                text: "Super Agent 可搭建场景、布置多个机位并检查运镜。演员的动作和表情可按时间点调整。",
            },
            {
                title: "对话与画布",
                text: "Chat 默认打开新对话，也能从历史记录继续。点击「在画布上查看」可在右侧展开画布。",
            },
            {
                title: "生成模型",
                text: "图片、视频、配乐、音效和配音可分别设置默认模型，供 Chat 和 Super Agent 使用。",
            },
            {
                title: "网页导入 Skill",
                text: "优先读取公开的正文和参考文件。只有简介时，可选择重建并预览，再决定是否安装。",
            },
        ],
    },
];
