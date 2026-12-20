import { ToolHeader } from "../tool-header";
import type { ToolSource } from "../tools-ai-contract";
import { ArtworkLayersTool } from "./artwork-layers-tool";
import { CharacterLayersTool } from "./character-layers-tool";
import { PsdUnityTool } from "./psd-unity-tool";
import { PsdEditWorkshop } from "./psd-edit-workshop";
import { SketchUiTool } from "./sketch-ui-tool";
import "./atelier-native.css";

export type AtelierNativeToolId = "psd-ui" | "sketch-ui-psd" | "see-through" | "psd-workbench" | "layers";

export function AtelierNativeTool({ toolId, title, onBack, projectId, initialSource }: {
    toolId: AtelierNativeToolId;
    title: string;
    onBack: () => void;
    projectId?: string;
    initialSource?: ToolSource;
}) {
    return <div className="atelier-native">
        <ToolHeader title={title} onBack={onBack} canvasId={projectId} />
        {toolId === "layers" ? <ArtworkLayersTool projectId={projectId} initialSource={initialSource} /> :
            toolId === "psd-ui" ? <PsdUnityTool /> :
            toolId === "sketch-ui-psd" ? <SketchUiTool projectId={projectId} initialSource={initialSource} /> :
                toolId === "psd-workbench" ? <PsdEditWorkshop projectId={projectId} /> :
                <CharacterLayersTool projectId={projectId} initialSource={initialSource} />}
    </div>;
}
