import { afterEach, expect, test } from "bun:test";

import { defaultModelCapabilityConfig } from "@/lib/model-capabilities";
import { modelCompatibilityError, type ModelRequirements } from "@/lib/model-selection";
import { removeToolImageReferenceMention, runToolImageEdit } from "@/pages/tools/tool-image-ai-runtime";
import { apiClient } from "@/services/api/request";
import type { GenerationTask } from "@/services/api/task-center";
import { createModelChannel, defaultConfig, encodeChannelModel } from "@/stores/use-config-store";

const adapter = apiClient.defaults.adapter;
afterEach(() => { apiClient.defaults.adapter = adapter; });

const interfaceType = "openai-image";
const maskConfig = defaultModelCapabilityConfig(interfaceType, "masked");
const plainConfig = defaultModelCapabilityConfig(interfaceType, "ordinary");
maskConfig.image!.references = { ...maskConfig.image!.references, maskSupported: true, maxImages: 1 };
plainConfig.image!.references = { ...plainConfig.image!.references, maskSupported: false, maxImages: 1 };
const channel = createModelChannel({
    id: "tool-image-test", interfaceType, models: ["ordinary", "masked"],
    modelProfiles: [
        { model: "ordinary", protocol: interfaceType, capability: "image", capabilityConfig: plainConfig, imageCapabilitiesVersion: "test-v1" },
        { model: "masked", protocol: interfaceType, capability: "image", capabilityConfig: maskConfig, imageCapabilitiesVersion: "test-v1" },
    ],
});
const maskModel = encodeChannelModel(channel.id, "masked");
const config = { ...defaultConfig, channels: [channel], model: maskModel, imageModel: maskModel };
const requirements: ModelRequirements = {
    capability: "image",
    imageMask: true,
    input: { textCount: 1, imageCount: 1, characterCount: 0, videoCount: 0, audioCount: 0 },
};

test("image model selection disables models without a mask for a masked request", () => {
    const ordinary = encodeChannelModel(channel.id, "ordinary");
    expect(modelCompatibilityError(config, ordinary, requirements)).toBeTruthy();
    expect(modelCompatibilityError(config, maskModel, requirements)).toBe("");
    expect(modelCompatibilityError(config, ordinary, { ...requirements, imageMask: false })).toBe("");
});

const completedTask: GenerationTask = {
    id: "image-edit-task", type: "canvas_image", status: "succeeded", prompt: "修改", attempts: 1,
    createdAt: "2026-12-10T01:00:00Z", updatedAt: "2026-12-10T01:01:00Z", resultState: "READY",
    resultJson: JSON.stringify({ images: [{ url: "https://provider.example.invalid/private-result" }] }),
    outputs: [{ mediaType: "image", outputIndex: 0, resourceId: "tool-output", materializedAssetId: "tool-asset" }],
};

for (const masked of [false, true]) {
    test(`${masked ? "masked" : "instruction"} editing uses the task API and returns the owned image`, async () => {
        const tracked: string[] = [];
        const routes: string[] = [];
        let payload: { projectId?: string; input: Record<string, unknown> } | undefined;
        apiClient.defaults.adapter = async (request) => {
            routes.push(`${request.method} ${request.url}`);
            let data: unknown;
            if (request.url === "/resources" && request.method === "post") {
                expect(request.data.get("file").type).toBe("image/png");
                data = { code: 0, data: { resource: { id: "painted-mask", kind: "image", mimeType: "image/png" } } };
            } else if (request.url === "/tasks" && request.method === "post") {
                payload = JSON.parse(request.data);
                data = { code: 0, data: { ...completedTask, status: "queued" } };
            } else if (request.url === `/tasks/${completedTask.id}` && request.method === "get") {
                expect(tracked).toEqual([completedTask.id]);
                data = { code: 0, data: completedTask };
            } else if (request.url === "/resources/tool-output/file?proxy=1") {
                data = new Blob(["image from local resource"], { type: "image/webp" });
            } else {
                throw new Error(`unexpected request ${request.url}`);
            }
            return { config: request, status: 200, statusText: "OK", headers: {}, data };
        };

        const [result] = await runToolImageEdit({
            source: { kind: "image", name: "input.png", url: "", resourceId: "tool-source", width: 256, height: 128 },
            config,
            prompt: "  修改窗户  ",
            maskDataUrl: masked ? "data:image/png;base64,iVBORw0KGgo=" : undefined,
            originCanvasId: "canvas-id",
            sourceNodeId: "source-node-id",
        }, { signal: new AbortController().signal, report: () => {}, trackTask: (id) => tracked.push(id) });

        expect(routes).toEqual([
            ...(masked ? ["post /resources"] : []),
            "post /tasks", "get /tasks/image-edit-task", "get /resources/tool-output/file?proxy=1",
        ]);
        expect(payload?.projectId).toBe("canvas-id");
        expect(payload?.input).toMatchObject({
            prompt: masked ? "只修改蒙版透明区域，其他区域保持不变。修改窗户" : "修改窗户",
            referenceImages: [{ storageKey: "resource:tool-source", width: 256, height: 128 }],
            metadata: { source: masked ? "tool-image-mask" : "tool-image-edit", sourceNodeId: "source-node-id" },
        });
        expect((payload?.input.metadata as Record<string, unknown>).nodeId).toBeUndefined();
        if (masked) expect(payload?.input.mask).toMatchObject({ storageKey: "resource:painted-mask" });
        else expect(payload?.input.mask).toBeUndefined();
        expect(result).toMatchObject({ kind: "image", resourceId: "tool-output", assetId: "tool-asset", taskId: "image-edit-task" });
        expect(result.file.name.endsWith(".webp")).toBe(true);
        expect(await result.file.text()).toBe("image from local resource");
    });
}

