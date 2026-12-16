import { describe, expect, mock, spyOn, test } from "bun:test";
import { createCanvasNode } from "@/lib/canvas/canvas-project-domain";
import { CanvasNodeType, type CanvasConnection, type CanvasNodeData } from "@/types/canvas";
import { validateModel } from "../previs/TrumanMap/src/assetLibrary";
import type { PrevisExportOptions } from "@/components/canvas/previs/outputs";
import type { Drafts } from "@/components/canvas/previs/workflow-types";
import { http } from "@/services/api/request";
import * as resources from "@/services/api/resources";
import * as posters from "@/lib/video-poster";

const local = new Map<string, Blob>();
const uploads: string[] = [];
const media = (file: File) => {
    uploads.push(file.name);
    const storageKey = "image:test:" + uploads.length;
    return { storageKey, bytes: file.size, width: 720, height: 1280, mimeType: file.type, url: "blob:" + storageKey };
};
mock.module("@/services/workspace-resource-storage", () => ({ usesBrowserLocalResourceStore: () => true }));
mock.module("@/services/project-asset-sync", () => ({
    ensureCanvasNodeAsset: async ({node}: {node: CanvasNodeData}) => ({ confirmed: true, assetId: "asset-" + node.id }),
}));
mock.module("@/services/image-storage", () => ({uploadImage: media}));
mock.module("@/services/file-storage", () => ({uploadMediaFile: media, getMediaBlob: (key: string) => local.get(key)}));
mock.module("@/services/local-media-repository", () => ({saveLocalMedia: (key: string, blob: Blob) => local.set(key, blob)}));

const {createPrevisExport, exportPrevisDrafts, getPrevisMaterials} = await import("@/components/canvas/previs/outputs");
const {createPrevisAssets, getPrevisModelLinks, relinkPrevisModels, savePrevisCover} = await import("@/components/canvas/previs/assets");

function example() {
    const source = createCanvasNode(CanvasNodeType.Previs, {x: 0, y: 0});
    const nodesRef = { current: [source] };
    const connectionsRef = { current: [] as CanvasConnection[] };
    let writes = 0;
    const opts: PrevisExportOptions = {
        document: {
            nodesRef, connectionsRef,
            setConnections: data => { connectionsRef.current = typeof data === "function" ? data(connectionsRef.current) : data; },
            setNodes: data => { writes++; nodesRef.current = typeof data === "function" ? data(nodesRef.current) : data; },
        },
        sourceId: source.id, canvasId: "c", version: "first",
        drafts: {
            mode: "draft", version: 1, format: "9:16", review: {version: 1, status: "unverified", issues: [], unchecked: ["未复核"]},
            shots: [1, 2].map(shot => ({
                shot, start: shot - 1, seconds: 1, actions: [], dialogue: null, prompt: "镜头" + shot,
                references: [], context: [], continuityIn: "", continuityOut: "", camera: {size:"近景",angle:"平视",move:"固定"},
            })), subtitles: [{shot: 1, speaker: "阿念", start: 0.123, end: 1, text: "等等。"}],
        },
    };
    const frame = {file: new File(["frame"], "frame.jpg", {type: "image/jpeg"}), label: "分镜"};
    const clip = {file: new File(["clip"], "clip.mp4", {type: "video/mp4"}), label: "白模"};
    const bundle = {overview: frame, sheet: frame, script: "脚本", previs: clip, shots: [{frame, clip, views: frame}, {frame, clip, views: frame}]};
    return {opts, nodesRef, connectionsRef, bundle, input: createPrevisExport(opts), writes: () => writes, signal: new AbortController().signal};
}

