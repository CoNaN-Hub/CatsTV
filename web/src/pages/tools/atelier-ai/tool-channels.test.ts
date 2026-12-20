import assert from "node:assert/strict";
import { test } from "node:test";
import { localCreationStatusKey } from "@/hooks/use-local-creation-status";
import { appQueryClient } from "@/lib/query-client";
import { channelOptions } from "@/services/tool-generation/tool-channels";
import { submitToolTask } from "@/services/tool-generation/tool-jobs";

const status = { available: true, connected: true, detail: "", imageModels: ["shared", "prompt"], imageEditModels: ["shared"] };

test("tool catalogs distinguish same-named models, unavailable accounts and reference support", () => {
    const edits = channelOptions("dreamina", "image", { ...status, toolReferences: [{ kind: "image", model: "shared", maxImages: 10, priority: 1 }] });
    const mcp = channelOptions("lovart", "image", status);
    assert.notEqual(edits[0].id, mcp[0].id);
    assert.deepEqual(edits.map(item => item.supportsImageReference), [true, false]);
    assert.equal(mcp[0].supportsImageReference, false);
    assert.deepEqual(channelOptions("libtv", "image", { ...status, connected: false }), []);
    assert.equal(channelOptions("gemini-web", "image", { ...status, geminiImageEdit: true, imageModels: ["Nano Banana 3"], toolReferences: [{ kind: "image", model: "Nano Banana 3", maxImages: 1, priority: 3, layers: true }] })[0].supportsImageLayers, true);
    assert.deepEqual(channelOptions("codex", "video", status), []);
});

test("rejects incompatible tool inputs before uploading or submitting any generation", async () => {
    const key = localCreationStatusKey("lovart");
    appQueryClient.setQueryData(key, status);
    try {
        const model = channelOptions("lovart", "image", status)[0].id;
        await assert.rejects(submitToolTask({ toolId: "edit", mode: "image", prompt: "edit", model, images: [{}] },
            {}, "atelier:edit:abc", async () => assert.fail("unexpected upload")), /不支持参考图/);
    } finally {
        appQueryClient.removeQueries({ queryKey: key });
    }
});
