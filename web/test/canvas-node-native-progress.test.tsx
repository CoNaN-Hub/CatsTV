import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { CanvasNode } from "@/components/canvas/canvas-node";
import { CanvasNodeActionContext } from "@/components/canvas/canvas-node-action-context";
import { resetInterruptedGeneration } from "@/lib/canvas/canvas-project-generation-recovery";
import { fitCanvasStarterNodes, fitImageNodeToDecodedSize } from "@/lib/canvas/canvas-node-size";
import { CanvasNodeType, type CanvasNativeCreationRun, type CanvasNodeMetadata } from "@/types/canvas";

function card(metadata: CanvasNodeMetadata, type: CanvasNodeType = CanvasNodeType.Image) {
    const noop = () => {};
    return renderToStaticMarkup(<CanvasNodeActionContext.Provider value={{ askAboutNode: noop, editGenerationInput: noop, canEditGenerationInput: () => true }}>
        <CanvasNode data={{ id: "sample", title: "Sample", type, position: { x: 0, y: 0 }, width: 360, height: 200, metadata }}
            scale={1} isSelected={false} isRelated={false} isFocusRelated={false} isConnectionTarget={false} showImageInfo={false}
            onMouseDown={noop} onOpenNodeStarter={noop} onHoverStart={noop} onHoverEnd={noop} onConnectStart={noop}
            onResize={noop} onTitleChange={noop} onContentChange={noop} onContextMenu={noop} onCancelTask={noop} />
    </CanvasNodeActionContext.Provider>);
}

const run: CanvasNativeCreationRun = {
    id: "native-job", provider: "lovart", kind: "image", state: "running", sourceMedia: "sample",
    model: "youchuan/midjourney", startedAt: Date.now() - 65_000,
};

test("收起编辑框后，各类本地任务取代空卡，显示本轮渠道和计时，不沿用旧任务的进度与操作", () => {
    expect(card({})).toContain("交给 Agent");
    for (const [type, provider] of [[CanvasNodeType.Image, "lovart"], [CanvasNodeType.Video, "dreamina"],
        [CanvasNodeType.Audio, "google-flow"], [CanvasNodeType.Text, "codex"]] as const) {
        const markup = card({ nativeCreation: { ...run, kind: type, provider }, taskId: "old", taskStatus: "failed", taskProgress: 87 }, type);
        expect(markup).not.toContain("交给 Agent");
        expect(markup).toContain(`data-generation-scene="${type}"`);
        expect(markup).toContain("已用 1分");
        expect(markup).not.toContain("87%");
        expect(markup).not.toContain("取消生成任务");
        if (provider === "lovart") {
            expect(markup).toContain("Lovart");
            expect(markup).toContain(run.model!);
        }
    }
});

test("提交到回填只使用本轮的画幅和模型，取回间隔保留动效、状态与累计时间", () => {
    for (const [provider, kind] of [["pippit", CanvasNodeType.Image], ["lovart", CanvasNodeType.Image], ["dreamina", CanvasNodeType.Video],
        ["libtv", CanvasNodeType.Video], ["google-flow", CanvasNodeType.Audio], ["gemini-web", CanvasNodeType.Image],
        ["codex", CanvasNodeType.Text], ["antigravity", CanvasNodeType.Text]] as const) {
        const visual = kind === "image" || kind === "video";
        for (const state of ["submitting", "running", "pending"] as const) {
            const markup = card({ size: "1:1", taskProgress: 95, nativeCreation: { ...run, provider, kind, state,
                model: "本轮模型", ...(visual ? { ratio: "16:9", resolution: "1K" } : {}) } }, kind);
            expect(markup).toContain(state === "submitting" ? "正在提交" : "生成中");
            expect(markup).toContain(`data-generation-scene="${kind}"`);
            expect(markup).toContain("本轮模型");
            if (visual) expect(markup).toContain("16:9 · 1K");
            expect(markup).toContain("已用 1分");
            expect(markup).not.toContain("1:1");
            expect(markup).not.toContain("95%");
        }
    }
});

test("本机等待确认、失败和未回填各有反馈，停止时不再播放生成动效", () => {
    for (const [state, label] of [["awaiting_confirmation", "等待确认费用"], ["failed", "生成失败"], ["interrupted", "结果未回填"]] as const) {
        const markup = card({ nativeCreation: { ...run, state } });
        expect(markup).toContain(label);
        expect(markup).not.toContain("data-canvas-node-starter");
        expect(markup).not.toContain("data-generation-scene");
        expect(markup).not.toContain("animate-spin");
        expect(markup).not.toContain("已用");
    }
    const detail = "读取进度超时，将自动查询原任务。";
    const uncertain = card({ nativeCreation: { ...run, needsConfirmation: true, detail } });
    expect(uncertain).toContain("状态待确认");
    expect(uncertain).toContain(detail);
    expect(uncertain).not.toContain("等待确认费用");
    expect(uncertain).not.toContain("data-generation-scene");
});

