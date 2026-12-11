import { useQuery } from "@tanstack/react-query";
import { History, ImageOff, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { CachedResourceImage } from "@/components/cached-resource-image";
import { generationTaskMode } from "@/lib/canvas/canvas-generation-task-sync";
import { useUserStore } from "@/stores/use-user-store";
import { parseBackendGenerationResult } from "@/services/api/generation-task";
import { resourceStorageKey } from "@/services/api/resources";
import { listGenerationTasks, queryGenerationTask, type GenerationTask } from "@/services/api/task-center";
import { resolveImageUrl } from "@/services/image-storage";

export type DualInputKind = "white" | "black";
export type DualHistoryImage = { url: string; name: string };

export const dualInputLabels: Record<DualInputKind, string> = { white: "白底图", black: "黑底图" };
const inputKinds = ["white", "black"] as const;

export function DualBackgroundHistory({ slot, disabled, onSlot, onClose, onSelect }: {
    slot: DualInputKind;
    disabled: boolean;
    onSlot: (slot: DualInputKind) => void;
    onClose: () => void;
    onSelect: (slot: DualInputKind, image: DualHistoryImage) => void;
}) {
    const userId = useUserStore((state) => state.user?.id);
    const [keyword, setKeyword] = useState("");
    const [limit, setLimit] = useState(40);
    const [selecting, setSelecting] = useState("");
    const [error, setError] = useState("");
    const requestRef = useRef<AbortController | null>(null);
    const query = useQuery({
        queryKey: ["tools-dual-background-history", userId],
        queryFn: ({ signal }) => listGenerationTasks(100, undefined, undefined, signal),
        staleTime: 15_000,
    });
    const term = keyword.trim().toLocaleLowerCase();
    const items = (query.data || []).filter((task) => task.status === "succeeded" && generationTaskMode(task) === "image")
        .filter((task) => !term || `${task.prompt} ${task.model || ""}`.toLocaleLowerCase().includes(term));

    useEffect(() => () => requestRef.current?.abort(), []);

    async function choose(task: GenerationTask) {
        if (requestRef.current || disabled) return;
        const request = new AbortController();
        requestRef.current = request;
        setSelecting(task.id);
        setError("");
        try {
            const detail = await queryGenerationTask(task.id, { signal: request.signal });
            const image = parseBackendGenerationResult(detail).images?.[0];
            if (!image) throw new Error("这个任务没有可读取的结果图片。");
            const url = await resolveImageUrl(image.storageKey, image.dataUrl, { renderable: true });
            if (!url) throw new Error("无法读取历史图片。");
            if (!request.signal.aborted) onSelect(slot, { url, name: task.prompt || "未命名图片" });
        } catch (cause) {
            if (!request.signal.aborted) setError(cause instanceof Error ? cause.message : "无法读取历史图片。");
        } finally {
            if (requestRef.current === request) requestRef.current = null;
            if (!request.signal.aborted) setSelecting("");
        }
    }

    return <aside className="tools-dual-history" aria-label="选择历史图片">
        <div className="tools-dual-row">
            <strong>选择{dualInputLabels[slot]}</strong>
            <button className="tools-dual-icon" aria-label="关闭图片历史" type="button" onClick={onClose}><X size={17} /></button>
        </div>
        <div className="tools-dual-segment" role="group" aria-label="图片放入位置">
            {inputKinds.map((kind) => <button key={kind} type="button" aria-pressed={slot === kind}
                disabled={Boolean(selecting)} onClick={() => onSlot(kind)}>{dualInputLabels[kind]}</button>)}
        </div>
        <input className="tools-dual-search" type="search" value={keyword} aria-label="搜索图片历史" placeholder="搜索名称或提示词"
            onChange={(event) => { setKeyword(event.currentTarget.value); setLimit(40); }} />
        <div className="tools-dual-history-list">
            {items.slice(0, limit).map((task) => {
                const image = task.outputs?.find((output) => output.mediaType === "image" && output.resourceId);
                return <button key={task.id} className="tools-dual-history-item" type="button" title={task.prompt}
                    disabled={disabled || Boolean(selecting)} onClick={() => { void choose(task); }}>
                    <span className="tools-dual-history-thumb">
                        <CachedResourceImage src={task.previewUrl} storageKey={image?.resourceId ? resourceStorageKey(image.resourceId) : undefined}
                            previewSize={128} alt="" fallback={<ImageOff size={16} aria-hidden="true" />} />
                    </span>
                    <span>{selecting === task.id ? "正在读取图片…" : task.prompt || "未命名图片"}</span>
                </button>;
            })}
            {query.isPending ? <p role="status">正在读取图片历史…</p> : null}
            {query.isError ? <p role="alert">无法读取图片历史。 <button className="tools-dual-button" onClick={() => { void query.refetch(); }}>重试</button></p> : null}
            {!items.length && !query.isPending && !query.isError ? <p>暂无可选图片</p> : null}
            {error ? <p className="tools-error" role="alert">{error}</p> : null}
            {items.length > limit ? <button type="button" className="tools-dual-button" onClick={() => setLimit(limit + 40)}><History size={14} />显示更多</button> : null}
        </div>
    </aside>;
}
