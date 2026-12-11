import { App } from "antd";
import { useLayoutEffect, useRef } from "react";
import { useNavigate } from "react-router";

import type { ToolSource } from "@/pages/tools/tools-ai-contract";
import { ownedResourceIdFromMediaRef, resourceFileUrl } from "@/services/api/resources";
import { resolveMediaUrl } from "@/services/file-storage";
import { resolveImageUrl } from "@/services/image-storage";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

function hasToolSource(node: CanvasNodeData | null): node is CanvasNodeData {
    return Boolean(node && (node.type === CanvasNodeType.Image || node.type === CanvasNodeType.Video || node.type === CanvasNodeType.Audio)
        && (node.metadata?.content?.trim() || node.metadata?.storageKey?.trim()));
}

function positiveMediaValue(value?: number) {
    return value !== undefined && Number.isFinite(value) && value > 0 ? value : undefined;
}

export async function resolveCanvasToolsInput(node: CanvasNodeData): Promise<ToolSource | null> {
    if (!hasToolSource(node)) return null;
    const metadata = node.metadata;
    const kind = node.type === CanvasNodeType.Video ? "video" : node.type === CanvasNodeType.Audio ? "audio" : "image";
    const content = metadata?.content?.trim() ?? "";
    const storageKey = metadata?.storageKey?.trim();
    const ownedId = ownedResourceIdFromMediaRef(storageKey, content);
    const resolveUrl = kind === "image" ? resolveImageUrl : resolveMediaUrl;
    const url = ownedId ? resourceFileUrl(ownedId) : await resolveUrl(storageKey, content);
    if (!url) return null;

    return {
        url,
        kind,
        name: node.title.trim() || { image: "图片", video: "视频", audio: "音频" }[kind],
        resourceId: ownedId || ownedResourceIdFromMediaRef(undefined, url) || undefined,
        ...(metadata?.mimeType ? { mimeType: metadata.mimeType } : {}),
        width: positiveMediaValue(metadata?.naturalWidth),
        height: positiveMediaValue(metadata?.naturalHeight),
        durationMs: kind === "image" ? undefined : positiveMediaValue(metadata?.durationMs),
    };
}

export function useCanvasToolsLaunch(originCanvasId: string, node: CanvasNodeData | null) {
    const navigate = useNavigate();
    const { message } = App.useApp();
    const pending = useRef<AbortController | null>(null);

    useLayoutEffect(() => () => {
        pending.current?.abort();
        pending.current = null;
    }, [originCanvasId, node?.id, node?.type, node?.metadata?.content, node?.metadata?.storageKey]);

    if (!originCanvasId || !hasToolSource(node)) return undefined;

    return async () => {
        if (pending.current) return;
        const request = new AbortController();
        pending.current = request;
        try {
            const source = await resolveCanvasToolsInput(node);
            if (request.signal.aborted) return;
            if (!source) throw new Error("素材地址为空");
            await navigate("/tools", { state: { source, originCanvasId, sourceNodeId: node.id } });
        } catch {
            if (!request.signal.aborted) message.error("无法打开选中的素材，请检查素材是否可用");
        } finally {
            if (pending.current === request) pending.current = null;
        }
    };
}
