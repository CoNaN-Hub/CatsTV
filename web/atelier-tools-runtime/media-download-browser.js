import { b7 as historyTime } from "./main-Br84OTV5.js";

async function mediaRequest(operation, payload) {
    const response = await fetch("/atelier-tools/local-media", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ operation, ...payload }),
    });
    if (!response.ok) throw new Error((await response.json()).error || "媒体下载操作失败。");
    return response;
}

export function mediaDownloadDesktop() { return true; }
export async function mediaDownloadHealth() { return (await mediaRequest("health", {})).json(); }
export async function mediaDownloadParse(raw, requestId) { return (await mediaRequest("parse", { raw, requestId })).json(); }
export async function mediaDownloadCancel(requestId) { await mediaRequest("cancel", { requestId }).catch(() => {}); }

export async function mediaDownloadCreate(raw, formatId, _cacheRoot, requestId) {
    const result = await mediaRequest("download", { raw, formatId, requestId });
    const media = await result.blob();
    const title = decodeURIComponent(result.headers.get("X-CatsTV-Title") || "媒体下载");
    const extension = result.headers.get("X-CatsTV-Extension") || "mp4";
    const name = title.replace(/[\\/:*?"<>|]/g, "_") + "." + extension;
    return { assetId: crypto.randomUUID(), title, extension, file: new File([media], name, { type: media.type }), mediaType: media.type.startsWith("audio/") ? "audio" : "video" };
}

export function buildMediaDownloadHistory(result, url, thumbnail = "") {
    return { id: result.assetId, type: result.mediaType, url, originalUrl: url, thumbnailUrl: thumbnail,
        videoPosterUrl: thumbnail, audioUrl: result.mediaType === "audio" ? url : undefined,
        file: result.file, prompt: result.title, modelName: "媒体下载", studioTool: "media-download", status: "completed", progress: 100,
        ...historyTime(Date.now()) };
}

export async function storeMediaDownload(result) { return buildMediaDownloadHistory(result, URL.createObjectURL(result.file)); }
export function formatDuration(seconds) {
    return seconds ? `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}` : "时长未提供";
}
export function formatSize(bytes) {
    return bytes ? bytes >= 1e6 ? `${(bytes / 1e6).toFixed(1)} MB` : `${Math.ceil(bytes / 1e3)} KB` : "";
}
