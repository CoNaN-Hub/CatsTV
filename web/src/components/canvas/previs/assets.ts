import { createClientId } from "@/lib/client-id";
import { getActiveUserScope } from "@/lib/user-scope";
import { resourceStorageKey, uploadResourceFile } from "@/services/api/resources";
import { getMediaBlob } from "@/services/file-storage";
import { uploadImage } from "@/services/image-storage";
import { saveLocalMedia } from "@/services/local-media-repository";
import { imageInfo, usePrevisIndexedDB } from "./assets-storage";

// Keep the editor and its Three.js dependencies in the studio frame. The host
// only needs the fields that describe the GLB and its embedded textures.
export type PrevisSceneAsset = {
    id: string;
    name: string;
    category: "全部" | "自然" | "道具" | "建筑" | "基础" | "本地" | "生成";
    kind: "primitive" | "model";
    path?: string;
    url?: string;
    bytes?: number;
    sha256?: string;
    kiln?: { glbSha256: string };
};

export interface PrevisAssetBridge {
    nativeLoadModel(asset: PrevisSceneAsset): Promise<ArrayBuffer>;
    validateModel(bytes: ArrayBuffer): void;
    downloadAsset(asset: PrevisSceneAsset, signal?: AbortSignal): Promise<ArrayBuffer>;
}

const modelLimit = 50 * 1024 * 1024;
const modelPrefix = "assets/catstv/";

function modelStorageKey(path?: string) {
    if (!path?.startsWith(modelPrefix)) return;
    const match = /^assets\/catstv\/(resource|local|file)\/([a-zA-Z0-9_-]+)\.glb$/.exec(path);
    if (!match) throw new Error("白模工程中的模型路径无效");
    if (match[1] === "resource") return resourceStorageKey(match[2]);
    return `${match[1] === "file" ? "file" : "model"}:${getActiveUserScope()}:${match[2]}`;
}

// The editor enforces a strict assets/*.glb path contract. Keep storage keys
// alongside each saved revision for the host's normal media reference scan.
export function getPrevisModelLinks(scene: unknown) {
    const keys = new Map<string, string>();
    const objects = (scene as { objects?: { asset?: PrevisSceneAsset }[] } | null)?.objects;
    for (const object of objects || []) {
        const key = modelStorageKey(object.asset?.path);
        if (key) keys.set(key, object.asset!.path!);
    }
    return Array.from(keys, ([storageKey, path]) => ({ storageKey, path }));
}

// Archive restore assigns fresh resource or local file IDs. The compressed
// editor document is immutable, so update only its newly decoded copy.
export function relinkPrevisModels(scene: unknown, links: { path?: string; storageKey?: string }[] = []) {
    const paths = new Map<string, string>();
    for (const { path, storageKey } of links) {
        if (!path?.startsWith(modelPrefix) || !storageKey || modelStorageKey(path) === storageKey) continue;
        const type = storageKey.startsWith("resource:") ? "resource" : storageKey.startsWith("file:") ? "file" : "local";
        const destination = `${modelPrefix}${type}/${storageKey.slice(storageKey.lastIndexOf(":") + 1)}.glb`;
        if (modelStorageKey(destination) !== storageKey) throw new Error("白模工程中的模型资源不属于当前工作区");
        paths.set(path, destination);
    }
    const objects = (scene as { objects?: { asset?: PrevisSceneAsset }[] } | null)?.objects;
    for (const { asset } of objects || []) {
        if (asset?.path) asset.path = paths.get(asset.path) ?? asset.path;
    }
}

async function verifyModel(studio: PrevisAssetBridge, asset: PrevisSceneAsset, bytes: ArrayBuffer) {
    if (!bytes.byteLength || bytes.byteLength > modelLimit) throw new Error("请选择不超过 50 MB 的自包含 GLB 模型");
    studio.validateModel(bytes);
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    const hash = Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
    if ((asset.bytes !== undefined && asset.bytes !== bytes.byteLength) ||
        (asset.sha256 && asset.sha256 !== hash) || (asset.kiln && asset.kiln.glbSha256 !== hash)) {
        throw new Error(`「${asset.name}」模型与工程记录不一致`);
    }
    return hash;
}

export function createPrevisAssets(studio: PrevisAssetBridge) {
    async function store(asset: PrevisSceneAsset, bytes: ArrayBuffer, signal: AbortSignal) {
        signal.throwIfAborted();
        const sha256 = await verifyModel(studio, asset, bytes);
        signal.throwIfAborted();
        const blob = new Blob([bytes], { type: "model/gltf-binary" });
        let path: string;
        if (await usePrevisIndexedDB(signal)) {
            path = `${modelPrefix}local/${sha256}.glb`;
            const key = modelStorageKey(path)!;
            if (!(await getMediaBlob(key))) await saveLocalMedia(key, blob);
        } else {
            const resource = await uploadResourceFile(blob, "file", {
                fileName: `${sha256}.glb`, idempotencyKey: `previs-model:${sha256}`,
            }, undefined, signal);
            path = `${modelPrefix}resource/${resource.id}.glb`;
            modelStorageKey(path);
        }
        signal.throwIfAborted();
        const { url: _url, ...metadata } = asset;
        return { ...metadata, path, sha256, bytes: bytes.byteLength };
    }

    return {
        async loadModel(asset: PrevisSceneAsset) {
            const key = modelStorageKey(asset.path);
            if (!key) return studio.nativeLoadModel(asset);
            const blob = await getMediaBlob(key);
            if (!blob) throw new Error(`未找到「${asset.name}」的 GLB，请恢复工程资源`);
            const bytes = await blob.arrayBuffer();
            await verifyModel(studio, asset, bytes);
            return bytes;
        },
        async prepareAsset(asset: PrevisSceneAsset, signal: AbortSignal) {
            signal.throwIfAborted();
            if (asset.path && !modelStorageKey(asset.path)) return store(asset, await studio.nativeLoadModel(asset), signal);
            if (!asset.url) return { ...asset };
            return store(asset, await studio.downloadAsset(asset, signal), signal);
        },
        async importModel(file: File, signal: AbortSignal) {
            signal.throwIfAborted();
            if (!/\.glb$/i.test(file.name) || file.size > modelLimit) throw new Error("请选择不超过 50 MB 的自包含 GLB 模型");
            const name = file.name.slice(0, -4).trim().slice(0, 160) || "模型";
            return store({ id: createClientId(), name, category: "本地", kind: "model" }, await file.arrayBuffer(), signal);
        },
    };
}

export async function savePrevisCover(url: string, signal?: AbortSignal) {
    signal?.throwIfAborted();
    if (!/^(?:blob:|data:image\/(?:png|jpeg|webp);base64,)/i.test(url)) throw new Error("请选择编辑器生成的封面");
    const response = await fetch(url, { credentials: "omit", signal });
    if (!response.ok) throw new Error("未能读取预演封面");
    const blob = await response.blob();
    if (!await usePrevisIndexedDB(signal)) {
        const ext = blob.type === "image/png" ? "png" : blob.type === "image/webp" ? "webp" : "jpg";
        const resource = await uploadResourceFile(blob, "image", {
            ...await imageInfo(blob), fileName: `previs-cover.${ext}`, idempotencyKey: `previs-cover:${createClientId()}`,
        }, undefined, signal);
        signal?.throwIfAborted();
        return resourceStorageKey(resource.id);
    }
    const image = await uploadImage(blob);
    signal?.throwIfAborted();
    if (image.pendingRemoteUpload) throw new Error(image.remoteUploadError || "预演封面未能保存到资源库");
    return image.storageKey;
}
