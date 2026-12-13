import { useEffect, useRef, useState } from "react";

import type { InsertAssetPayload } from "@/lib/canvas/asset-insert-payload";
import { isLocalMediaCLI } from "@/lib/creation-channels";
import { scopedLocalStorage } from "@/lib/user-scope";
import { getLocalCreation, retrieveLocalCreation, type LocalCreationProvider } from "@/services/api/local-creation";
import { ApiError } from "@/services/api/request";
import { getResource, resourceFileUrl, resourceStorageKey } from "@/services/api/resources";
import { uploadMediaFile } from "@/services/file-storage";
import { uploadImage } from "@/services/image-storage";
import type { CanvasCreationSettings, CanvasNodeData } from "@/types/canvas";
import { useCanvasOwnerLifetime } from "./canvas-owner-epoch";
import type { ExternalCreationProvider } from "./canvas-external-creation";
import type { CanvasWebProvider } from "./canvas-web-provider-handoff";

const names: Record<ExternalCreationProvider, string> = {
    antigravity: "Antigravity",
    codex: "Codex", dreamina: "即梦 CLI", lovart: "Lovart", libtv: "LibTV", "gemini-web": "Gemini", "google-flow": "Flow",
};

function pendingBrowserJobs(key: string): string[] {
    try { return (JSON.parse(scopedLocalStorage.getItem(key) || "[]") as unknown[]).filter((id): id is string => typeof id === "string"); }
    catch { return []; }
}

