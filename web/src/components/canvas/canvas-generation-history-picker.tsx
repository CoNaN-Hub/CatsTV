import { useEffect, useMemo, useRef, useState } from "react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { App, Button, Spin } from "antd";
import { FileAudio, FileVideo, Image as ImageIcon } from "lucide-react";

import { CachedResourceImage } from "@/components/cached-resource-image";
import { useResourceVideoPlayback } from "@/hooks/use-resource-video-playback";
import { AppModal } from "@/components/ui/product/app-modal/app-modal";
import {
    awaitCanvasGenerationHistoryDetailIfValid,
    assertCanvasGenerationHistoryTaskForInsert,
    canvasGenerationHistorySelectStillValid,
    insertableCanvasGenerationHistoryTasks,
    generationHistoryVideoSource,
    localCreationHistoryDetail,
    localCreationHistoryTask,
    localCreationSourceNodes,
    type CanvasHistoryTask,
    type CanvasGenerationHistorySelectGate,
} from "@/lib/canvas/canvas-generation-history";
import { generationTaskMode } from "@/lib/canvas/canvas-generation-task-sync";
import { externalProviderLabel, localCreationModelLabel } from "@/lib/creation-channels";
import { isEmbeddedRuntime } from "@/lib/embedded-runtime";
import { listLocalCreationHistory } from "@/services/api/local-creation-history";
import { ownedResourceIdFromMediaRef, refreshResource, resourceIdFromStorageKey, resourceStorageKey } from "@/services/api/resources";
import { listGenerationTasks, queryGenerationTask, type GenerationTask } from "@/services/api/task-center";
import { useCanvasStore } from "@/stores/canvas/use-canvas-store";
import type { CanvasNodeData } from "@/types/canvas";
import "@/styles/assets-reference-baseline.css";

type CanvasGenerationHistoryPickerProps = {
    open: boolean;
    projectId: string;
    nodes?: CanvasNodeData[];
    onLocate?: (nodeId: string) => void;
    onClose: () => void;
    onSelect: (task: GenerationTask) => void;
};