describe("白模预演回传", () => {
    test("本机预览接入 Go 资源服务，跨浏览器可回读的素材和封面用 resource 键", async () => {
        const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
        const originalBitmap = Object.getOwnPropertyDescriptor(globalThis, "createImageBitmap");
        const go = spyOn(http, "get").mockResolvedValue({ status: "ok", build: { goVersion: "go1" } });
        const poster = spyOn(posters, "captureVideoPoster").mockResolvedValue({ width: 1280, height: 720, durationMs: 2500 } as Awaited<ReturnType<typeof posters.captureVideoPoster>>);
        const upload = spyOn(resources, "uploadResourceFile").mockImplementation(async (blob, kind, meta) => ({
            id: kind + "-id", publicUrl: "/api/resources/" + kind + "-id/file", size: blob.size, mimeType: blob.type, ...meta,
        } as resources.RemoteResource));
        try {
            Object.assign(globalThis, {
                window: { location: new URL("http://127.0.0.1:18862/") },
                createImageBitmap: async () => ({ width: 1280, height: 720, close() {} }),
            });
            const {input, bundle, signal, nodesRef} = example();
            expect(await input.deliver({ shots: [bundle.shots[0]] }, signal)).toBe(3);
            expect(nodesRef.current.slice(1).map(n => n.metadata?.storageKey))
                .toEqual(["resource:image-id", "resource:image-id", "resource:video-id"]);
            expect(await savePrevisCover("data:image/png;base64,YQ==", signal)).toBe("resource:image-id");
            expect(upload).toHaveBeenCalledTimes(4);
        } finally {
            if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
            else Reflect.deleteProperty(globalThis, "window");
            if (originalBitmap) Object.defineProperty(globalThis, "createImageBitmap", originalBitmap);
            else Reflect.deleteProperty(globalThis, "createImageBitmap");
            go.mockRestore();
            upload.mockRestore();
            poster.mockRestore();
        }
    });

    test("每次交付仅写一次，重复导出不覆写，草稿引用自己镜头，字幕时间保持毫秒", async () => {
        const {input, bundle, opts, nodesRef, connectionsRef, writes, signal} = example();
        input.check({image: true, video: true});
        expect(await input.deliver(bundle, signal)).toBe(11);
        expect(writes()).toBe(1);
        const before = uploads.length;
        expect(await input.deliver(bundle, signal)).toBe(0);
        expect(uploads.length).toBe(before);
        const media = getPrevisMaterials(opts.sourceId, opts.version, nodesRef.current);
        expect(media).toHaveLength(7);
        expect(nodesRef.current.find(n => n.metadata?.previsOrigin?.key === "subtitles")?.metadata?.content)
            .toBe("1\n00:00:00,123 --> 00:00:01,000\n阿念：等等。");
        expect(await exportPrevisDrafts(opts)).toBe(2);
        expect(writes()).toBe(2);
        const drafts = nodesRef.current.filter(n => n.metadata?.previsOrigin?.key === "draft");
        for (const node of drafts) {
            const clip = media.find(m => m.kind === "clip" && m.shot === node.metadata?.shotIndex)!;
            expect(node.metadata).toMatchObject({status: "idle", nodeRole: "generator", size: "9:16", referenceAssetNodeIds: [clip.id]});
            expect(node.metadata?.taskId).toBeUndefined();
            expect(node.metadata?.composerContent).toContain(clip.id);
            expect(connectionsRef.current.some(c => c.fromNodeId === clip.id && c.toNodeId === node.id)).toBeTrue();
        }
        drafts[0]!.metadata!.composerContent = "人工修改";
        expect(await exportPrevisDrafts(opts)).toBe(0);
        expect(drafts[0]!.metadata!.composerContent).toBe("人工修改");
        const nodes = nodesRef.current;
        for (const [i, a] of nodes.entries()) for (const b of nodes.slice(i + 1)) {
            expect(a.position.x + a.width <= b.position.x || b.position.x + b.width <= a.position.x ||
                a.position.y + a.height <= b.position.y || b.position.y + b.height <= a.position.y).toBeTrue();
        }
    });

    test("改变风格只追加有变化的镜头，按原始生成内容去重，保留已编辑的草稿", async () => {
        const { opts, nodesRef } = example();
        expect(await exportPrevisDrafts(opts)).toBe(3);
        const first = nodesRef.current.find(n => n.metadata?.previsOrigin?.key === "draft")!;
        first.metadata!.prompt = "人工润色";
        expect(await exportPrevisDrafts(opts)).toBe(0);
        opts.drafts!.shots[0].prompt = "改用暖色";
        expect(await exportPrevisDrafts(opts)).toBe(1);
        expect(first.metadata!.prompt).toBe("人工润色");
        expect(nodesRef.current.at(-1)?.metadata?.prompt).toBe("改用暖色");
    });

    test("已编辑过的实际成片字幕优先于脚本，删掉的对白不会恢复", async () => {
        const {input, nodesRef, signal} = example();
        await input.deliver({shots: [], script: "脚本", subtitles: []}, signal);
        expect(nodesRef.current.some(n => n.metadata?.previsOrigin?.key === "subtitles")).toBeFalse();
        await input.deliver({shots: [], script: "脚本", subtitles: [{ start: 61.45, end: 61.95, text: "小任：明天见。" }]}, signal);
        expect(nodesRef.current.find(n => n.metadata?.previsOrigin?.key === "subtitles")?.metadata?.content)
            .toBe("1\n00:01:01,450 --> 00:01:01,950\n小任：明天见。");
    });

    test("跨镜头引用拒绝，画布不留残缺草稿", async () => {
        const {input, bundle, opts, nodesRef, writes, signal} = example();
        await input.deliver(bundle, signal);
        const first = getPrevisMaterials(opts.sourceId, opts.version, nodesRef.current).find(m => m.shot === 1)!;
        (opts.drafts as Drafts).shots[1]!.references = [{ id: first.id, kind: first.kind, target: "" }];
        await expect(exportPrevisDrafts(opts)).rejects.toThrow("第 2 镜");
        expect(writes()).toBe(1);
    });

    test("取消或移除源节点不会产生画布写入", async () => {
        const {input, bundle, nodesRef, writes, signal} = example();
        const controller = new AbortController();
        await expect(input.deliver(bundle, controller.signal, () => controller.abort())).rejects.toThrow();
        await expect(input.deliver(bundle, signal, () => { nodesRef.current = []; })).rejects.toThrow("已变更");
        expect(writes()).toBe(0);
    });

    test("GLB 导入、重开、摘要校验和资源引用", async () => {
        const bridge = {validateModel, nativeLoadModel: async () => {throw Error("不应回退")}, downloadAsset: async () => {throw Error("不应下载")}};
        const signal = new AbortController().signal;
        const json = JSON.stringify({asset: {version: "2.0"}});
        const glb = new File([new Uint32Array([0x46546c67, 2, 48, 28, 0x4e4f534a]), json.padEnd(28, " ")], "箱子.glb");
        const asset = await createPrevisAssets(bridge).importModel(glb, signal);
        const scene = JSON.parse(JSON.stringify({objects: [{asset}, {asset}]}));
        const refs = getPrevisModelLinks(scene);
        expect(refs).toHaveLength(1);
        expect(await createPrevisAssets(bridge).loadModel(scene.objects[0].asset)).toEqual(await glb.arrayBuffer());
        relinkPrevisModels(scene, [{...refs[0], storageKey:"resource:restored_glb"}]);
        expect(getPrevisModelLinks(scene)[0]?.storageKey).toBe("resource:restored_glb");
        local.set("resource:restored_glb", glb);
        expect(await createPrevisAssets(bridge).loadModel(scene.objects[0].asset)).toEqual(await glb.arrayBuffer());
        await expect(createPrevisAssets(bridge).loadModel({...asset, sha256:"0".repeat(64)})).rejects.toThrow("工程记录");
        await expect(createPrevisAssets(bridge).importModel(new File(["bad"], "wrong.glb"), signal)).rejects.toThrow("GLB");
    });
});
