import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { CanvasConfigComposer } from "@/components/canvas/canvas-config-composer";
import { ConnectedReferenceShelf } from "@/components/canvas/canvas-node-reference-shelf";
import { ReferenceSelection } from "@/components/canvas/canvas-prompt-optimizer-sections";
import { CanvasScriptNodeContent } from "@/components/canvas/canvas-script-node";
import { canvasThemes } from "@/lib/canvas-theme";
import { attachNodeToStoryboardRow, createStoryboardRow, getConnectionTargetAnchor } from "@/lib/canvas/canvas-project-domain";
import { storyboardClipboard } from "@/components/canvas/storyboard-sheet-cells";
import { storyboardRowReferenceNodeIds } from "@/lib/canvas/canvas-storyboard-materializer";
import { deriveStoryboardPipelineProgress } from "@/lib/canvas/canvas-storyboard-progress";
import { CanvasNodeType, type CanvasNodeData, type StoryboardColumn } from "@/types/canvas";
import { preferredShotContent, resolveStoryboardVisibleColumns } from "@/lib/canvas/canvas-storyboard-columns";

const noop = () => {};
test("a storyboard with image prompts shows its actual content in the canvas", () => {
    const node: CanvasNodeData = { id: "script", type: CanvasNodeType.Script, title: "分镜", width: 920, height: 360, position: { x: 0, y: 0 },
        metadata: { storyboard: { rows: [createStoryboardRow(1, { imageGenerationPrompt: "黄衣外卖员站在电梯前" })], referenceNodeIds: [], visibleColumns: [] } } };
    const html = renderToStaticMarkup(<QueryClientProvider client={new QueryClient()}><CanvasScriptNodeContent node={node} nodes={[node]} pipeline={deriveStoryboardPipelineProgress(node, [node], [])}
        mentionReferences={[]} onOpen={noop} onCreateImageNodes={noop} onCreateVideoNodes={noop}
        onGenerateImages={noop} onGenerateVideos={noop} onVideoInputModeChange={noop} onMergeVideos={noop}
        onCreateActionBoards={noop} onRetryBatch={noop} onRetryBatchItem={noop} onStopBatch={noop} onAddRow={noop}
        onRemoveRow={noop} onUpdateRow={noop} onPromptChange={noop} onGenerateScript={noop} onModelChange={noop}
        onShotDurationChange={noop} onShotCountChange={noop} /></QueryClientProvider>);
    expect(html).toContain("黄衣外卖员站在电梯前</textarea>");
    expect(html).toContain("图片提示词");
    expect(html).not.toContain("连接点");
    expect(html).not.toContain('placeholder="黄衣外卖员站在电梯前"');
});

test("default editor columns reveal written content but keep explicit user selections", () => {
    const rows = [createStoryboardRow(1, { imageGenerationPrompt: "首帧", plotDescription: "剧情" })];
    const defaults: StoryboardColumn[] = ["shotNumber", "durationSeconds", "videoMotionPrompt", "dialogue", "assets"];
    expect(resolveStoryboardVisibleColumns(defaults, rows)).toEqual(["shotNumber", "durationSeconds", "plotDescription", "dialogue", "assets", "imageGenerationPrompt"]);
    expect(resolveStoryboardVisibleColumns(defaults, rows, true)).toEqual(defaults);
    const custom: StoryboardColumn[] = ["shotNumber", "dialogue"];
    expect(resolveStoryboardVisibleColumns(custom, rows)).toEqual(custom);
    expect(preferredShotContent(rows[0]!)).toBe("plotDescription");
    expect(preferredShotContent(createStoryboardRow(1, { imageGenerationPrompt: "首帧" }))).toBe("imageGenerationPrompt");
    expect(preferredShotContent(createStoryboardRow(1, { videoMotionPrompt: "抬头", imageGenerationPrompt: "首帧" }))).toBe("videoMotionPrompt");
});

test("copying a storyboard preserves shot order, multiline text and asset titles as data", () => {
    const rows = [
        createStoryboardRow(1, { plotDescription: "柜台前 <A> & B", dialogue: "你好\n请坐", assetBindings: [{nodeId: "guest", role:"character", priority:100}] }),
        createStoryboardRow(2, { imageGenerationPrompt: "反打" }),
    ];
    const { text, html } = storyboardClipboard(rows, [{ id: "guest", title: "来客" } as CanvasNodeData]);
    expect(html).toContain("柜台前 &lt;A&gt; &amp; B");
    expect(html).toContain("你好<br>请坐");
    expect(html).toContain("<td>来客</td>");
    expect(text.split("\n")).toHaveLength(3);
    expect(text).toContain("反打");
    const selected = storyboardClipboard(rows.slice(1), [], ["shotNumber", "imageGenerationPrompt"]);
    expect(selected.text).toBe("序号\t图片提示词\n2\t反打");
});

