import { expect, test } from "bun:test";
import { CanvasNodeType as T, type CanvasNodeData } from "@/types/canvas";
import { audioPeaks } from "@/lib/canvas/audio-peaks";
import { textCheckpoint } from "@/lib/canvas/text-revisions";
import { fitCanvasStarterNodes } from "@/lib/canvas/canvas-node-size";
import { resultSettings, hasResultSettings } from "@/lib/canvas/canvas-result-settings";
import { applyPrimaryImageHistoryItem } from "@/lib/canvas/canvas-image-history";
import { engines } from "@/lib/canvas/image-edit";
import { placeEditResults } from "@/pages/canvas/canvas-image-edit-results";
function node(type: T, id = "node"): CanvasNodeData {
    return { type, id, title: id, width: 320, height: 320, position: { x: 0, y: 0 }, metadata: { content: "/source", storageKey: "resource:one" } };
}
test("波形按实际采样取双声道最大值，反相信号仍然可见", () => {
    const left = new Float32Array([0, 0, 0.25, -1, 0, 0.25]);
    expect(audioPeaks([left, left.map((x) => -x)], 3)).toEqual([0, 1, 0.5]);
});
test("旧默认音频和序列只迁移一次，保留手动排版和锁定状态", () => {
    const audio = node(T.Audio),
        seq = { ...node(T.Sequence, "seq"), width: 520, height: 360 };
    const locked = { ...audio, id: "lock", metadata: { locked: true } },
        custom = { ...seq, id: "custom", metadata: { manualSize: true } };
    const updated = fitCanvasStarterNodes([audio, seq, locked, custom]);
    expect(updated.map((n) => [n.width, n.height])).toEqual([
        [480, 270],
        [800, 148],
        [320, 320],
        [520, 360],
    ]);
    expect(fitCanvasStarterNodes(updated)).toBe(updated);
    expect(updated[2]).toBe(locked);
    expect(updated[3]).toBe(custom);
});
test("文本显式保存留存富文本，连续输入合并，历史有上限", () => {
    const n = node(T.Text);
    n.metadata = { content: "a", richText: { type: "doc" } };
    const saved = textCheckpoint(n, 50000);
    n.metadata = { ...saved, content: "b" };
    expect(textCheckpoint(n, 60000, true)).toEqual({});
    expect(textCheckpoint(n, 60000).textRevisions?.[1].richText).toEqual({ type: "doc" });
    for (let i = 0; i < 25; i++) Object.assign(n.metadata, textCheckpoint(n, 70000 + i));
    expect(n.metadata.textRevisions).toHaveLength(20);
});
test("切换不同渠道的图像版本，渠道、原提示词和模型跟随对应资源，保留用户草稿", () => {
    const n = node(T.Image);
    n.metadata = { ...n.metadata, prompt: "猫", composerContent: "还在写", externalCreation: { provider: "codex", runId: "v1", settings: { model: "image_gen" } } };
    const next = applyPrimaryImageHistoryItem(n, { id: "two", storageKey: "resource:two", prompt: "狗", externalCreation: { provider: "gemini-web", runId: "v2", settings: { model: "banana" } } });
    expect(resultSettings(next).external?.runId).toBe("v2");
    expect(resultSettings(next).prompt).toBe("狗");
    const back = applyPrimaryImageHistoryItem(
        next,
        next.metadata!.imageHistory!.find((x) => x.storageKey === "resource:one")!,
    );
    expect(resultSettings(back).settings?.model).toBe("image_gen");
    expect(back.metadata?.composerContent).toBe("还在写");
    const api = applyPrimaryImageHistoryItem(back, { id: "api:0", taskId: "api", storageKey: "resource:three", prompt: "海", model: "api-model" });
    expect(resultSettings(api).external).toBeUndefined();
    expect(resultSettings(api).details).toContainEqual(["模型", "api-model"]);
});
test("旧分层可以定位引擎，新分层保留实际参数和来源", () => {
    const n = node(T.Image);
    const legacy = { ...n, title: "茶壶 · 前景 2", metadata: { generatedFromNodeId: "a", model: engines.banana } };
    expect(hasResultSettings(legacy)).toBe(true);
    expect(resultSettings(legacy)).toMatchObject({ tool: "自动分层", engine: "banana", sourceId: "a", edit: undefined });
    const request = { action: "layers" as const, engine: "banana", limit: 4, marks: [], prompt: "分离杯盖", left: 0, top: 0, width: 0, height: 0, resolution: 768 };
    const result = placeEditResults(
        n,
        [n],
        request,
        ["背景", "前景 1"].map((label, i) => ({ label, image: { storageKey: "resource:" + i, url: "/image" + i, width: 1024, height: 768, mimeType: "image/png", bytes: 200 } })),
    );
    const child = JSON.parse(JSON.stringify(result.results[1]));
    expect(resultSettings(child)).toMatchObject({ edit: request, sourceId: n.id });
    expect(resultSettings(child).details).toContainEqual(["输出图层", "2 / 2"]);
});
test("API 音视频保留生成当时的属性，调整下次创作参数不会篡改记录", async () => {
    const { applyGeneratedMediaResultMetadata } = await import("@/lib/canvas/canvas-generation-task-sync");
    for (const type of [T.Audio, T.Video]) {
        const n = node(type);
        n.metadata = type === T.Audio ? { model: "voice", audioSpeed: "1.1", audioVoice: "A" } : { model: "film", size: "16:9", seconds: "8", vquality: "720p" };
        n.metadata = applyGeneratedMediaResultMetadata(n, { storageKey: "resource:final" }, { prompt: "茶壶" });
        n.metadata.model = "another";
        n.metadata.seconds = "12";
        n.metadata.audioVoice = "B";
        const receipt = resultSettings(JSON.parse(JSON.stringify(n)));
        if (type === T.Audio) expect(receipt.parameters).toMatchObject({ model: "voice", audioSpeed: "1.1", audioVoice: "A" });
        else expect(receipt.parameters).toMatchObject({ model: "film", size: "16:9", seconds: "8", vquality: "720p" });
    }
});

test("小云雀视频任务保留参考用途和所选模型名，读取旧记录不把编号当成标题", () => {
    const n = node(T.Video);
    n.metadata!.externalCreation = { provider: "pippit", runId: "v3", settings: { model: "Seedance_2.5_flash" } };
    expect(resultSettings(n).details).toContainEqual(["模型", "Seedance 2.5 Flash"]);
    n.metadata!.nativeCreation = {
        provider: "pippit", kind: "video", sourceMedia: "v", state: "completed",
        id: "v3", model: "Seedance_2.5_flash", modelLabel: "视频模型名", referenceResourceId: "ref",
    };
    const receipt = resultSettings(n);
    expect(receipt.details).toContainEqual(["模型", "视频模型名"]);
    expect(receipt.details).toContainEqual(["图片用途", "参考图片"]);
    expect(receipt.settings?.referenceResourceId).toBe("ref");
    n.metadata!.externalCreation = { provider: "lovart", runId: "v4", settings: { model: "other", firstFrame: { jobId: "test", resourceId: "r" } } };
    expect(resultSettings(n).details).toContainEqual(["图片用途", "首帧"]);
    expect(resultSettings(n).details).not.toContainEqual(["模型", "视频模型名"]);
});