export function CanvasGenerationHistoryPicker({ open, projectId, nodes, onLocate, onClose, onSelect }: CanvasGenerationHistoryPickerProps) {
    const { message } = App.useApp();
    const [selectingId, setSelectingId] = useState("");
    const selectionRequest = useRef<AbortController | null>(null);
    const selectionEpoch = useRef(0);
    const openRef = useRef(open);
    const projectIdRef = useRef(projectId);
    const mountedRef = useRef(true);
    const onSelectRef = useRef(onSelect);
    openRef.current = open;
    projectIdRef.current = projectId;
    onSelectRef.current = onSelect;
    useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
        };
    }, []);
    const cancelSelection = () => {
        selectionEpoch.current += 1;
        selectionRequest.current?.abort();
        selectionRequest.current = null;
    };
    useEffect(() => () => cancelSelection(), [open, projectId]);
    const query = useQuery({
        queryKey: ["canvas-generation-history", projectId],
        queryFn: ({ signal }) => listGenerationTasks(100, { projectId, activeOnly: false }, undefined, signal),
        enabled: open && Boolean(projectId.trim()),
        staleTime: 15_000,
        refetchInterval: open ? 5000 : false,
    });
    const revision = useCanvasStore(state => state.projects.find(item => item.id === projectId)?.revision);
    const local = useInfiniteQuery({
        queryKey: ["canvas-local-creation-history", projectId, revision],
        initialPageParam: 1,
        queryFn: ({ pageParam, signal }) => listLocalCreationHistory(projectId, pageParam, signal),
        getNextPageParam: (last, pages) => last.hasMore ? pages.length + 1 : undefined,
        enabled: open && Boolean(projectId.trim()) && !isEmbeddedRuntime(),
        retry: false,
    });
    const tasks = useMemo(
        () => insertableCanvasGenerationHistoryTasks([
            ...(query.data || []),
            ...(local.data?.pages.flatMap(page => page.items.map(item => localCreationHistoryTask(page.canvasId, item))) ?? []),
        ], { projectId }),
        [projectId, query.data, local.data],
    );
    useEffect(() => {
        setSelectingId("");
    }, [open, projectId]);
    const sourceNodes = useMemo(() => open && nodes && tasks.length ? localCreationSourceNodes(tasks, nodes) : null, [open, tasks, nodes]);
    const groups = useMemo(() => {
        const dates = new Map<string, CanvasHistoryTask[]>();
        for (const task of tasks) {
            const date = historyTaskDay(task);
            const items = dates.get(date) ?? [];
            items.push(task);
            dates.set(date, items);
        }
        return [...dates];
    }, [tasks]);

    const liveSelectGate = (): CanvasGenerationHistorySelectGate => ({
        open: openRef.current,
        projectId: projectIdRef.current,
        mounted: mountedRef.current,
        selectionEpoch: selectionEpoch.current,
    });

    const selectSummary = async (task: CanvasHistoryTask) => {
        if (selectionRequest.current || !task.id?.trim() || !projectId.trim()) return;
        const captured = liveSelectGate();
        if (!canvasGenerationHistorySelectStillValid(captured, captured)) return;
        const request = new AbortController();
        selectionRequest.current = request;
        setSelectingId(task.id);
        try {
            const resolved = await awaitCanvasGenerationHistoryDetailIfValid({
                detail: task.localCreation
                    ? refreshResource(task.localCreation.resourceId, { signal: request.signal }).then(media => localCreationHistoryDetail(task, media))
                    : queryGenerationTask(task.id, { signal: request.signal }),
                captured,
                live: liveSelectGate,
                expectedId: task.id,
            });
            if (!resolved) return;
            onSelectRef.current(resolved);
        } catch (error) {
            if (!canvasGenerationHistorySelectStillValid(captured, liveSelectGate())) return;
            message.error(error instanceof Error ? error.message : "生成结果无法插入画布");
        } finally {
            if (selectionRequest.current === request) { selectionRequest.current = null; setSelectingId(""); }
        }
    };

    return (
        <AppModal open={open} destroyOnHidden centered title="生成历史" footer={null} onCancel={() => { cancelSelection(); setSelectingId(""); onClose(); }} width={760}>
            <div className="mt-4 min-h-48 max-h-[min(560px,65vh)] overflow-y-auto pr-1" data-canvas-keyboard-scope data-canvas-no-zoom data-canvas-wheel-scroll>
                {query.isError || local.isError ? <div className="mb-2 text-sm text-[var(--user-ink-muted)]" role="alert">
                    {local.isError && !query.isError ? "本机生成历史暂时无法读取" : "生成历史暂时无法读取"}
                    <Button type="text" onClick={() => {
                        if (query.isError) void query.refetch();
                        if (local.isError) void local.refetch();
                    }}>重试</Button>
                </div> : null}
                {groups.map(([date, items]) => <section key={date} className="generation-history-group">
                    <h2>{date}</h2>
                    <div className="generation-history-grid" style={{ gridTemplateColumns: "repeat(auto-fill, 142px)", maxWidth: "100%" }}>
                        {items.map(task => {
                            const nodeId = sourceNodes?.get(task.id);
                            return <div key={`${projectId}:${task.id}`}>
                                <HistoryTaskCard task={task} active={open} selecting={selectingId === task.id} onSelect={() => void selectSummary(task)} />
                                {nodeId && onLocate && <Button type="text" size="small" block disabled={Boolean(selectingId)}
                                    onClick={() => { cancelSelection(); onClose(); onLocate(nodeId); }}>定位原节点</Button>}
                            </div>;
                        })}
                    </div>
                </section>)}
                {query.isLoading || local.isLoading ? <div className="grid min-h-24 place-items-center"><Spin /></div>
                    : !tasks.length && !query.isError && !local.isError ? <div className="grid min-h-24 place-items-center text-sm text-[var(--user-ink-muted)]">暂无生成结果</div> : null}
                {local.hasNextPage && <div className="generation-history-more">
                    <Button loading={local.isFetchingNextPage} onClick={() => void local.fetchNextPage()}>更多本机生成结果</Button>
                </div>}
            </div>
        </AppModal>
    );
}

