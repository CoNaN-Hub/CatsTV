import { PRODUCT_NAME } from "@/lib/product-brand";
import {
    cancelAtelierGeneration,
    findAtelierGeneration,
    getAtelierGeneration,
    listAtelierModels,
    readAtelierGeneration,
    submitAtelierGeneration,
    type AtelierGenerationRequest,
} from "@/services/tool-generation/bridge";
import type { ToolRelay } from "./frame";

function generationMode(value: unknown) {
    if (value === "image" || value === "video" || value === "text") return value;
    throw new Error("工具选择的生成类型无效。");
}

export const relayAtelierTool: ToolRelay = async (action, payload, context) => {
    const input = (payload || {}) as Partial<AtelierGenerationRequest> & { taskId?: unknown };
    const options = { projectId: context.canvasId, toolId: context.toolId, signal: context.signal };
    if (action === "models") return listAtelierModels(generationMode(input.mode));
    if (action === "generate" || action === "generate-submit") {
        const mode = generationMode(input.mode);
        if (typeof input.prompt !== "string" || !input.prompt.trim()) throw new Error("请输入生成指令。");
        const task = await submitAtelierGeneration({ ...input, toolId: context.toolId, mode, prompt: input.prompt }, options);
        return action === "generate-submit" ? task : readAtelierGeneration(task.id, options);
    }
    if (action === "generate-find" && typeof input.clientOperationId === "string") {
        return findAtelierGeneration(context.toolId, input.clientOperationId, options);
    }
    const { taskId } = input;
    if (typeof taskId === "string" && taskId) {
        if (action === "generate-status") return getAtelierGeneration(taskId, options);
        if (action === "generate-result") return readAtelierGeneration(taskId, options);
        if (action === "generate-cancel") return cancelAtelierGeneration(taskId, options);
    }
    throw new Error(`这项操作未连接到 ${PRODUCT_NAME}。`);
};
