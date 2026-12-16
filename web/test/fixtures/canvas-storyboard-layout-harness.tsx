import { useState } from "react";
import { createRoot } from "react-dom/client";
import { App, ConfigProvider } from "antd";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { CanvasNode } from "@/components/canvas/canvas-node";
import { CanvasScriptEditor, CanvasScriptNodeContent } from "../../src/components/canvas/canvas-script-node";
import { deriveStoryboardPipelineProgress } from "../../src/lib/canvas/canvas-storyboard-progress";
import { getAntThemeConfig } from "@/lib/app-theme";
import { createStoryboardRow } from "../../src/lib/canvas/canvas-project-domain";
import { CanvasNodeType, type CanvasNodeData } from "../../src/types/canvas";

const noop = () => {};
const client = new QueryClient();
function Harness() {
    const [updates, setUpdates] = useState(0);
    const [expanded, setExpanded] = useState(!location.search.includes("node"));
    const readOnly = location.search.includes("readonly");
    const scale = location.search.includes("zoom") ? 0.75 : 1;
    const story = { id: "story", title: "故事梗概", type: CanvasNodeType.Text, position: { x: 0, y: 0 }, width: 300, height: 220, metadata: { content: "夜雨里的一家咖啡馆。" } };
    const [node, setNode] = useState<CanvasNodeData>({
        id: "script", type: CanvasNodeType.Script, title: "分镜", position: { x: 0, y: 0 }, width: 920, height: 360,
        metadata: { storyboard: { referenceNodeIds: [], visibleColumns: ["shotNumber", "durationSeconds", "plotDescription", "dialogue", "imageGenerationPrompt", "videoMotionPrompt", "assets"], rows: Array.from({ length: location.search.includes("zoom") ? 12 : 2 }, (_, i) => i + 1).map((number) => createStoryboardRow(number, { durationSeconds: 5, plotDescription: "黄衣外卖员站在电梯前", imageGenerationPrompt: "楼层显示13", videoMotionPrompt: "缓慢抬头" })) } },
    });
    const rows = node.metadata!.storyboard!.rows;
    const save = (next: typeof rows) => {
        setUpdates(count => count + 1);
        setNode({ ...node, metadata: { ...node.metadata, storyboard: { ...node.metadata!.storyboard!, rows: next } } });
    };
    return <ConfigProvider theme={getAntThemeConfig(location.search.includes("dark"))}><App><QueryClientProvider client={client}>
        <output data-testid="updates">{updates}</output>
        {!expanded ? <div data-testid="sheet" style={{ position: "absolute", left: 80, top: 80, transformOrigin: "top left", transform: `scale(${scale})` }}>
            <CanvasNode data={node} scale={scale} readOnly={readOnly} isSelected isRelated={false} isFocusRelated={false} isConnectionTarget={false} showImageInfo={false}
                onMouseDown={noop} onHoverStart={noop} onHoverEnd={noop} onResize={noop} onContentChange={noop} onContextMenu={noop}
                onConnectStart={(_, id, direction, handleId) => { document.body.dataset.connection = [id, direction, handleId].join("/"); }}
                renderNodeContent={() => <CanvasScriptNodeContent node={node} nodes={[node, story]} readOnly={readOnly} pipeline={deriveStoryboardPipelineProgress(node, [node], [])}
                mentionReferences={location.search.includes("story") ? [{id:"ref", nodeId:story.id, kind:"text", label:"文本1", title:story.title, text:story.metadata.content, active:true}] : []} onOpen={() => setExpanded(true)} onCreateImageNodes={noop} onCreateVideoNodes={noop}
                onGenerateImages={noop} onGenerateVideos={noop} onVideoInputModeChange={noop} onMergeVideos={noop}
                onCreateActionBoards={noop} onRetryBatch={noop} onRetryBatchItem={noop} onStopBatch={noop} onAddRow={() => save([...rows, createStoryboardRow(rows.length + 1)])}
                onRemoveRow={noop} onUpdateRow={(id, patch) => save(rows.map(r => r.id === id ? { ...r, ...patch } : r))} onPromptChange={(composerContent) => setNode(current => ({ ...current, metadata: { ...current.metadata, composerContent } }))}
                onGenerateScript={noop} onModelChange={noop} onShotDurationChange={noop} onShotCountChange={noop} />} />
        </div> : <CanvasScriptEditor node={node} nodes={[node]} open readOnly={readOnly} onClose={() => setExpanded(false)}
            onUpdateRows={save}
            onVisibleColumnsChange={noop} onGenerateImages={noop} onGenerateVideos={noop} onVideoInputModeChange={noop} />}
    </QueryClientProvider></App></ConfigProvider>;
}
createRoot(document.getElementById("root")!).render(<Harness />);