export function HistoryTaskCard({ task, active, selecting, onSelect }: { task: CanvasHistoryTask; active: boolean; selecting: boolean; onSelect: () => void }) {
    const [hovered, setHovered] = useState(false);
    const [focused, setFocused] = useState(false);
    const mode = generationTaskMode(task);
    const source = task.localCreation;
    const provider = source && externalProviderLabel[source.provider];
    const model = source && (source.modelLabel || (task.model && localCreationModelLabel(task.model)));
    const label = [provider, model].filter(Boolean).join(" · ");
    const description = [label, task.prompt].filter(Boolean).join(" · ");
    const preview = generationHistoryPreviewImageSrc(task);
    const storageKey = generationHistoryPreviewStorageKey(task);
    const Icon = mode === "video" ? FileVideo : mode === "audio" ? FileAudio : ImageIcon;
    const iconFallback = <div className="grid size-full place-items-center text-foreground/45"><Icon className="size-7" /></div>;
    return (
        <article className="generation-history-card group cursor-pointer" title={description} aria-label={`添加${modeLabel(mode)}到画布：${description.slice(0, 100)}`} aria-busy={selecting} aria-disabled={selecting} role="button" tabIndex={0} onMouseEnter={() => setHovered(true)} onMouseLeave={() => setHovered(false)} onFocus={() => setFocused(true)} onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setFocused(false); }} onClick={() => { if (!selecting) onSelect(); }} onKeyDown={event => { if (event.target === event.currentTarget && (event.key === "Enter" || event.key === " ")) { event.preventDefault(); if (!selecting) onSelect(); } }}>
            <div className="generation-history-thumb">
                {mode === "video" && active && (hovered || focused) ? <HistoryMediaPreview key={task.id} task={task} /> : storageKey ? (
                    <CachedResourceImage storageKey={storageKey} alt="生成结果预览" loading="lazy" className="size-full object-cover" fallback={iconFallback} loadingFallback={iconFallback} />
                ) : preview ? (
                    <img src={preview} alt="生成结果预览" loading="lazy" className="size-full object-cover" />
                ) : iconFallback}
                <span className="absolute top-1.5 left-1.5 rounded-[var(--r-sm)] bg-[var(--user-surface)] px-1.5 text-xs leading-[18px] text-[var(--user-ink)]">{modeLabel(mode)}</span>
                {selecting ? <div className="absolute inset-0 grid place-items-center bg-black/30"><Spin size="small" /></div> : null}
            </div>
            {label && <div className="px-2 py-1 text-xs leading-[18px] text-[var(--user-ink-muted)]" title={label}>
                {provider && <div className="truncate">{provider}</div>}
                {model && <div className="truncate text-[var(--user-ink)]">{model}</div>}
            </div>}
        </article>
    );
}

function HistoryMediaPreview({ task }: { task: CanvasHistoryTask }) {
    const [media, setMedia] = useState<{ storageKey: string; url: string } | null>(null);
    const [error, setError] = useState(false);
    const [retry, setRetry] = useState(0);
    useEffect(() => {
        let cancelled = false;
        const controller = new AbortController();
        setMedia(null); setError(false);
        void (async () => {
            const source = task.localCreation ? task : await queryGenerationTask(task.id, { signal: controller.signal });
            const detail = assertCanvasGenerationHistoryTaskForInsert(source, { expectedId: task.id, projectId: task.projectId || "" });
            if (!cancelled) setMedia(generationHistoryVideoSource(detail));
        })().catch(() => { if (!cancelled) setError(true); });
        return () => { cancelled = true; controller.abort(); };
    }, [task.id, task.projectId, task.localCreation, retry]);
    const playback = useResourceVideoPlayback(media?.storageKey || "", media?.url || "", Boolean(media));
    if (error || playback.error) return <div className="flex size-full flex-col items-center justify-center gap-2 text-xs text-foreground/60" role="status">预览加载失败<Button size="small" type="text" onClick={event => { event.stopPropagation(); if (error) setRetry(value => value + 1); else playback.retry(); }}>重新加载</Button></div>;
    if (!playback.url) return <div className="grid size-full place-items-center"><Spin size="small" /></div>;
    return <video src={playback.url} aria-label="生成视频预览" muted playsInline autoPlay preload="metadata" className="size-full object-cover" onError={() => { if (!playback.requestCompatible()) playback.fail(); }} />;
}

