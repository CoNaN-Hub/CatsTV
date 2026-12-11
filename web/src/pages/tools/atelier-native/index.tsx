import { Button } from "antd";
import { ArrowLeft } from "lucide-react";
import { PageHeader } from "@/components/layout/workspace-page";
import type { ToolSource } from "../tools-ai-contract";
import { CharacterLayersTool } from "./character-layers-tool";
import { PsdUnityTool } from "./psd-unity-tool";
import { PsdEditWorkshop } from "./psd-edit-workshop";
import { SketchUiTool } from "./sketch-ui-tool";
import "./atelier-native.css";

export type AtelierNativeToolId = "psd-ui" | "sketch-ui-psd" | "see-through" | "psd-workbench";

const titles: Record<AtelierNativeToolId, string> = {
    "psd-ui": "PSD 转 Unity UI",
    "sketch-ui-psd": "UI 草图精绘",
    "see-through": "角色分层",
    "psd-workbench": "PSD 图层工坊",
};

const descriptions: Record<AtelierNativeToolId, string> = {
    "psd-ui": "检查画板、切图与组件层级",
    "sketch-ui-psd": "从策划草图到独立图层与审图",
    "see-through": "从角色图提取可编辑的透明部件",
    "psd-workbench": "预览并替换 PSD 中选定的图层",
};

export function AtelierNativeTool({ toolId, onBack, projectId, initialSource }: {
    toolId: AtelierNativeToolId;
    onBack?: () => void;
    projectId?: string;
    initialSource?: ToolSource;
}) {
    return <div className="atelier-native">
        <PageHeader title={titles[toolId]} description={descriptions[toolId]}
            leading={onBack && <Button aria-label="返回工具" icon={<ArrowLeft size={16} />} onClick={onBack} />} />
        {toolId === "psd-ui" ? <PsdUnityTool /> :
            toolId === "sketch-ui-psd" ? <SketchUiTool projectId={projectId} initialSource={initialSource} /> :
                toolId === "psd-workbench" ? <PsdEditWorkshop projectId={projectId} /> :
                <CharacterLayersTool projectId={projectId} initialSource={initialSource} />}
    </div>;
}
