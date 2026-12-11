import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { attachAtelierGeneration } from "./renderer.mjs";

describe("Atelier renderer generation adapter", () => {
    it("sends the primary image and later references in order and returns an original-compatible URL array", async () => {
        const calls = [];
        const file = new Blob(["reference"], { type: "image/png" });
        const reply = { id: "task-1", status: "succeeded", progress: 100 };
        const generation = attachAtelierGeneration({
            toolId: "eight-directions",
            request: async (action, payload) => {
                calls.push({ action, payload });
                if (action === "generate-submit") return reply;
                if (action === "generate-result") return { task: reply, images: [{ blob: file }] };
                throw new Error(action);
            },
        });

        const urls = await generation.runEditImage("https://example.test/primary.png", "Eight directions", { id: "studio::image" }, "1:1", "2K", {
            refImages: [file],
            markerMasks: [{ mask: "dGVzdA==", width: 64, height: 64 }],
            sourceSettings: { gptImageBackground: "opaque" },
        });
        const request = calls[0].payload;
        assert.equal(request.mode, "image");
        assert.equal(request.model, "studio::image");
        assert.deepEqual(request.images, [{ url: "https://example.test/primary.png" }, { file, name: undefined }]);
        assert.equal(request.mask.url, "data:image/png;base64,dGVzdA==");
        assert.equal(request.options.transparentBackground, false);
        assert.equal(calls[1].payload.taskId, "task-1");
        assert.match(urls[0], /^blob:/);
    });

    it("looks up an uncertain submission receipt before inspecting a result", async () => {
        const task = { id: "original-task", status: "succeeded" };
        const actions = [];
        let receiptId;
        const generation = attachAtelierGeneration({
            toolId: "map-border-expand",
            request: async (action, payload) => {
                actions.push(action);
                if (action === "generate-submit") {
                    receiptId = payload.clientOperationId;
                    throw new Error("submission disconnected");
                }
                if (action === "generate-find") {
                    assert.equal(payload.clientOperationId, receiptId);
                    return task;
                }
                if (action === "generate-result") return { task, images: [{ url: "data:image/png;base64,bWFw" }] };
                throw new Error(action);
            },
        });
        await generation.runEditImage("", "Extend the map", { id: "studio::image" });
        assert.deepEqual(actions, ["generate-submit", "generate-find", "generate-result"]);
    });

    it("uses a compatible video-reference channel for motion transfer with role and sound intent", async () => {
        const task = { id: "motion-task", status: "succeeded" };
        let request;
        const generation = attachAtelierGeneration({
            toolId: "motion",
            request: async (action, payload) => {
                if (action === "models") return payload.mode === "video" ? [
                    { id: "studio::image-to-video", label: "Image Only", ratios: [], resolutions: [], preferred: true },
                    { id: "studio::motion-ref", label: "Motion Reference", ratios: ["16:9"], resolutions: ["720p"], supportsMotionReference: true, supportsVideoAudio: true },
                ] : [];
                if (action === "generate-submit") { request = payload; return task; }
                if (action === "generate-result") return { task, video: { url: "data:video/mp4;base64,dmlkZW8=" } };
                throw new Error(action);
            },
        });
        await generation.listModels();
        await generation.generate({
            id: "motion-node", type: "motion-control", prompt: "Move smoothly.",
            settings: {
                model: "original-kling-model",
                klingImages: [{ url: "https://example.test/character.png" }],
                klingVideoUrl: "https://example.test/action.mp4",
                klingMotionControlCharacterOrientation: "video",
                klingVideoKeepSound: "yes",
                klingMotionControlMode: "720p",
            },
        });

        assert.equal(request.model, "studio::motion-ref");
        assert.equal(request.options.videoOperation, "reference_to_video");
        assert.equal(request.options.resolution, "720p");
        assert.equal(request.options.generateAudio, true);
        assert.deepEqual(request.images, [{ url: "https://example.test/character.png" }]);
        assert.deepEqual(request.videos, [{ url: "https://example.test/action.mp4" }]);
        assert.match(request.prompt, /第一张参考图片.*角色的外观/);
        assert.match(request.prompt, /第一段参考视频.*动作/);
        assert.match(request.prompt, /朝向随参考视频/);
        assert.match(request.prompt, /原声/);
    });

    it("publishes distinct native layer files while omitting the composite original", async () => {
        const task = {id: "layer-task", status: "succeeded"};
        const original = new Blob(["original"], {type:"image/png"});
        const foreground = new Blob(["foreground"], {type:"image/png"});
        const background = new Blob(["background"], {type:"image/png"});
        const generation = attachAtelierGeneration({
            toolId: "layers",
            request: async (action, payload) => {
                if (action === "generate-submit") {
                    assert.equal(payload.options.imageLayers, true);
                    assert.equal(payload.images.length, 1);
                    return task;
                }
                if (action === "generate-result") return {task, images:[{blob:original},{blob:foreground},{blob:background}], imageLayers:[
                    {imageIndex:0,name:"original"},{imageIndex:1,name:"Foreground"},{imageIndex:2,name:"Background"},
                ]};
                throw new Error(action);
            },
        });
        const result = await generation.runImageLayers({
            imageUrl: "https://example.test/source.png", layerCount: 2, imageConfig: {id:"ark::seedream"},
            shouldCancel: ()=>false, onStatus: ()=>{},
        });
        assert.deepEqual(result.names, ["Foreground","Background"]);
        assert.deepEqual(await Promise.all(result.blobs.map(blob=>blob.text())), ["foreground","background"]);
    });

    it("writes a completed scene task to the original history contract", async () => {
        const reply = { id: "scene-task", status: "succeeded", progress: 100 };
        const generation = attachAtelierGeneration({
            toolId: "scene-generation",
            request: async (action) => {
                if (action === "generate-submit") return reply;
                if (action === "generate-result") return { task: reply, images: [{ url: "data:image/png;base64,c2NlbmU=", resourceId: "scene-resource" }] };
                throw new Error(action);
            },
        });
        let nodes = [{ id: "scene-node", type: "gen-image", prompt: "Forest", settings: { model: "studio::image", ratio: "16:9" } }];
        let history = [];
        await generation.generate(nodes[0], {
            setNodes(update) { nodes = update(nodes); },
            setHistory(update) { history = update(history); },
        });
        assert.equal(nodes[0].isGenerating, false);
        assert.equal(nodes[0].content, "data:image/png;base64,c2NlbmU=");
        assert.equal(history[0].sourceNodeId, "scene-node");
        assert.equal(history[0].studioTool, "scene-generation");
        assert.equal(history[0].status, "completed");
        assert.equal(history[0].beeftvResourceId, "scene-resource");
    });
});