function historyTaskDay(task: GenerationTask) {
    const date = new Date(task.completedAt || task.createdAt);
    return Number.isNaN(date.getTime()) ? "日期未知" : date.toLocaleDateString("sv-SE");
}

function modeLabel(mode: string) {
    return mode === "video" ? "视频" : mode === "audio" ? "音频" : "图片";
}

export function generationHistoryPreviewImageSrc(task: GenerationTask) {
    const mode = generationTaskMode(task);
    if (mode === "audio") return "";
    const inline = mode === "video"
        ? inlineImagePreviewSrc(task.previewPosterUrl || previewPosterFromResult(task))
        : inlineImagePreviewSrc(task.previewPosterUrl || task.previewUrl || previewFromResult(task));
    if (generationHistoryPreviewStorageKey(task) && !inline.startsWith("data:image/")) return "";
    return inline;
}

export function generationHistoryPreviewStorageKey(task: GenerationTask) {
    const mode = generationTaskMode(task);
    if (mode === "audio") return "";
    if (mode === "video") {
        const poster = task.previewPosterUrl || previewPosterFromResult(task);
        const resourceId = ownedResourceIdFromMediaRef(undefined, poster);
        return resourceId ? resourceStorageKey(resourceId) : "";
    }
    return imagePreviewStorageKey(task);
}

function inlineImagePreviewSrc(value: string) {
    if (!value || ownedResourceIdFromMediaRef(undefined, value)) return "";
    return isImagePreviewSrc(value) ? value : "";
}

function imagePreviewStorageKey(task: GenerationTask) {
    const output = task.outputs?.find((item) => item.mediaType === "image" && (item.outputIndex ?? 0) === 0 && item.resourceId?.trim());
    if (output?.resourceId) return resourceStorageKey(output.resourceId.trim());
    const preview = task.previewPosterUrl || task.previewUrl || previewFromResult(task);
    if (!task.resultJson) {
        const resourceId = ownedResourceIdFromMediaRef(undefined, preview);
        return resourceId ? resourceStorageKey(resourceId) : "";
    }
    try {
        const result = JSON.parse(task.resultJson) as { images?: Array<{ storageKey?: string; dataUrl?: string; url?: string }> };
        const image = result.images?.[0];
        const resourceId = resourceIdFromStorageKey(image?.storageKey) || ownedResourceIdFromMediaRef(image?.storageKey, image?.dataUrl || image?.url || preview);
        return resourceId ? resourceStorageKey(resourceId) : "";
    } catch {
        const resourceId = ownedResourceIdFromMediaRef(undefined, preview);
        return resourceId ? resourceStorageKey(resourceId) : "";
    }
}

function isImagePreviewSrc(value: string) {
    if (!value) return false;
    const lower = value.toLowerCase();
    if (lower.startsWith("data:image/")) return true;
    if (lower.startsWith("data:")) return false;
    if (/\.(mp3|wav|m4a|aac|ogg|flac|mp4|webm|mov|mkv)(?:\?|$)/i.test(lower)) return false;
    return true;
}

function previewPosterFromResult(task: GenerationTask) {
    if (!task.resultJson) return "";
    try {
        const result = JSON.parse(task.resultJson) as { video?: { previewUrl?: string; posterUrl?: string } };
        return result.video?.previewUrl || result.video?.posterUrl || "";
    } catch {
        return "";
    }
}

function previewFromResult(task: GenerationTask) {
    if (!task.resultJson) return "";
    try {
        const result = JSON.parse(task.resultJson) as { images?: Array<{ dataUrl?: string; url?: string }>; video?: { previewUrl?: string; dataUrl?: string; url?: string }; audio?: { dataUrl?: string; url?: string } };
        const mode = generationTaskMode(task);
        if (mode === "image") return result.images?.[0]?.dataUrl || result.images?.[0]?.url || "";
        if (mode === "video") return result.video?.previewUrl || "";
        return "";
    } catch {
        return "";
    }
}
