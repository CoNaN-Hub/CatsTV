/** 应用内只记录 Cat’s TV 的产品更新。发布流程使用仓库根目录的 CHANGELOG.md。 */
export const appChangelogZh: { version: string; changes: { title: string; text: string }[] }[] = [
    {
        version: "v2.4.2",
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