test("standalone image editing tracks the original task when the submission response is lost while leaving", async () => {
    const controller = new AbortController();
    const tracked: string[] = [];
    const routes: string[] = [];
    let operationId = "";
    apiClient.defaults.adapter = async (request) => {
        routes.push(`${request.method} ${request.url}`);
        if (request.url === "/tasks" && request.method === "post") {
            operationId = JSON.parse(request.data).input.metadata.clientOperationId;
            controller.abort();
            throw new Error("task was accepted but the response was lost");
        }
        expect(request.url).toBe(`/tasks/by-operation/${encodeURIComponent(operationId)}`);
        expect(request.params.toString()).toBe("projectId=");
        return { config: request, status: 200, statusText: "OK", headers: {}, data: { code: 0, data: completedTask } };
    };

    await expect(runToolImageEdit({
        source: { kind: "image", name: "input.png", url: "", resourceId: "tool-source" },
        config,
        prompt: "修改窗户",
    }, { signal: controller.signal, report: () => {}, trackTask: (id) => tracked.push(id) })).rejects.toMatchObject({ name: "AbortError" });
    expect(tracked).toEqual([completedTask.id]);
    expect(routes).toEqual(["post /tasks", `get /tasks/by-operation/${encodeURIComponent(operationId)}`]);
});

test("instruction editing preserves the original first and keeps reference slots in selection order", async () => {
    let submitted: { input: { prompt: string; referenceImages: { storageKey?: string }[] } } | undefined;
    apiClient.defaults.adapter = async (request) => {
        if (request.method === "post" && request.url === "/tasks") submitted = JSON.parse(request.data);
        const data = request.url === "/resources/tool-output/file?proxy=1"
            ? new Blob(["result"], { type: "image/webp" })
            : { code: 0, data: completedTask };
        return { config: request, status: 200, statusText: "OK", headers: {}, data };
    };
    const prompt = "用 @图片3 的颜色给 @图片1 换背景，构图参考 @图片2";
    await runToolImageEdit({
        source: { kind: "image", name: "product", url: "", resourceId: "original" },
        references: [
            { kind: "image", name: "composition", url: "", resourceId: "ref-composition" },
            { kind: "image", name: "color", url: "", resourceId: "ref-color" },
        ],
        config,
        prompt,
    }, { signal: new AbortController().signal, report: () => {}, trackTask: () => {} });
    expect(submitted?.input.prompt).toBe(prompt);
    expect(submitted?.input.referenceImages.map(({ storageKey }) => storageKey)).toEqual([
        "resource:original", "resource:ref-composition", "resource:ref-color",
    ]);
});

test("removing a reference clears its mention and keeps later mentions attached to their pictures", () => {
    expect(removeToolImageReferenceMention("保留 @图片1；替换 @图片2；参考 @Image3 和 @图4。", 2))
        .toBe("保留 @图片1；替换 ；参考 @图片2 和 @图片3。");
});