test("重新打开本机任务时，空图片及视频节点按本轮尺寸居中占位，解码同画幅的结果时不再跳动", () => {
    for (const [kind, settings, width, height] of [
        [CanvasNodeType.Image, { ratio: "16:9" }, 1280, 720],
        [CanvasNodeType.Image, { modelParams: { size: "2560*1440" } }, 2560, 1440],
        [CanvasNodeType.Video, { ratio: "9:16" }, 1080, 1920],
        [CanvasNodeType.Image, { request: { prompt: "风景", ratio: "3:4" } }, 768, 1024],
    ] as const) {
        const node = { id: "sample", title: "Sample", type: kind, position: { x: 12, y: 40 }, width: 270, height: 270,
            metadata: { size: "1:1", nativeCreation: { ...run, kind, ...settings, state: "pending" as const } } };
        const [active] = resetInterruptedGeneration(fitCanvasStarterNodes([node]));
        expect(active.width / active.height).toBeCloseTo(width / height);
        expect(active.position.x + active.width / 2).toBeCloseTo(147);
        expect(active.position.y + active.height / 2).toBeCloseTo(175);
        expect(active.metadata?.naturalWidth).toBeUndefined();
        expect(fitCanvasStarterNodes([active])[0]).toBe(active);
        const ready = { ...active, metadata: { ...active.metadata, content: "result", status: "success" as const,
            nativeCreation: { ...node.metadata.nativeCreation, state: "completed" as const } } };
        const decoded = fitImageNodeToDecodedSize(ready, width, height);
        expect(decoded).toMatchObject({ width: active.width, height: active.height, position: active.position });
    }
});

test("本机任务不调整旧图、自定义尺寸、工作流和没有指定比例的节点", () => {
    for (const extra of [{ manualSize: true }, { freeResize: true }, { locked: true }, { storageKey: "resource:old" },
        { workflowSlot: { instanceId: "workflow", nodeId: "n", role: "generation" as const, mediaType: "image" as const } },
        { isBatchRoot: true }, { batchRootId: "group" }, { content: "previous.png" }, { previewContent: "preview" },
        { nativeCreation: { ...run, ratio: "auto" } }]) {
        const node = { id: "sample", title: "Sample", type: CanvasNodeType.Image, position: { x: 10, y: 20 }, width: 270, height: 270,
            metadata: { nativeCreation: { ...run, ratio: "16:9" }, ...extra } };
        expect(resetInterruptedGeneration([node])[0]).toBe(node);
    }
});

test("重新生成保留原内容，完成后撤下渠道提示", () => {
    const original = { status: "success" as const, content: "上次写出的正文" };
    const textRun = { ...run, provider: "codex" as const, kind: "text" as const };
    for (const state of ["running", "pending", "failed", "completed"] as const) {
        const markup = card({ ...original, nativeCreation: { ...textRun, state } }, CanvasNodeType.Text);
        expect(markup).toContain(original.content);
        expect(markup.includes("data-canvas-generation-progress")).toBe(state !== "completed");
        if (state === "pending") expect(markup).toContain(textRun.model!);
    }
});

test("有排队或执行回执的 Agent 节点即使还标为空闲，也显示任务状态，取消后恢复", () => {
    const task = { status: "idle" as const, taskId: "agent-task" };
    expect(card({ ...task, taskStatus: "queued" })).toContain("排队中");
    expect(card({ ...task, taskStatus: "running" })).toContain('data-generation-scene="image"');
    expect(card({ ...task, taskStatus: "cancelled" })).toContain("交给 Agent");
});

test("已接单的任务在等待和查询之间显示相同的模型名与真实阶段", () => {
    for (const state of ["running", "pending"] as const) {
        const markup = card({ nativeCreation: { ...run, state, provider: "pippit", kind: "video", canRetrieve: true,
            model: "internal-video-key", modelLabel: "视频模型 2.5 Flash" } }, CanvasNodeType.Video);
        expect(markup).toContain("视频模型 2.5 Flash");
        expect(markup).not.toContain("internal-video-key");
        expect(markup).toContain("等待渠道结果");
    }
});
