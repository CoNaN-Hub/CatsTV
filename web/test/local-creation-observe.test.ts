import { afterEach, expect, test } from "bun:test";
import { browserCreationCatalogDetail, geminiFlowShotExplorer } from "@/lib/creation-channels";
import { localCreationStatusKey } from "@/hooks/use-local-creation-status";
import { appQueryClient } from "@/lib/query-client";
import { expansionFrame } from "@/lib/canvas/image-edit";
import { recoverShots } from "@/pages/canvas/shot-history";
import { readToolTask, submitToolTask, toolTaskId } from "@/services/tool-generation/tool-jobs";
import { resetAgentUiSession } from "@/services/api/agent-ui-session";
import { canReadLocalReceipt, canRecoverLocalCreation, localCreationReadDelay, submitLocalCreation, type LocalCreationJob } from "@/services/api/local-creation";
import { apiClient } from "@/services/api/request";
import { generateEdit } from "@/services/canvas-image-edit";
import { CanvasNodeType } from "@/types/canvas";

const adapter = apiClient.defaults.adapter;
afterEach(() => {
    apiClient.defaults.adapter = adapter;
    resetAgentUiSession();
});

test("tool video progress respects the receipt deadline and subscribes to the original lookup", async () => {
    const id = await toolTaskId("shot-test", "video-request");
    const localId = id.split(":")[2];
    const calls: string[] = [];
    const due = Date.now() + 400;
    let retrieved = 0;
    apiClient.defaults.adapter = async config => {
        let data: unknown;
        if (config.url === "/assistant/ui-session") data = { token: "fixture", expiresAt: new Date(Date.now() + 120000).toISOString() };
        else {
            const job = { id: localId, kind: "video", provider: "dreamina", providerJobId: "original" };
            calls.push(config.method + " " + config.url);
            if (config.method === "post") {
                retrieved = Date.now();
                data = { ...job, state: "running" };
            } else data = retrieved ? { ...job, state: "completed", resourceId: "saved" } : { ...job, state: "pending", nextQueryAt: due };
        }
        return { status: 200, statusText: "OK", data: { code: 0, data }, headers: {}, config };
    };
    expect((await readToolTask(id)).task.status).toBe("running");
    expect(calls).toHaveLength(1);
    expect((await readToolTask(id, undefined, true)).task.status).toBe("succeeded");
    expect(retrieved).toBeGreaterThanOrEqual(due);
    expect(calls.filter(call => call.startsWith("post"))).toEqual(["post /assistant/local-creation/tools/shot-test/jobs/" + localId + "/retrieve?canvasId="]);
    expect(calls.at(-1)).toEndWith("canvasId=&wait=change");
});

test("due receipts are read once by their owner without tight polling by passive readers", () => {
    const job: LocalCreationJob = { id: "job", provider: "lovart", kind: "video", state: "pending", providerJobId: "saved", nextQueryAt: Date.now() - 500 };
    expect(canReadLocalReceipt(job)).toBe(true);
    expect(localCreationReadDelay(job)).toBeGreaterThanOrEqual(1000);
    expect(canReadLocalReceipt({ ...job, confirmationCredits: 0 })).toBe(false);
    expect(canReadLocalReceipt({ ...job, state: "awaiting_confirmation" })).toBe(false);
    expect(canReadLocalReceipt({ ...job, nextQueryAt: Date.now() + 5000 })).toBe(false);
    expect(localCreationReadDelay({ ...job, nextQueryAt: Date.now() + 5000 })).toBeGreaterThan(4900);
    const active = { ...job, state: "running" as const };
    expect(localCreationReadDelay(active, Date.now())).toBeGreaterThan(1400);
    expect(localCreationReadDelay(active, Date.now() - 2000)).toBeLessThan(200);
});

