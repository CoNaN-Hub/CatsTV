import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import { CanvasFreeformEmptyState } from "@/components/canvas/canvas-short-drama-entry";
import { CanvasCreateMenu, type CanvasCreateCommand } from "@/components/canvas/canvas-create-menu";
import { CanvasNodeContent } from "@/components/canvas/canvas-node-content";
import { canvasThemes } from "@/lib/canvas-theme";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";
import { resolveAddNodeMenuCommands, type AddNodeMenuContext } from "@/lib/canvas/tool-registry";
import { createRef } from "react";

const commands: CanvasCreateCommand[] = [
    { id: "script", label: "脚本", icon: null, section: "node", onClick: () => {} },
    { id: "image", label: "图片", icon: null, section: "node", onClick: () => {} },
    { id: "video", label: "视频", icon: null, section: "node", onClick: () => {} },
    { id: "audio", label: "音频", icon: null, section: "node", onClick: () => {} },
];

describe("CatsTV freeform canvas empty state", () => {
    test("exposes the double-click hint without obsolete quick starts", () => {
        const markup = renderToStaticMarkup(<CanvasFreeformEmptyState commands={commands} />);
        expect(markup).toContain("双击画布");
        expect(markup).toContain("自由生成节点");
        expect(markup).toContain("点击可显示/隐藏画布上的连线");
        expect(markup).toContain('aria-label="关闭连线提示"');
        for (const label of ["故事脚本生成", "角色三视图", "全能参考生视频", "音频生视频"]) expect(markup).not.toContain(label);
        expect(markup).toContain('aria-label="添加第一项"');
        // 空状态只是视觉引导，不能把中心空白区域标成 no-zoom，否则会吞掉
        // InfiniteCanvas 用来打开 LibTV 添加节点面板的双击事件。
        expect(markup).not.toContain("data-canvas-no-zoom");
    });

    test("does not reintroduce quick starts when an optional command is unavailable", () => {
        const markup = renderToStaticMarkup(<CanvasFreeformEmptyState commands={commands.filter((command) => command.id !== "audio")} />);
        expect(markup).not.toContain("故事脚本生成");
        expect(markup).not.toContain("音频生视频");
    });

    test("renders the minimal empty text node state", () => {
        const node: CanvasNodeData = { id: "text-1", type: CanvasNodeType.Text, title: "文本节点 1", position: { x: 0, y: 0 }, width: 350, height: 350, metadata: { content: "", status: "idle" } };
        const markup = renderToStaticMarkup(<CanvasNodeContent node={node} theme={canvasThemes.dark} isEditingContent={false} textareaRef={createRef<HTMLTextAreaElement>()} isBatchRoot={false} batchCount={0} batchExpanded={false} batchOpening={false} batchRecovering={false} onContentChange={() => {}} onStopEditing={() => {}} mentionReferences={[]} />);
        for (const label of ["自己编写内容", "文生视频", "图片反推提示词", "文字生音乐"]) expect(markup).not.toContain(label);
        for (const label of ["GVLM 3.1", "GVLM3.1", "6 积分", "6积分"]) expect(markup).not.toContain(label);
        expect(markup).toContain("canvas-node-empty-text-mark");
        expect(markup).toContain("canvas-node-text-footer");
        expect(markup).toContain("pointer-events-none");
        expect(markup).toContain("aria-hidden");
    });

    test("does not invent a model or price when empty text metadata names one", () => {
        const node: CanvasNodeData = { id: "text-2", type: CanvasNodeType.Text, title: "文本节点 2", position: { x: 0, y: 0 }, width: 350, height: 350, metadata: { content: "", status: "idle", model: "GVLM 3.1" } };
        const markup = renderToStaticMarkup(<CanvasNodeContent node={node} theme={canvasThemes.dark} isEditingContent={false} textareaRef={createRef<HTMLTextAreaElement>()} isBatchRoot={false} batchCount={0} batchExpanded={false} batchOpening={false} batchRecovering={false} onContentChange={() => {}} onStopEditing={() => {}} mentionReferences={[]} />);
        expect(markup).not.toContain("GVLM 3.1");
        expect(markup).not.toContain("6 积分");
    });

    test("right-click, double-click and the launcher offer the same creation choices including previs", () => {
        const noop = () => {};
        const actions = { onAdd: noop, onUndo: noop, onRedo: noop, onPaste: noop, canUndo: false, canRedo: false, canPaste: true };
        const labels = (menu: React.ReactElement) => [...renderToStaticMarkup(menu).matchAll(/<button[^>]* aria-label="([^"]+)"/g)].map(match => match[1]);
        const nodes = ["文本", "图片", "视频", "音频", "序列", "3D 导演台", "AI 白模预演"];
        expect(labels(<CanvasCreateMenu onChoose={noop} canvas={actions} />)).toEqual(["上传", "添加节点", "撤销", "重做", "粘贴"]);
        expect(labels(<CanvasCreateMenu onChoose={noop} />)).toEqual(nodes);
        expect(labels(<CanvasCreateMenu onChoose={noop} withUpload />)).toEqual([...nodes, "上传"]);
    });

    test("opens the existing director templates from the professional add-node menu", () => {
        let opened = false;
        const noop = () => {};
        const context: AddNodeMenuContext = {
            workspaceMode: "professional",
            isProjectLinked: false,
            handlers: {
                onAddText: noop, onAddImage: noop, onAddVideo: noop, onAddAudio: noop,
                onAddFolder: noop, onAddDrawing: noop, onAddWorkflow: noop, onAddExtensionNode: noop,
                onChooseStyle: noop, onOpenDirector: () => { opened = true; }, onUpload: noop, onOpenMyAssets: noop, onOpenProjectCharacters: noop,
            },
        };
        const director = resolveAddNodeMenuCommands(context).find((command) => command.id === "director");
        expect(director).toBeDefined();
        expect(director?.disabledReason).toBeUndefined();
        expect(director?.badge).toBeUndefined();
        director?.run(context);
        expect(opened).toBe(true);
        expect(resolveAddNodeMenuCommands({ ...context, workspaceMode: "simple" }).some((command) => command.id === "director")).toBe(false);
    });
});
