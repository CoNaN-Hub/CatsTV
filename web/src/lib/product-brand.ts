// Display values only. Storage keys, file formats and external integrations have stable IDs.
export const PRODUCT_NAME = "Cat’s TV";
export const PRODUCT_SLUG = "cats-tv";

// Keep the build identifier for update checks and release-note lookup.
export function productVersionLabel(version: string) {
    return version === "v2.4.2" ? "v1.0.0beta" : version;
}

// Older catalog responses can refer to the previous host. Keep URLs, package IDs and paths intact.
export function formatCatalogCopy(text: string, field: "description" | "author" = "description"): string {
    if (field === "author") return /^catstv(?: contributors)?$/i.test(text.trim()) ? "上游项目团队" : text;
    return text.replace(/(?<![\w./@-])catstv(?![\w/.-])/gi, PRODUCT_NAME);
}

// Keep upstream package IDs and executable examples intact outside the product guide.
const pluginGuides = new Map([
    ["catstv-plugin-comfyui", "启动 ComfyUI，在模型配置中添加 ComfyUI 服务并填写服务地址。保存工作流，设置输入与输出后，在画布中选择对应工作流。取消画布任务后，如需停止渲染，请在 ComfyUI 中取消队列任务。"],
    ["catstv-plugin-runninghub", "在模型配置中添加 RunningHub 服务并填写 API Key。选择工作流或 AI 应用，配置输入和输出，在画布中选择对应模型并提交任务。"],
    ["catstv-plugin-eagle-asset-connector", "打开 Eagle 并切换到要使用的素材库。在资产中选择 Eagle 来源，按文件夹浏览素材。写入前请确认当前打开的是目标素材库。"],
    ["catstv-plugin-media-conversion", "在画布中添加媒体转换节点，连接图片或视频首帧，选择灰度、边缘或线稿等处理方式。若提示服务未连接，请先启动本地处理服务，再在节点中重连。"],
]);

export function pluginGuide(id: string, source: string) {
    return /catstv/i.test(source) ? pluginGuides.get(id) ?? formatCatalogCopy(source) : source;
}