for (const mode of ["image-edit", "recover-angles"]) {
    test(mode + " observes the existing local run without resubmitting after the first response", async () => {
        const shots = mode === "recover-angles";
        const calls: string[] = [];
        let jobId = "pending";
        apiClient.defaults.adapter = async config => {
            let data: unknown;
            if (config.url === "/assistant/ui-session") {
                data = { token: "fixture", expiresAt: new Date(Date.now() + 120000).toISOString() };
            } else {
                calls.push(config.method + " " + config.url);
                if (config.method === "post") {
                    const request = JSON.parse(config.data);
                    expect(request).toMatchObject({ canvasId: "canvas", originalJobId: "original", existingMedia: true });
                    jobId = request.id;
                }
                const job = { id: jobId, kind: "image", provider: shots ? "gemini-web" : "codex",
                    settings: { referenceNodeId: "origin", imageEdit: "layers", model: geminiFlowShotExplorer } };
                if (shots && calls.length === 1) {
                    data = { ...job, id: "original", state: "completed", resourceId: "saved", prompt: "树林" };
                } else if (calls.length === (shots ? 2 : 1)) data = { ...job, state: "running" };
                else data = { ...job, state: "failed", detail: "渠道未返回图片" };
            }
            return { status: 200, statusText: "OK", data: { code: 0, data }, headers: {}, config };
        };
        const task = shots ? recoverShots("canvas", "original") : generateEdit("canvas",
            { id: "origin", type: CanvasNodeType.Image, title: "树林", position: { x: 0, y: 0 }, width: 320, height: 180 },
            { ...expansionFrame(1280, 720), action: "layers", engine: "codex", limit: 3, marks: [], prompt: "", resolution: 768 },
            () => {}, new AbortController().signal, jobId, true);
        await expect(task).rejects.toThrow("渠道未返回图片");
        expect(calls.filter(call => call.startsWith("post"))).toHaveLength(shots ? 1 : 0);
        expect(calls.at(-1)).toBe("get /assistant/local-creation/jobs/" + jobId + "?canvasId=canvas&wait=change");
    });
}

test("imported request fields cannot redirect a browser node to a different canvas, provider or job", async () => {
    const calls: unknown[] = [];
    apiClient.defaults.adapter = async config => {
        const data = config.url === "/assistant/ui-session"
            ? { token: "fixture", expiresAt: new Date(Date.now() + 120000).toISOString() }
            : { ...JSON.parse(config.data), state: "running" };
        if (data.state) calls.push(data);
        return { status: 200, statusText: "OK", data: { code: 0, data }, headers: {}, config };
    };
    const stale = { id: "old", canvasId: "B", provider: "gemini-web", prompt: "音乐", kind: "audio" as const };
    const job = await submitLocalCreation("A2", "google-flow", "fresh", stale);
    expect(calls).toEqual([{ canvasId: "A2", provider: "google-flow", id: "fresh", kind: "audio", prompt: "音乐", state: "running" }]);
    expect(canRecoverLocalCreation({ ...job, state: "interrupted", canRetryMedia: true })).toBe(true);
    expect(canRecoverLocalCreation({ ...job, state: "interrupted" })).toBe(false);
    expect(canRecoverLocalCreation({ ...job, state: "completed", canRetryMedia: true })).toBe(false);
});

test("a Flow tool submits, observes and retrieves only its original canvas receipt, once", async () => {
    const key = localCreationStatusKey("google-flow");
    appQueryClient.setQueryData(key, { connected: true, imageModels: ["sample"] });
    const options = { projectId: "A2", toolId: "outpaint" };
    const request = { toolId: "outpaint", mode: "image" as const, prompt: "云", model: "tool-local:google-flow:image:sample" };
    const calls: string[] = [];
    let provider = "google-flow";
    let retrieved = false;
    apiClient.defaults.adapter = async config => {
        const [id, action] = config.url!.split("/jobs/").at(-1)!.split("?")[0].split("/");
        if (config.url!.includes("/jobs/")) calls.push(config.method + " " + config.url);
        if (action === "retrieve") retrieved = true;
        const data = config.url === "/assistant/ui-session"
            ? { token: "fixture", expiresAt: new Date(Date.now() + 120000).toISOString() }
            : { id, kind: "image", provider: retrieved ? provider : "google-flow", state: "interrupted", canRetryMedia: true };
        return { status: 200, statusText: "OK", data: { code: 0, data }, headers: {}, config };
    };
    try {
        const task = await submitToolTask(request, options, "atelier:outpaint:op", async () => "unused");
        const path = "/assistant/local-creation/tools/outpaint/jobs/" + task.id.split(":")[2];
        expect((await readToolTask(task.id, options)).task.canRecover).toBe(true);
        expect(calls).toEqual(["post " + path + "?canvasId=A2", "get " + path + "?canvasId=A2"]);
        await readToolTask(task.id, options, true);
        expect(calls.slice(2)).toEqual(["get " + path + "?canvasId=A2", "post " + path + "/retrieve?canvasId=A2"]);
        retrieved = false;
        provider = "gemini-web";
        await expect(readToolTask(task.id, options, true)).rejects.toThrow("不一致");
    } finally {
        appQueryClient.removeQueries({ queryKey: key });
    }
});

test("an outdated bridge reports the update requirement for music as well as Gemini", () => {
    const old = { available: true, connected: false, browserUpgradeRequired: true, detail: "重新加载扩展" };
    expect(browserCreationCatalogDetail("google-flow", "audio", old)).toEqual(old.detail);
    expect(browserCreationCatalogDetail("gemini-web", "text", old)).toEqual(old.detail);
});
