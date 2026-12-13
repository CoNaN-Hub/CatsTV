import { readFileSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { dirname, join } from "node:path";
import type { ProxyOptions } from "vite";

function sameOriginPreview(req: IncomingMessage) {
    const { host, origin, "sec-fetch-site": site } = req.headers;
    return Boolean(host && /^(localhost|127\.0\.0\.1):18862$/.test(host) &&
        ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress ?? "") &&
        (!site || site === "same-origin") && (!origin || origin === "http://" + host) &&
        (origin || site === "same-origin") && !req.headers["x-beeftv-client"]);
}

function credential(file: string) {
    try {
        const token = readFileSync(file, "utf8").trim();
        return /^[a-f0-9]{64}$/.test(token) ? token : undefined;
    } catch {
        return;
    }
}

function clientManagement(req: IncomingMessage, path: string) {
    if (req.method === "GET") return path === "/api/agent-clients" || path === "/api/agent-clients/activity";
    if (!req.headers.origin) return false;
    if (req.method === "POST") return (path === "/api/agent-clients" || path === "/api/agent-clients/integrations") &&
        req.headers["content-type"]?.split(";")[0].trim().toLowerCase() === "application/json";
    return req.method === "DELETE" &&
        /^\/api\/agent-clients\/(client-[a-f0-9]{16}|integrations\/(workbuddy|codex|antigravity|claude))$/.test(path);
}

// Read on each request so a backend restart rotates credentials without
// exposing either one to the Vite bundle or widening the hosted server API.
export function previewOwner(req: IncomingMessage, file: string): string | undefined {
    if (!sameOriginPreview(req)) return;
    const path = req.url?.split("?")[0] ?? "";
    const issue = path === "/api/assistant/ui-session" && req.method === "POST";
    const ops = /^\/api\/ops(?:\/[a-zA-Z0-9_.-]+)*\/?$/.test(path) && !path.includes("..");
    if (issue || ops || clientManagement(req, path)) return credential(file);
}

export function previewProxy(target: string, file?: string): Partial<ProxyOptions> {
    if (!file) return {};
    if (target !== "http://127.0.0.1:18863") throw new Error("Local preview requires the loopback backend");
    const launch = join(dirname(file), ".preview-launch");
    return {
        changeOrigin: false,
        configure(proxy) {
            proxy.on("proxyReq", (outgoing, incoming) => {
                outgoing.removeHeader("X-Desktop-Token");
                outgoing.removeHeader("X-Beeftv-UI-Bootstrap");
                outgoing.removeHeader("X-Beeftv-Owner");
                if (!sameOriginPreview(incoming)) return;
                const token = credential(launch);
                if (token) outgoing.setHeader("X-Desktop-Token", token);
                const owner = previewOwner(incoming, file);
                if (owner) outgoing.setHeader("X-Beeftv-Owner", owner);
            });
        },
    };
}
