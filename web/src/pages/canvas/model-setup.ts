import type { useAppProps } from "antd/es/app/context";
import { navigateToSettings } from "@/lib/settings-navigation";
import type { CanvasGenerationMode } from "@/types/canvas";

export const generationNames: Record<CanvasGenerationMode, string> = {
    text: "文本生成", image: "图片生成", video: "视频生成", audio: "音频生成或配音",
};

export function promptModelSetup(modal: useAppProps["modal"], operation: string) {
    modal.confirm({
        title: operation + "需要可用的模型",
        content: "这次没有提交任务。请在节点切换到已连接的模型，或前往设置启用对应渠道，检查服务地址和 API 密钥。使用本机工具时，请确认服务已启动或账号已连接。",
        okText: "去配置",
        cancelText: "留在画布",
        onOk: () => navigateToSettings({ section: "channels", continueCreation: true }),
    });
}
