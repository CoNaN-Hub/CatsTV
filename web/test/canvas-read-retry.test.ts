import { afterEach, expect, test } from "bun:test";
import { AxiosError } from "axios";

import { apiClient, getTransportFailureKind } from "@/services/api/request";
import { getCanvasHistoryEntry, getCanvasProjectDocument, listCanvasHistory, restoreCanvasHistory } from "@/services/api/workspace-data";
import { readLocalCanvasProjectFromBackend } from "@/services/local-workspace-hydration";

const originalAdapter = apiClient.defaults.adapter;
afterEach(() => {
    apiClient.defaults.adapter = originalAdapter;
});

test("canvas and history reads retry one response-less timeout with the same signal and scoped timeout", async () => {
    const { signal } = new AbortController();
    const calls: string[] = [];
    apiClient.defaults.adapter = async (config) => {
        expect(config.timeout).toBe(8_000);
        expect(config.signal).toBe(signal);
        calls.push(String(config.url));
        if (calls.length % 2) throw new AxiosError("timeout of 8000ms exceeded", "ECONNABORTED", config);
        const data = { project: { id: "c/1" }, snapshots: [{ id: "v/3" }] };
        return { status: 200, statusText: "OK", headers: {}, config, data: { code: 0, data } };
    };
    expect((await getCanvasProjectDocument("c/1", signal)).project.id).toBe("c/1");
    expect((await listCanvasHistory("c/1", signal)).snapshots[0]?.id).toBe("v/3");
    expect((await getCanvasHistoryEntry("c/1", "v/3", signal)).project.id).toBe("c/1");
    const detail = "/canvas-projects/c%2F1";
    const history = detail + "/history";
    const preview = history + "/v%2F3";
    expect(calls).toEqual([detail, detail, history, history, preview, preview]);
    expect(apiClient.defaults.timeout).toBe(4_000);
});

test("persistent timeouts explain the failing read, retain the cause and never repeat a restore", async () => {
    const methods: string[] = [];
    apiClient.defaults.adapter = async (config) => {
        methods.push(String(config.method));
        throw new AxiosError("timeout", "ETIMEDOUT", config);
    };
    const error = await getCanvasProjectDocument("c1").catch((err) => err);
    expect(error.message).toContain("画布读取超时");
    expect(getTransportFailureKind(error)).toBe("timeout");
    await expect(listCanvasHistory("c1")).rejects.toThrow("历史版本列表读取超时");
    await expect(getCanvasHistoryEntry("c1", "v1")).rejects.toThrow("历史版本读取超时");
    await expect(restoreCanvasHistory("c1", "v1", 2)).rejects.toThrow();
    expect(methods).toEqual(["get", "get", "get", "get", "get", "get", "post"]);
});

test("a reset loopback connection recovers on the next read without user action", async () => {
    let attempts = 0;
    const project = { id: "c1", nodes: [], connections: [] };
    apiClient.defaults.adapter = async config => {
        if (++attempts === 1) throw new AxiosError("Network Error", "ERR_NETWORK", config);
        return { status: 200, statusText: "OK", headers: {}, config, data: { code: 0, data: { project } } };
    };
    expect(await getCanvasProjectDocument("c1")).toEqual({ project });
    expect(attempts).toBe(2);
});

test("cancellation and business failures are final, offline errors stop after one retry", async () => {
    const controller = new AbortController();
    const calls: string[] = [];
    apiClient.defaults.adapter = async (config) => {
        calls.push(String(config.url));
        if (config.signal) {
            controller.abort();
            throw new AxiosError("timeout", "ECONNABORTED", config);
        }
        if (config.url?.endsWith("offline")) throw new AxiosError("Network Error", "ERR_NETWORK", config);
        return { status: 200, statusText: "OK", headers: {}, config, data: { code: 404, msg: "画布不存在" } };
    };
    await expect(getCanvasProjectDocument("old", controller.signal)).rejects.toMatchObject({ name: "AbortError" });
    await expect(getCanvasProjectDocument("old", controller.signal)).rejects.toMatchObject({ name: "AbortError" });
    await expect(getCanvasProjectDocument("missing")).rejects.toMatchObject({ code: 404, message: "画布不存在" });
    await expect(getCanvasProjectDocument("offline")).rejects.toThrow("暂时无法连接本地服务");
    expect(calls).toEqual(["/canvas-projects/old", "/canvas-projects/missing", "/canvas-projects/offline", "/canvas-projects/offline"]);
});

test("a partial document, summary or another canvas is never normalized as the requested full document", async () => {
    const graph = { nodes: [], connections: [] };
    for (const project of [{ id: "other", ...graph }, { id: "c1", summaryOnly: true, ...graph }, { id: "c1" }]) {
        apiClient.defaults.adapter = async (config) => ({
            status: 200, statusText: "OK", headers: {}, config, data: { code: 0, data: { project } },
        });
        await expect(readLocalCanvasProjectFromBackend("c1")).rejects.toThrow("画布读取失败");
    }
});
