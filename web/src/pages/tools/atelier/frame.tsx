import { useEffect, useRef, useState } from "react";
import { Button, Select } from "antd";
import { FolderOpen, Save, X } from "lucide-react";
import { useNavigate } from "react-router";

import { AppModal } from "@/components/ui/product/app-modal";
import { AssetLibraryPickerModal, ASSET_PICKER_MEDIA_KIND_LABELS } from "@/components/assets/asset-library-picker-modal";
import { ASSET_CATEGORY_LABELS } from "@/lib/asset-category";
import { creationCanvasHandoffPath } from "@/lib/canvas/canvas-asset-handoff";
import { useCanvasStore } from "@/stores/canvas/use-canvas-store";
import { useAssetStore, type Asset } from "@/stores/use-asset-store";
import { ownedResourceIdFromMediaRef } from "@/services/api/resources";
import { loadWorkspaceAssetLibraryPage } from "@/services/workspace-asset-read";

import { ToolLocalModelButton } from "../tool-local-model-button";
import { toolLocalModels, type ToolLocalModelStatus } from "../tool-local-models";
import type { ToolSource } from "../tools-ai-contract";
import { toolCanvasResultPath } from "../tools-delivery";
import type { AtelierTool, AtelierToolId } from "./catalog";
import { createAtelierResultSaver, getAtelierInputFile, readOutputFiles } from "./transfer";
import { AtelierToolTabs } from "./tool-tabs";

type RelayContext = { signal: AbortSignal; canvasId?: string; toolId: string };
export type ToolRelay = (action: string, payload: unknown, context: RelayContext) => Promise<unknown>;

const toolsWithLibraryPicker = new Set<AtelierToolId>([
    "gif-merge", "sprite-sheet-adjust", "tile-adjust", "image-matte", "video-frames", "map-stitch",
    "layer-composer", "image-process", "pixel-optimize", "asset-flow", "frame-tween",
]);

function availableAssets(assets: readonly Asset[] = useAssetStore.getState().assets) {
    return assets.flatMap((asset) => asset.kind === "image" || asset.kind === "video" || asset.kind === "audio"
        ? [{
            id: asset.id, name: asset.title, kind: asset.kind,
            thumbnail: asset.coverUrl.length <= 320_000 && /^data:image\/(png|jpe?g|webp|gif|avif);base64,/i.test(asset.coverUrl) ? asset.coverUrl : undefined,
        }] : []);
}

function toolAssetSource(asset: Asset | undefined): ToolSource | undefined {
    if (!asset || (asset.kind !== "image" && asset.kind !== "video" && asset.kind !== "audio")) return;
    const url = asset.kind === "image" ? asset.data.dataUrl : asset.data.url;
    return {
        kind: asset.kind, name: asset.title, url, storageKey: asset.data.storageKey, mimeType: asset.data.mimeType,
        resourceId: ownedResourceIdFromMediaRef(asset.data.storageKey, url) || undefined,
    };
}

export function atelierRuntimeUrl(value: string | undefined, pageOrigin: string): URL | undefined {
    if (!value) return;
    try {
        const url = new URL(value);
        const loopback = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
        if (url.origin === pageOrigin || url.username || url.password || !loopback || !["http:", "https:"].includes(url.protocol)) return;
        return url;
    } catch { return undefined; }
}

