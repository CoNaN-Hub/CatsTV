import { afterEach, expect, spyOn, test } from "bun:test";

import { canvasAssetHandoffIds, canvasAssetHandoffPayloads } from "@/lib/canvas/canvas-asset-handoff";
import * as runtimeMode from "@/lib/runtime-mode";
import { getActiveUserScope, setActiveUserScope } from "@/lib/user-scope";
import { createToolResultSaver, toolCanvasResultPath } from "@/pages/tools/tools-delivery";
import { apiClient } from "@/services/api/request";
import * as resources from "@/services/api/resources";
import * as fileStorage from "@/services/file-storage";
import * as imageStorage from "@/services/image-storage";
import { resetWorkspaceAssetCommitStateForTests } from "@/services/workspace-asset-repository";
import { resetAssetStoreDraftsForTests, useAssetStore, type Asset } from "@/stores/use-asset-store";

const adapter = apiClient.defaults.adapter;
const initialScope = getActiveUserScope();
const spies: Array<{ mockRestore: () => void }> = [];

afterEach(async () => {
    while (spies.length) spies.pop()?.mockRestore();
    apiClient.defaults.adapter = adapter;
    useAssetStore.setState({ assets: [] });
    resetWorkspaceAssetCommitStateForTests();
    await resetAssetStoreDraftsForTests();
    setActiveUserScope(initialScope);
});

function useWorkspaceBackend(scope: string) {
    setActiveUserScope(scope);
    spies.push(spyOn(runtimeMode, "isLocalRuntimeMode").mockReturnValue(true));
    spies.push(spyOn(runtimeMode, "isNativeDesktopRuntime").mockReturnValue(true));
}

function writeReceipts(write: (asset: Asset) => string | Promise<string>) {
    apiClient.defaults.adapter = async (config) => {
        const { asset } = JSON.parse(config.data) as { asset: Asset };
        expect(config.method).toBe("put");
        expect(config.url).toBe(`/assets/${asset.id}`);
        return { data: { code: 0, data: { asset: { id: await write(asset) } } }, status: 200, statusText: "OK", headers: {}, config };
    };
}

test("the result path targets the selected canvas and round-trips asset IDs in order", () => {
    const path = toolCanvasResultPath("canvas/对白?#", ["audio/1 +&", "video=2?", "audio/1 +&"]);
    const [pathname, query] = path.split("?");
    const params = new URLSearchParams(query);

    expect(pathname).toBe("/canvas/canvas%2F%E5%AF%B9%E7%99%BD%3F%23");
    expect(params.get("mode")).toBe("handoff");
    expect(params.getAll("asset")).toEqual(["audio/1 +&", "video=2?"]);
    expect(canvasAssetHandoffIds(params)).toEqual(["audio/1 +&", "video=2?"]);
});

test("SRT remains intact in the material library and on the canvas handoff", async () => {
    useWorkspaceBackend("tool-result-subtitles");
    const srt = "1\n00:00:01,025 --> 00:00:02,000\n走廊有声音。\n";
    const file = new File([srt], "dialogue.srt", { type: "application/x-subrip" });
    const writes: Asset[] = [];
    writeReceipts((asset) => { writes.push(asset); return asset.id; });

    const saver = createToolResultSaver();
    const id = await saver.save({ kind: "text", file });
    expect(writes).toEqual([expect.objectContaining({
        id, kind: "text", title: "dialogue", data: { content: srt },
        metadata: expect.objectContaining({ format: "srt", fileName: "dialogue.srt" }),
    })]);
    expect(canvasAssetHandoffPayloads(useAssetStore.getState().assets, [id])).toEqual({
        payloads: [{ assetId: id, kind: "text", title: "dialogue", content: srt }],
        missingAssetIds: [],
    });
});

test("a recovered AI result reuses its owned resource and saves one library entry across workbenches", async () => {
    setActiveUserScope("tool-result-ai-owned");
    spies.push(spyOn(runtimeMode, "isLocalRuntimeMode").mockReturnValue(true));
    spies.push(spyOn(runtimeMode, "isNativeDesktopRuntime").mockReturnValue(false));
    const upload = spyOn(imageStorage, "uploadImage").mockRejectedValue(new Error("The generated image is already stored"));
    const getResource = spyOn(resources, "getResource").mockResolvedValue({
        id: "res-edited", userId: "tool-result-ai-owned", kind: "image", status: "ready",
        endpoint: "", provider: "local", bucket: "", objectKey: "edited.png", publicUrl: "",
        mimeType: "image/png", size: 3, width: 512, height: 384, createdAt: "", updatedAt: "",
    });
    spies.push(upload, getResource);

    const save = () => createToolResultSaver().save({
        kind: "image", file: new File(["png"], "repaint.png", { type: "image/png" }), resourceId: "res-edited", taskId: "task-edit",
    });
    const id = await save();
    expect(await save()).toBe(id);
    expect(upload).not.toHaveBeenCalled();
    expect(useAssetStore.getState().assets).toEqual([expect.objectContaining({
        id, kind: "image", data: expect.objectContaining({
            storageKey: "resource:res-edited", dataUrl: "/api/resources/res-edited/file", width: 512, height: 384,
        }),
    })]);
});

