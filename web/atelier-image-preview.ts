import { serveJianyingDraft } from "../scripts/atelier-jianying.mjs";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import type { Plugin } from "vite";
import { serveAtelierImageEdit } from "../scripts/atelier-image-edit.mjs";

// The local preview can share Atelier's staged models without starting a second server.
// Never expose the inference runner through a LAN-facing development server.
export function atelierImagePreview(root: string): Plugin {
    const runtime = process.env.CATSTV_ATELIER_CREATIVE_DIR || resolve(root, "../../.local/atelier-tools");
    const staged = process.env.CATSTV_ATELIER_STAGED_DIR || resolve(runtime, "renderer-reviewed");
    return {
        name: "atelier-image-preview",
        apply: "serve",
        configureServer(server) {
            if (!existsSync(runtime)) return;
            server.middlewares.use("/atelier-tools", (req, res, next) => {
                if (req.url !== "/image-edit" && req.url !== "/jianying-draft") return next();
                const host = req.headers.host;
                if (!host || !/^(localhost|127\.0\.0\.1):\d+$/.test(host) || !["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress || "")) {
                    res.writeHead(403).end();
                    return;
                }
                if (req.url === "/jianying-draft") return serveJianyingDraft(req, res, "http://" + host, runtime);
                return serveAtelierImageEdit(req, res, "http://" + host, runtime, staged);
            });
        },
    };
}
