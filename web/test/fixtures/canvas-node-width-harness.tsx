import React, { useLayoutEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { CanvasFrameNode } from "@/components/canvas/canvas-frame-node";
import { CanvasNode } from "@/components/canvas/canvas-node";
import { App } from "antd";
import { CanvasTextEditorModal } from "@/components/canvas/canvas-text-editor-modal";
import { fitCanvasTextNodes } from "@/lib/canvas/canvas-text-node-layout";
import { connectionHandleY } from "@/components/canvas/canvas-connections";
import { getCanvasStarterSize } from "@/constant/canvas";
import { createCanvasNode } from "@/lib/canvas/canvas-project-domain";
import { useCanvasNodeState } from "@/pages/canvas/use-canvas-document-state";
import { CanvasNodeType, type CanvasNodeData, type Position } from "@/types/canvas";

const noop = () => {};
const params = new URLSearchParams(location.search);
const type = params.get("type") === "video" ? CanvasNodeType.Video : CanvasNodeType.Image;
const picture = "data:image/svg+xml," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="400" height="200"><rect width="400" height="200" fill="orange"/></svg>');
const scale = 0.75;

function Harness() {
    const [node, setNode] = useState(() => {
        const fresh = createCanvasNode(type, { x: 580, y: 366 }, { size: "9:16" }, params.has("compact") ? getCanvasStarterSize(type) : undefined);
        return params.has("result") ? {
            ...fresh, title: "测试素材", width: 520, height: 380,
            metadata: {
                ...fresh.metadata,
                content: type === CanvasNodeType.Image ? picture : "/preview.mp4",
                ...(type === CanvasNodeType.Video ? { previewContent: picture } : {}),
                freeResize: true,
                naturalWidth: 400,
                naturalHeight: 200,
            },
        } : fresh;
    });
    const resize = (_: string, width: number, height: number, position?: Position) => {
        setNode(current => ({
            ...current, width, height, position: position ?? current.position,
            metadata: { ...current.metadata, manualSize: true },
        }));
    };
    return (
        <div className="dark" style={{ position: "absolute", top: 40, left: 35, transformOrigin: "top left", transform: `scale(${scale})` }}>
            <CanvasNode data={node} scale={scale} isSelected isRelated={false} isFocusRelated={false} isConnectionTarget={false} showImageInfo={false}
                onMouseDown={noop} onHoverStart={noop} onHoverEnd={noop} onConnectStart={noop} onResize={resize} onContextMenu={noop} />
        </div>
    );
}

const paragraph = { type: "paragraph", content: [{ type: "text", text: "一段需要在画布上直接读完的交付内容。".repeat(4) }] };

function TextLayoutHarness() {
    const { nodes, setNodes } = useCanvasNodeState();
    useLayoutEffect(() => {
        const frame: CanvasNodeData = { id: "frame", type: CanvasNodeType.Frame, title: "场景", position: { x: 55, y: 50 }, width: 850, height: 260 };
        const oldText: CanvasNodeData = {
            id: "long-text", type: CanvasNodeType.Text, title: "Agent 交付", position: { x: 85, y: 105 }, width: 340, height: 240, parentId: frame.id,
            metadata: { status: "idle", manualSize: true, content: "Agent 交付正文", richText: { type: "doc", content: [
                { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "制作方案" }] },
                { type: "bulletList", content: Array.from({ length: 5 }, () => ({ type: "listItem", content: [paragraph] })) },
            ] } },
        };
        const shortText = { ...createCanvasNode(CanvasNodeType.Text, { x: 640, y: 185 }), id: "short-text", parentId: frame.id };
        setNodes([frame, oldText, shortText]);
    }, [setNodes]);
    const [frame, longText, shortText] = nodes;
    const changeText = (content: string) => setNodes(current => current.map(node => node.id === "short-text" ? {
        ...node, metadata: { ...node.metadata, content },
    } : node));
    return <>
        <button onClick={() => changeText("手工输入内容\n".repeat(24))}>输入长文本</button>
        <button onClick={() => changeText("一行短文本")}>输入短文本</button>
        {frame && <div style={{ position: "absolute", top: 40, left: 35, transformOrigin: "top left", transform: `scale(${scale})` }}>
            <CanvasFrameNode data={frame} childNodes={[longText, shortText]} scale={scale} isSelected={false} isDropTarget={false}
                onMouseDown={noop} onResize={noop} onToggleCollapsed={noop} onFolderStyleChange={noop} onTitleChange={noop} onContextMenu={noop} />
            {[longText, shortText].map(node => <React.Fragment key={node.id}>
                <CanvasNode data={node} scale={scale} isSelected isRelated={false} isFocusRelated={false} isConnectionTarget={false} showImageInfo={false}
                    onMouseDown={noop} onHoverStart={noop} onHoverEnd={noop} onConnectStart={noop}
                    onResize={(id, width, height, position) => setNodes(current => current.map(item => item.id === id ? {
                        ...item, width, height, position: position ?? item.position, metadata: { ...item.metadata, manualSize: true },
                    } : item))}
                    onContentChange={noop} onContextMenu={noop} />
                <span data-test-anchor={node.id} style={{ position: "absolute", top: connectionHandleY(node), left: node.position.x + node.width }} />
            </React.Fragment>)}
        </div>}
    </>;
}

const sample = [
    "# 那班车",
    "傍晚的咖啡厅，两个人在末班车出发前做最后的道别。",
    "",
    "## 画面与声音",
    "| 段落 | 画面 | 声音 |",
    "| --- | --- | --- |",
    "| 开场 | 靠窗的两人相对而坐，桌上是两杯咖啡。 | 远处的车流 |",
    "| 停顿 | 苏遥抬头，**望向窗外**。 | 咖啡杯轻响 |",
    "",
    "## 拍摄提示",
    "- 保持两人视线方向一致。",
    "- 给最后的反应留出一秒。",
].join("\n");

function DocumentHarness() {
    const [open, setOpen] = useState(false);
    const [node, setNode] = useState(() => fitCanvasTextNodes([{
        id: "document", type: CanvasNodeType.Text, title: "咖啡厅 · 拍摄方案", position: { x: 70, y: 75 }, width: 600, height: 240,
        metadata: { content: params.get("content") || sample },
    }])[0]);
    return <App>
        <CanvasNode data={node} scale={1} isSelected isRelated={false} isFocusRelated={false} isConnectionTarget={false} showImageInfo={false}
            onMouseDown={noop} onHoverStart={noop} onHoverEnd={noop} onConnectStart={noop} onOpenTextEditor={() => setOpen(true)}
            onResize={noop} onContextMenu={noop} />
        {open && <CanvasTextEditorModal node={node} open onClose={() => setOpen(false)}
            onSave={(_, title, content, richText) => setNode(fitCanvasTextNodes([{ ...node, title, metadata: { content, richText } }])[0])} />}
    </App>;
}

if (params.has("dark")) document.documentElement.classList.add("dark");
createRoot(document.getElementById("root")!).render(params.get("type") === "document" ? <DocumentHarness />
    : params.get("type") === "text" ? <TextLayoutHarness /> : <Harness />);
