import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { previewOwner, previewProxy } from "../preview-owner";

test("preview follows owner rotation without reloading and limits delegation to trusted requests", () => {
    const dir = mkdtempSync(join(tmpdir(), "catstv-owner-"));
    const file = join(dir, "owner");
    const host = "localhost:18862";
    const path = "/api/ops/canvas.document.patch";
    const read = (url = path, origin = "http://" + host, remoteAddress = "127.0.0.1") =>
        previewOwner({ method: "POST", url, headers: { host, origin }, socket: { remoteAddress } } as IncomingMessage, file);
    try {
        expect(read()).toBeUndefined();
        writeFileSync(file, "a".repeat(64));
        expect(read()).toBe("a".repeat(64));
        writeFileSync(file, "b".repeat(64));
        expect(read("/api/assistant/ui-session")).toBe("b".repeat(64));
        expect(read()).toBe("b".repeat(64));
        expect(read(path, "http://localhost:18861")).toBeUndefined();
        expect(read(path, undefined, "192.0.2.1")).toBeUndefined();
        expect(read("/api/assistant/status")).toBeUndefined();
        expect(read("/api/ops-other")).toBeUndefined();
        expect(() => previewProxy("https://example.org", file)).toThrow();
    } finally {
        rmSync(dir, { recursive: true });
    }
});

test("MCP management only delegates to exact same-origin preview operations", () => {
    const dir = mkdtempSync(join(tmpdir(), "catstv-mcp-owner-"));
    const file = join(dir, "owner");
    const host = "127.0.0.1:18862";
    const token = "a".repeat(64);
    const read = (method: string, url: string, override = {}) => previewOwner({
        method, url, headers: { host, origin: "http://" + host, "sec-fetch-site": "same-origin", "content-type": "application/json", ...override },
        socket: { remoteAddress: "127.0.0.1" },
    } as IncomingMessage, file);
    try {
        writeFileSync(file, token);
        const clients = "/api/agent-clients";
        const setup = clients + "/integrations";
        expect(read("GET", clients, { origin: undefined })).toBe(token);
        expect(read("GET", clients + "/activity")).toBe(token);
        expect(read("POST", clients)).toBe(token);
        expect(read("POST", setup)).toBe(token);
        expect(read("DELETE", setup + "/workbuddy")).toBe(token);
        expect(read("DELETE", clients + "/client-0123456789abcdef")).toBe(token);
        expect(read("DELETE", setup + "/cursor")).toBeUndefined();
        expect(read("POST", setup + "/../other")).toBeUndefined();
        expect(read("POST", "/api/ops/../agent-clients")).toBeUndefined();
        expect(read("POST", setup, { origin: undefined })).toBeUndefined();
        expect(read("POST", setup, { "content-type": "text/plain" })).toBeUndefined();
        expect(read("POST", setup, { origin: "http://127.0.0.1:38958" })).toBeUndefined();
        expect(read("POST", setup, { "sec-fetch-site": "cross-site" })).toBeUndefined();
        expect(read("GET", clients, { "x-catstv-client": "client" })).toBeUndefined();
    } finally {
        rmSync(dir, { recursive: true });
    }
});
