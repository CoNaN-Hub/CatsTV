import { imageAspectWarning } from "@/lib/canvas/canvas-result-settings";
import { expect, test } from "bun:test";
import { isCanvasNodeGenerating, hasCancellableCanvasNodeTask } from "@/lib/canvas/canvas-node-task-state";
import { mediaConversionSourceFingerprint } from "@/lib/canvas/media-conversion-fingerprint";
import { bindNativeNodeMedia, bindNativeNodeText, matchesNativeJob } from "@/pages/canvas/canvas-native-node-media";
import type { RemoteResource } from "@/services/api/resources";
import { CanvasNodeType, type CanvasNativeCreationRun, type CanvasNodeData } from "@/types/canvas";

function fixture() {
    const node: CanvasNodeData = { id: "selected-image-node", type: CanvasNodeType.Image, position: { x: 20, y: 11 },
        width: 230, height: 230, title: "原节点", metadata: { content: "/old-image", storageKey: "resource:old-img",
            assetId: "old-asset", status: "success", prompt: "新的提示词", taskId: "old-task", taskStatus: "succeeded" } };
    const run: CanvasNativeCreationRun = { id: "same-request", provider: "codex", kind: "image",
        sourceMedia: mediaConversionSourceFingerprint(node), state: "completed" };
    const media: RemoteResource = { id: "image-1", userId: "local", kind: "image", status: "ready", provider: "local",
        endpoint: "", bucket: "", objectKey: "image.png", publicUrl: "", mimeType: "image/png", size: 1024,
        width: 400, height: 600, createdAt: "", updatedAt: "" };
    return { node, run, media };
}

test("native text replaces obsolete formatting but retains a restorable revision and respects concurrent edits", () => {
    const richText = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "旧稿" }] }] };
    const node = { ...fixture().node, type: CanvasNodeType.Text, metadata: { content: "旧稿", richText } };
    const run: CanvasNativeCreationRun = { ...fixture().run, kind: "text", sourceMedia: mediaConversionSourceFingerprint(node) };
    const updated = bindNativeNodeText(node, run, "# 新稿", "重新排版").metadata!;
    expect(updated.content).toBe("# 新稿");
    expect(updated.richText).toBeUndefined();
    expect(updated.textRevisions?.[0]?.richText).toEqual(richText);
    const edited = { ...node, metadata: { content: "期间改过的稿件" } };
    expect(bindNativeNodeText(edited, run, "# 新稿").metadata?.content).toBe(edited.metadata.content);
});

test("a native result adopts server resource storage on the original node and keeps previous image history", () => {
    const { node, run, media } = fixture();
    const result = bindNativeNodeMedia(node, run, media);
    expect(result.id).toBe(node.id);
    expect(result.title).toBe(node.title);
    expect(result.position).toEqual(node.position);
    expect(result.metadata?.content).toEndWith("/resources/image-1/file");
    expect(result.metadata?.storageKey).toBe("resource:image-1");
    expect(result.metadata?.assetId).toBeUndefined();
    expect(result.metadata?.taskId).toBeUndefined();
    expect(result.metadata?.externalCreation).toEqual({ provider: "codex", runId: "same-request" });
    expect(result.metadata?.imageHistory?.map(item => item.storageKey)).toContain("resource:old-img");
});

test("an unrelated receipt or later media edit cannot replace the current node's result", () => {
    const { node, run, media } = fixture();
    expect(matchesNativeJob(run, { id: "other-job", provider: "codex", kind: "image", state: "completed" })).toBe(false);
    const edited = { ...node, metadata: { ...node.metadata, storageKey: "resource:manual-replacement" } };
    const result = bindNativeNodeMedia(edited, run, media);
    expect(result.metadata?.storageKey).toBe("resource:manual-replacement");
    expect(result.metadata?.nativeCreation?.state).toBe("interrupted");
    expect(() => bindNativeNodeMedia(node, run, { ...media, kind: "video" })).toThrow("媒体类型");
});

test("a pending native task blocks repeat submission without offering a nonfunctional cancel action", () => {
    const { node, run } = fixture();
    const pending: CanvasNodeData = { ...node, metadata: { ...node.metadata, nativeCreation: { ...run, state: "pending" } } };
    expect(isCanvasNodeGenerating(pending)).toBe(true);
    expect(hasCancellableCanvasNodeTask(pending)).toBe(false);
});

test("the original generation prompt is recorded without overwriting a newer draft", () => {
    const { node, run, media } = fixture();
    const edited = { ...node, metadata: { ...node.metadata, composerContent: "下一个版本" } };
    const result = bindNativeNodeMedia(edited, run, media, "本次实际提交的提示词");
    expect(result.metadata?.prompt).toBe("本次实际提交的提示词");
    expect(result.metadata?.composerContent).toBe("下一个版本");
});

test("a completed square file for a wide request stays original with a visible aspect warning, including after reload", () => {
    const { node, run, media } = fixture();
    const request = { ...run, provider: "pippit" as const, ratio: "16:9" };
    const result = bindNativeNodeMedia(node, request, { ...media, width: 1024, height: 1024 });
    expect(result.metadata?.naturalHeight).toBe(1024);
    expect(result.metadata?.status).toBe("success");
    expect(imageAspectWarning(JSON.parse(JSON.stringify(result)))).toContain("1024 × 1024");
    expect(imageAspectWarning(result)).toContain("16:9");
    expect(imageAspectWarning(bindNativeNodeMedia(node, request, { ...media, width: 1456, height: 816 }))).toBeUndefined();
    expect(imageAspectWarning(bindNativeNodeMedia(node, { ...request, ratio: "adaptive" }, media))).toBeUndefined();
});