test("旧版分镜表逐行端口、项目设定与普通连线均吸附到整表中心", () => {
    const rows = Array.from({length:9}, (_, i) => createStoryboardRow(i + 1));
    const node: CanvasNodeData = {id:"s", type: CanvasNodeType.Script, title:"分镜", position:{x:20,y:80}, width:920,height:360,
        metadata:{storyboardComposerHeight:180,storyboard:{rows,visibleColumns:[],referenceNodeIds:[]}}};
    for (const handleId of ["storyboard:context", "row:" + rows[2].id, "row:missing", undefined]) {
        expect(getConnectionTargetAnchor(node, { nodeId: "source", handleType: "source" }, handleId)).toEqual({ x: 20, y: 260 });
        expect(getConnectionTargetAnchor(node, { nodeId: "target", handleType: "target" }, handleId)).toEqual({ x: 940, y: 260 });
    }
});

test("整表输入对每镜生效，保留原有逐镜素材，手动输出不改写第一镜", () => {
    const rows = [createStoryboardRow(1), createStoryboardRow(2)];
    const board: CanvasNodeData = { id: "sheet", type: CanvasNodeType.Script, title: "分镜", position: { x: 0, y: 0 }, width: 920, height: 360,
        metadata: { storyboard: { rows, visibleColumns: [], referenceNodeIds: [] } } };
    const node = (id: string, type: CanvasNodeType): CanvasNodeData => ({ id, type, title: id, position: { x: 0, y: 0 }, width: 240, height: 180 });
    const nodes = [board, node("actor", CanvasNodeType.Image), node("story", CanvasNodeType.Text), node("movie", CanvasNodeType.Video)];
    const bound = attachNodeToStoryboardRow(nodes, { fromNodeId: "actor", toNodeId: board.id, toHandleId: "row:" + rows[1].id });
    const linked = attachNodeToStoryboardRow(bound, { fromNodeId: "story", toNodeId: board.id, toHandleId: "storyboard:context" });
    const sheet = linked[0].metadata!.storyboard!;
    expect(sheet.rows).toEqual(bound[0].metadata!.storyboard!.rows);
    expect(sheet.rows.map(row => storyboardRowReferenceNodeIds(linked[0], row, linked, [], false))).toEqual([["story"], ["story", "actor"]]);
    expect(attachNodeToStoryboardRow(linked, { fromNodeId: board.id, toNodeId: "movie" })).toBe(linked);
});

test("参考架缩略图不会把受保护的 /api/resources/:id/file 裸地址直接传给原生 img", () => {
    const protectedUrl = "http://127.0.0.1:61688/api/resources/protected-ref/file";
    const html = renderToStaticMarkup(
        <ConnectedReferenceShelf
            references={[{
                id: "ref-img",
                nodeId: "node-img",
                kind: "image",
                label: "图片1",
                title: "铜柄短刃",
                previewUrl: protectedUrl,
                storageKey: "resource:protected-ref",
                active: true,
            }]}
            theme={canvasThemes.light}
            onInsert={noop}
        />,
    );
    expect(html).not.toContain(protectedUrl);
    expect(html).toContain("铜柄短刃");

    const optimizerHtml = renderToStaticMarkup(
        <ReferenceSelection
            references={[{
                id: "ref-img",
                nodeId: "node-img",
                kind: "image",
                label: "图片1",
                title: "铜柄短刃",
                previewUrl: protectedUrl,
                storageKey: "resource:protected-ref",
                active: true,
            }]}
            selectedReferences={[]}
            onToggle={noop}
        />,
    );
    expect(optimizerHtml).not.toContain(protectedUrl);
    expect(optimizerHtml).toContain("铜柄短刃");

    const composerHtml = renderToStaticMarkup(
        <CanvasConfigComposer
            value="使用 @[node:node-img] 生成"
            inputs={[{
                nodeId: "node-img",
                type: "image",
                title: "铜柄短刃",
                image: {
                    id: "node-img",
                    name: "铜柄短刃",
                    type: "image/png",
                    dataUrl: protectedUrl,
                    storageKey: "resource:protected-ref",
                },
            }]}
            generationMode="video"
            onChange={noop}
            onMetadataChange={noop}
            onClose={noop}
        />,
    );
    expect(composerHtml).not.toContain(protectedUrl);
});