export function useCanvasExternalCreation({
    canvasId, readOnly, nodesRef, insert,
}: {
    canvasId: string;
    readOnly: boolean;
    nodesRef: { current: CanvasNodeData[] };
    insert: (assets: InsertAssetPayload[]) => Promise<CanvasNodeData[]>;
}) {
    const { lifetime } = useCanvasOwnerLifetime(canvasId);
    const current = useRef({ canvasId, readOnly });
    current.current = { canvasId, readOnly };
    const successfulFiles = useRef(new WeakSet<File>());
    const [browserRevision, wakeBrowserDelivery] = useState(0);
    const browserKey = `browser-creation-delivery:${canvasId}`;
    const delivering = useRef(new Set<string>());

    const importBatch = async (prepare: () => Promise<InsertAssetPayload[]>) => {
        const owner = lifetime.capture(canvasId);
        const check = () => {
            if (current.current.readOnly || !lifetime.matches(owner, current.current.canvasId)) {
                throw new Error("原画布已切换，返回后再导入结果。");
            }
        };
        check();
        const payloads = await prepare();
        check();
        const unique = payloads.filter(payload => !payload.externalCreation?.runId ||
            !nodesRef.current.some(node => node.metadata?.externalCreation?.runId === payload.externalCreation?.runId &&
                node.metadata?.externalCreation?.provider === payload.externalCreation?.provider));
        if (unique.length) {
            const result = await insert(unique);
            if (!result.length) throw new Error("素材尚未添加到当前画布，请重试。");
        }
    };

    const onImportText = (text: string, provider: ExternalCreationProvider, runId?: string, generationPrompt?: string, settings?: CanvasCreationSettings) =>
        importBatch(async () => [{
            kind: "text", content: text, title: `${names[provider]} · 文字结果`, externalCreation: { provider, runId, settings }, generationPrompt,
        }]);

    const onImportResult = (id: string, provider: LocalCreationProvider, runId: string, generationPrompt?: string, settings?: CanvasCreationSettings, angleIds?: string[]) =>
        importBatch(async () => {
            const media = await getResource(id);
            const storageKey = resourceStorageKey(media.id);
            const url = resourceFileUrl(media.id);
            const title = `${names[provider]} · ${media.kind === "audio" ? "音频" : media.kind === "video" ? "视频" : "图片"}`;
            const details = {
                storageKey, width: media.width || undefined, height: media.height || undefined, bytes: media.size,
                mimeType: media.mimeType, title, externalCreation: { provider, runId, settings }, generationPrompt,
            };
            if (media.kind === "image") return [{ ...details, kind: "image", dataUrl: url, angleIds }];
            if (media.kind === "video") return [{ ...details, kind: "video", url, durationMs: media.durationMs }];
            if (media.kind === "audio") return [{ ...details, kind: "audio", url, durationMs: media.durationMs }];
            throw new Error("渠道返回的素材类型不受支持。");
        });

    const onImportFiles = async (files: File[], provider: CanvasWebProvider) => {
        for (const file of files) {
            if (successfulFiles.current.has(file)) continue;
            await importBatch(async () => {
                const provenance = { title: `${names[provider]} · ${file.name}`, externalCreation: { provider } };
                if (file.type.startsWith("image/") || /\.(png|jpe?g|webp|gif|avif)$/i.test(file.name)) {
                    const image = await uploadImage(file);
                    return [{ ...provenance, ...image, kind: "image", url: undefined, dataUrl: image.url }];
                }
                if (file.type.startsWith("video/") || /\.(mp4|mov|webm)$/i.test(file.name)) {
                    const video = await uploadMediaFile(file, "video");
                    return [{ ...provenance, ...video, kind: "video" }];
                }
                if (file.type.startsWith("audio/") || /\.(mp3|m4a|wav|ogg)$/i.test(file.name)) {
                    const audio = await uploadMediaFile(file, "audio");
                    return [{ ...provenance, ...audio, kind: "audio" }];
                }
                throw new Error(`无法导入 ${file.name}，请选择支持的媒体文件。`);
            });
            successfulFiles.current.add(file);
        }
    };

    const resultImporters = useRef({ text: onImportText, media: onImportResult });
    resultImporters.current = { text: onImportText, media: onImportResult };
    const onAutoDeliverJob = (jobId: string) => {
        const previous = pendingBrowserJobs(browserKey);
        if (!previous.includes(jobId)) scopedLocalStorage.setItem(browserKey, JSON.stringify([...previous, jobId]));
        wakeBrowserDelivery(revision => revision + 1);
    };
    useEffect(() => {
        if (!canvasId || readOnly) return;
        const controller = new AbortController();
        let timer: number | undefined;
        const forget = (id: string) => scopedLocalStorage.setItem(browserKey, JSON.stringify(pendingBrowserJobs(browserKey).filter(item => item !== id)));
        const sync = async () => {
            for (const id of pendingBrowserJobs(browserKey)) {
                if (controller.signal.aborted) return;
                if (delivering.current.has(id)) continue;
                delivering.current.add(id);
                try {
                    let job = await getLocalCreation(canvasId, id, controller.signal);
                    if (controller.signal.aborted) return;
                    const cli = isLocalMediaCLI(job.provider);
                    if (job.provider !== "google-flow" && job.provider !== "gemini-web" && !cli) { forget(id); continue; }
                    if (cli && job.state === "pending" && job.providerJobId) job = await retrieveLocalCreation(canvasId, id);
                    if (controller.signal.aborted) return;
                    if (job.state === "awaiting_confirmation" || job.state === "failed" || job.state === "interrupted") { forget(id); continue; }
                    if (job.state !== "completed") continue;
                    if (job.resourceId) await resultImporters.current.media(job.resourceId, job.provider, id, job.prompt, job.settings, job.angleIds);
                    else if (job.text) await resultImporters.current.text(job.text, job.provider, id, job.prompt, job.settings);
                    if (!controller.signal.aborted) forget(id);
                } catch (error) {
                    if (!controller.signal.aborted && error instanceof ApiError && error.status === 404) forget(id);
                } finally { delivering.current.delete(id); }
            }
            if (!controller.signal.aborted && pendingBrowserJobs(browserKey).length) timer = window.setTimeout(() => void sync(), 4000);
        };
        void sync();
        return () => { controller.abort(); window.clearTimeout(timer); };
    }, [browserKey, browserRevision, canvasId, readOnly]);

    const isDelivered = (id: string) => nodesRef.current.some(node => node.metadata?.externalCreation?.runId === id);
    return { onImportFiles, onImportText, onImportResult, onAutoDeliverJob, isDelivered };
}
