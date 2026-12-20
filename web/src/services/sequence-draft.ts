import { sequenceForPlayback } from "@/lib/canvas/canvas-sequence";
import { sanitizeDownloadFileName } from "@/lib/canvas/canvas-media-download";
import { type CanvasNodeData, CanvasNodeType } from "@/types/canvas";
import type { TimelineProject } from "@/types/timeline";
import { atelierEndpoint } from "./atelier-local";
import { isWailsNativeShell, saveOwnedOrBrowserBlob } from "./desktop-media-save";
import { getResource, resourceIdFromStorageKey } from "./api/resources";
import { getMediaBlob } from "./file-storage";
import { getImageBlob } from "./image-storage";

const extensions: Record<string, string> = {
    "image/webp": "webp",
    "image/png": "png",
    "image/jpeg": "jpg",
    "image/gif": "gif",
    "video/mp4": "mp4",
    "video/quicktime": "mov",
    "video/webm": "webm",
    "audio/mpeg": "mp3",
    "audio/mp3": "mp3",
    "audio/mp4": "m4a",
    "audio/x-m4a": "m4a",
    "audio/wav": "wav",
    "audio/x-wav": "wav",
    "audio/aac": "aac",
    "audio/flac": "flac",
    "audio/ogg": "ogg",
};

export function draftTracks(project: TimelineProject) {
    const { tracks, clips } = sequenceForPlayback(project);
    const ids: string[] = [];
    const lanes = tracks
        .filter((t) => t.visible !== false)
        .flatMap((t) => {
            const segments = clips
                .filter((c) => c.trackId === t.id)
                .map((c) => {
                    if (!ids.includes(c.nodeId)) ids.push(c.nodeId);
                    return { index: ids.indexOf(c.nodeId), start: c.startMs, length: c.durationMs, offset: c.sourceStartMs ?? 0, volume: c.volume ?? 1, ...(c.frame ? { frame: c.frame } : {}) };
                });
            return segments.length ? [{ audio: t.kind === "audio", muted: !!t.muted, clips: segments }] : [];
        });
    return { ids, lanes };
}

export async function exportJianyingDraft(title: string, project: TimelineProject, sources: CanvasNodeData[]) {
    const { ids, lanes } = draftTracks(project);
    if (!lanes.length) throw Error("请先显示要导出的轨道。");
    const native = isWailsNativeShell();
    const body = new FormData();
    const formats: string[] = [];
    const resources: string[] = [];
    for (const id of ids) {
        const source = sources.find((n) => n.id === id);
        const key = source?.metadata?.storageKey;
        if (!key) throw Error("请先将序列素材保存到本地素材库。");
        if (native) {
            const resource = resourceIdFromStorageKey(key);
            if (!resource) throw Error("请先将序列素材保存到本地素材库。");
            const format = extensions[source.metadata?.mimeType?.split(";")[0] ?? ""] ||
                extensions[(await getResource(resource)).mimeType.split(";")[0]];
            if (!format) throw Error("剪映草稿不支持该素材格式，请先转换格式。");
            resources.push(resource);
            formats.push(format);
            continue;
        }
        const blob = await (source.type === CanvasNodeType.Image ? getImageBlob(key) : getMediaBlob(key));
        if (!blob) throw Error("无法读取序列素材 " + source.title);
        formats.push(extensions[blob.type.split(";")[0]] || extensions[source.metadata?.mimeType || ""] || "");
        body.append("media", blob, "asset");
    }
    const { width = 1280, height = 720, fps = 30 } = project.output ?? {};
    const options = JSON.stringify({ width, height, fps, tracks: lanes, formats });
    const name = sanitizeDownloadFileName(title + "-剪映草稿.zip");
    if (native) {
        const save = window.go?.main?.DesktopApp?.SaveOwnedJianyingDraft;
        if (!save) throw Error("请更新本地客户端后再导出剪映草稿。");
        try {
            return await save(name, resources, options) ? "saved" : "cancelled";
        } catch (error) {
            if (typeof error === "string") throw Error(error);
            throw error;
        }
    }
    body.set("options", options);
    const res = await fetch(atelierEndpoint("jianying-draft"), { method: "POST", body, credentials: "omit", redirect: "error" });
    const mime = res.headers.get("content-type");
    if (!res.ok || mime !== "application/zip") throw Error(mime?.startsWith("text/plain") ? await res.text() : "本机剪映草稿工具未安装。");
    return saveOwnedOrBrowserBlob(name, await res.blob());
}