test("concurrent audio saves share a write and only resolve with its matching repository receipt", async () => {
    useWorkspaceBackend("tool-result-shared-save");
    const audio = new File(["wav"], "dialogue.wav", { type: "audio/wav" });
    const media = { url: "/api/resources/res-audio/file", storageKey: "resource:res-audio", durationMs: 1400, bytes: audio.size, mimeType: audio.type };
    const upload = spyOn(fileStorage, "uploadMediaFile").mockResolvedValue(media);
    spies.push(upload);

    let receipt!: (id: string) => void;
    const waitForReceipt = new Promise<string>((resolve) => { receipt = resolve; });
    let onWrite!: (asset: Asset) => void;
    const waitForWrite = new Promise<Asset>((resolve) => { onWrite = resolve; });
    let writes = 0;
    writeReceipts(async (asset) => {
        writes += 1;
        onWrite(asset);
        return waitForReceipt;
    });

    const saver = createToolResultSaver();
    const result = { file: audio, kind: "audio" as const };
    let resolved = false;
    const first = saver.save(result).then((id) => { resolved = true; return id; });
    const duplicate = saver.save({ ...result });
    const submitted = await waitForWrite;

    expect(resolved).toBe(false);
    expect(submitted).toMatchObject({ kind: "audio", data: media });
    expect(upload).toHaveBeenCalledTimes(1);
    expect(upload).toHaveBeenCalledWith(audio, "audio");
    receipt(submitted.id);
    expect(await Promise.all([first, duplicate, saver.save(result)])).toEqual([submitted.id, submitted.id, submitted.id]);
    expect(writes).toBe(1);
    expect(useAssetStore.getState().assets.map(({ id }) => id)).toEqual([submitted.id]);
});

test("a partial save retries the same uploaded draft while keeping already saved results", async () => {
    useWorkspaceBackend("tool-result-retry-save");
    const image = new File(["png"], "still.png", { type: "image/png" });
    const video = new File(["mp4"], "clip.mp4", { type: "video/mp4" });
    const imageUpload = spyOn(imageStorage, "uploadImage").mockResolvedValue({ url: "/api/resources/res-image/file", storageKey: "resource:res-image", width: 640, height: 480, bytes: image.size, mimeType: image.type });
    const videoUpload = spyOn(fileStorage, "uploadMediaFile").mockResolvedValue({ url: "/api/resources/res-video/file", storageKey: "resource:res-video", bytes: video.size, mimeType: video.type });
    spies.push(imageUpload, videoUpload);
    const writes: Asset[] = [];
    writeReceipts((asset) => {
        writes.push(asset);
        if (asset.kind === "video" && writes.filter((item) => item.kind === "video").length === 1) return "unrelated-id";
        return asset.id;
    });

    const saver = createToolResultSaver();
    const still = { file: image, kind: "image" as const };
    const clip = { file: video, kind: "video" as const };
    const imageId = await saver.save(still);
    await expect(saver.save(clip)).rejects.toThrow("素材保存回执无效");

    const videoId = await saver.save(clip);
    expect(await saver.save(still)).toBe(imageId);
    expect(writes.map(({ id }) => id)).toEqual([imageId, videoId, videoId]);
    expect(imageUpload).toHaveBeenCalledTimes(1);
    expect(videoUpload).toHaveBeenCalledTimes(1);
    expect(useAssetStore.getState().assets.map(({ id }) => id).sort()).toEqual([imageId, videoId].sort());
});

test("desktop media staged in temporary local storage can be retried", async () => {
    useWorkspaceBackend("tool-result-staged-upload");
    const audio = new File(["wav"], "dialogue.wav", { type: "audio/wav" });
    const media = { url: "/api/resources/res-audio/file", storageKey: "resource:res-audio", bytes: audio.size, mimeType: audio.type };
    const upload = spyOn(fileStorage, "uploadMediaFile").mockResolvedValueOnce({
        ...media,
        url: "blob:temporary-audio",
        storageKey: "audio:local:temporary-audio",
        pendingRemoteUpload: true,
        remoteUploadError: "工作区暂不可用",
    }).mockResolvedValue(media);
    spies.push(upload);
    const writes: Asset[] = [];
    writeReceipts((asset) => { writes.push(asset); return asset.id; });

    const saver = createToolResultSaver();
    const track = { file: audio, kind: "audio" as const };
    await expect(saver.save(track)).rejects.toThrow("工作区暂不可用");
    expect(useAssetStore.getState().assets).toEqual([]);
    expect(writes).toEqual([]);

    const id = await saver.save(track);
    expect(writes).toEqual([expect.objectContaining({ id, data: expect.objectContaining(media) })]);
});

test("browser-local media can be saved under its local storage key", async () => {
    setActiveUserScope("tool-result-browser-storage");
    spies.push(spyOn(runtimeMode, "isLocalRuntimeMode").mockReturnValue(true));
    spies.push(spyOn(runtimeMode, "isNativeDesktopRuntime").mockReturnValue(false));
    const audio = new File(["wav"], "dialogue.wav", { type: "audio/wav" });
    const media = { url: "blob:local-audio", storageKey: "audio:browser:local-audio", bytes: audio.size, mimeType: audio.type };
    spies.push(spyOn(fileStorage, "uploadMediaFile").mockResolvedValue(media));
    const writes: Asset[] = [];
    writeReceipts((asset) => { writes.push(asset); return asset.id; });

    const id = await createToolResultSaver().save({ file: audio, kind: "audio" });
    expect(useAssetStore.getState().assets).toEqual([expect.objectContaining({ id, data: expect.objectContaining(media) })]);
    expect(writes).toEqual([]);
});