export function AtelierToolFrame({ tool, runtime, initialSource, originCanvasId, onBack, relay }: {
    tool: AtelierTool;
    runtime: URL;
    initialSource?: ToolSource;
    originCanvasId?: string;
    onBack: () => void;
    relay?: ToolRelay;
}) {
    const navigate = useNavigate();
    const projects = useCanvasStore((state) => state.projects);
    const [canvas, selectCanvas] = useState(originCanvasId ?? "");
    const [delivery, setDelivery] = useState<{ assetIds: string[] }>();
    const [state, setState] = useState<"loading" | "ready" | "error">("loading");
    const [picker, setPicker] = useState(false);
    const [sourceError, setSourceError] = useState("");
    const [saveStatus, setSaveStatus] = useState("");
    const [exportable, setExportable] = useState(false);
    const [savingResult, setSavingResult] = useState(false);
    const [refresh, setRefresh] = useState(0);
    const [modelStatus, setModelStatus] = useState<ToolLocalModelStatus>({});
    const [saver] = useState(createAtelierResultSaver);
    const toolId = `atelier:${tool.id}`;
    const localModels = toolLocalModels(toolId);
    const connection = useRef<{ close(): void; sendSource(source: ToolSource): Promise<void>; saveLatest(): void }>(undefined);
    useEffect(() => () => connection.current?.close(), []);

    const connect = async (frame: HTMLIFrameElement) => {
        connection.current?.close();
        setExportable(false);
        setSavingResult(false);
        setSaveStatus("");
        setModelStatus({});
        const { port1, port2 } = new MessageChannel();
        const controller = new AbortController();
        let connected = false;
        const timeout = window.setTimeout(() => { if (!connected) setState("error"); }, 25_000);
        connection.current = {
            close() { controller.abort(); port1.close(); window.clearTimeout(timeout); },
            saveLatest() { port1.postMessage({ type: "save-latest" }); },
            async sendSource(source) {
                const file = await getAtelierInputFile(source, controller.signal);
                controller.signal.throwIfAborted();
                port1.postMessage({ type: "source", file });
            },
        };

        const handle = async (action: string, payload: unknown) => {
            controller.signal.throwIfAborted();
            if (action === "assets") {
                const pages = await Promise.allSettled(tool.kinds.map((kind) => loadWorkspaceAssetLibraryPage({
                    page: 1, pageSize: 60, kind, signal: controller.signal,
                })));
                controller.signal.throwIfAborted();
                return pages.flatMap((page, index) => page.status === "fulfilled" ? availableAssets(page.value.assets) :
                    availableAssets().filter(({ kind }) => kind === tool.kinds[index]));
            }
            if (action === "asset") {
                const id = (payload as { id?: unknown } | null)?.id;
                const source = toolAssetSource(useAssetStore.getState().assets.find((entry) => entry.id === id));
                if (!source) throw new Error("找不到所选的 BeefTV 素材。");
                return getAtelierInputFile(source, controller.signal);
            }
            if (action === "save" || action === "send") {
                const assetIds = await saver(readOutputFiles(payload));
                controller.signal.throwIfAborted();
                if (action === "send") {
                    if (originCanvasId) navigate(toolCanvasResultPath(originCanvasId, assetIds));
                    else setDelivery({ assetIds });
                }
                return { assetIds };
            }
            if (relay) {
                return await relay(action, payload, { signal: controller.signal, canvasId: originCanvasId, toolId: tool.id });
            }
            throw new Error("这项操作未连接到 BeefTV。");
        };

        port1.onmessage = (event: MessageEvent<unknown>) => {
            if (controller.signal.aborted || !event.data || typeof event.data !== "object") return;
            const data = event.data as { type?: unknown; id?: unknown; action?: unknown; payload?: unknown; ok?: unknown; error?: unknown; available?: unknown };
            if (data.type === "ready") { connected = true; window.clearTimeout(timeout); setState("ready"); return; }
            if (data.type === "back") { onBack(); return; }
            if (data.type === "load-error") { setState("error"); return; }
            if (data.type === "source-unavailable") { setSourceError("请在当前工具内选择素材入口，再添加这份文件。"); return; }
            if (data.type === "exportable") { setExportable(data.available === true); return; }
            if (data.type === "local-model-status" && data.payload && typeof data.payload === "object") {
                const status = data.payload as Record<string, unknown>;
                setModelStatus(Object.fromEntries(localModels.flatMap(({ id }) => typeof status[id] === "boolean" ? [[id, status[id]]] : [])));
                return;
            }
            if (data.type === "save-result") {
                setSavingResult(false);
                setSaveStatus(data.ok === true ? "结果已保存到素材库。" : typeof data.error === "string" ? data.error : "素材保存失败。");
                return;
            }
            if (data.type !== "request" || typeof data.id !== "string" || typeof data.action !== "string") return;
            const { id } = data;
            void handle(data.action, data.payload).then(
                (value: unknown) => { if (!controller.signal.aborted) port1.postMessage({ type: "response", id, ok: true, value }); },
                (error: unknown) => { if (!controller.signal.aborted) port1.postMessage({ type: "response", id, ok: false, error: error instanceof Error ? error.message : "工具操作失败。" }); },
            );
        };

        const file = initialSource ? await getAtelierInputFile(initialSource, controller.signal).catch(() => {
            if (!controller.signal.aborted) setSourceError("无法读取画布素材原件，可以从素材库或本地重新选择。");
            return undefined;
        }) : undefined;
        if (!controller.signal.aborted) frame.contentWindow?.postMessage({
            type: "beeftv:atelier:connect", toolId: tool.id, initialSource: file, localModels: localModels.map(({ id }) => id),
        }, runtime.origin, [port2]);
    };

    const frameUrl = new URL(runtime);
    frameUrl.searchParams.set("tool", tool.id);
    return <div className="tools-atelier-workbench">
        <AtelierToolTabs title={tool.title} canvasId={originCanvasId} onClose={onBack} className="tools-atelier-bar">
            <ToolLocalModelButton toolId={toolId} status={modelStatus} />
            {tool.kinds.length ? <Button className="tools-atelier-library-button" type="text" icon={<FolderOpen size={15} />}
                title="打开完整素材库" aria-label="从素材库选取" disabled={state !== "ready"} onClick={() => { setSourceError(""); setPicker(true); }}>
                {toolsWithLibraryPicker.has(tool.id) ? null : "从素材库选取"}
            </Button> : null}
            {exportable ? <Button className="tools-atelier-save-button" type="text" icon={<Save size={15} />} loading={savingResult} onClick={() => {
                setSaveStatus("");
                setSavingResult(true);
                connection.current?.saveLatest();
            }}>保存到素材库</Button> : null}
        </AtelierToolTabs>
        {sourceError ? <p className="tools-atelier-status" role="alert">{sourceError}</p> : null}
        {saveStatus ? <p className="tools-atelier-status" role="status">{saveStatus}<Button type="text" onClick={() => setSaveStatus("")} aria-label="关闭保存提示"><X size={14} /></Button></p> : null}
        {state === "loading" ? <p className="tools-atelier-status" role="status">正在打开{tool.title}…</p> : null}
        {state === "error" ? <div className="tools-atelier-status" role="alert">工作台未能启动。<Button onClick={() => { setState("loading"); setRefresh((previous) => previous + 1); }}>重试</Button></div> : null}
        <iframe key={refresh} title={tool.title} src={frameUrl.href} className="tools-atelier-frame" referrerPolicy="origin"
            sandbox="allow-scripts allow-same-origin allow-downloads" onLoad={(event) => void connect(event.currentTarget)} />
        {picker ? <AssetLibraryPickerModal open remoteLibrary title="从素材库选取" multiple={false} mediaKinds={[...tool.kinds]}
            items={availableAssets().filter((asset) => (tool.kinds as readonly ToolSource["kind"][]).includes(asset.kind))
                .map(({ id, name, kind }) => ({ id, title: name, mediaKind: kind, kindLabel: ASSET_PICKER_MEDIA_KIND_LABELS[kind], category: "material", asset: useAssetStore.getState().assets.find((entry) => entry.id === id) }))}
            categoryLabels={ASSET_CATEGORY_LABELS} onClose={() => setPicker(false)} onConfirm={async (ids, items) => {
                const asset = items[0]?.asset ?? useAssetStore.getState().assets.find((entry) => entry.id === ids[0]);
                const source = toolAssetSource(asset);
                if (!source || !connection.current) throw new Error("当前工具无法读取所选素材。");
                await connection.current.sendSource(source);
                setPicker(false);
            }} /> : null}
        {delivery ? <AppModal title="发到画布" open onCancel={() => setDelivery(undefined)}
            okText={projects.length ? "发到画布" : "新建画布并发送"} okButtonProps={{ disabled: projects.length > 0 && !canvas }}
            onOk={() => {
                const path = canvas ? toolCanvasResultPath(canvas, delivery.assetIds) : creationCanvasHandoffPath(delivery.assetIds);
                if (path) navigate(path);
            }}>
            {projects.length ? <Select style={{ width: "100%" }} value={canvas || undefined} placeholder="选择画布" onChange={selectCanvas}
                options={projects.map((project) => ({ value: project.id, label: project.canvasTitle || project.title || "未命名画布" }))} />
                : <p>新建空白画布来接收这次结果。</p>}
        </AppModal> : null}
    </div>;
}
