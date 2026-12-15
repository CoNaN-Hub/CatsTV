import { serveJianyingDraft } from "./atelier-jianying.mjs";
import { serveAtelierImageEdit } from "./atelier-image-edit.mjs";
import { createReadStream } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, extname, resolve, sep } from "node:path";
import { serveAtelierMedia } from "./atelier-media-download.mjs";
import { serveAtelierFileConvert } from "./atelier-file-convert.mjs";
import { createTerrainResourceHost, terrainMountPath } from "./atelier-terrain-resources.mjs";
import { serveAtelierUpscale } from "./atelier-upscale.mjs";

const [runtimeDirectory, hostPage, portValue = "38943"] = process.argv.slice(2);
const port = Number(portValue);
if (!runtimeDirectory || !hostPage || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("Usage: node scripts/serve-atelier-tools.mjs <staged-runtime> <CatsTV origin> [port]");
}
const root = await realpath(runtimeDirectory);
const host = new URL(hostPage);
if (host.origin !== hostPage || !/^https?:$/.test(host.protocol)) throw new Error("Expected the exact CatsTV origin.");
const mountPath = "/atelier-tools/";
const runtimeOrigin = `http://127.0.0.1:${port}`;
// Vite's loopback preview can be opened under either name. Trust only its exact scheme and port.
const hostOrigins = [host.origin];
if (host.hostname === "127.0.0.1" || host.hostname === "localhost") {
    const alias = new URL(host.origin);
    alias.hostname = host.hostname === "localhost" ? "127.0.0.1" : "localhost";
    hostOrigins.push(alias.origin);
}
if (hostOrigins.includes(runtimeOrigin)) throw new Error("The tool runtime and CatsTV require separate origins.");
const serveTerrainResource = await createTerrainResourceHost(root);
const mimeTypes = {
    ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css",
    ".json": "application/json", ".svg": "image/svg+xml", ".jpeg": "image/jpeg", ".jpg": "image/jpeg",
    ".png": "image/png", ".webp": "image/webp", ".gif": "image/gif", ".wasm": "application/wasm",
    ".woff": "font/woff", ".woff2": "font/woff2", ".glb": "model/gltf-binary", ".tres": "text/plain",
};
const contentPolicy = (effectAssets, allowWorkerCodeGeneration) => [
    "default-src 'none'", `script-src 'self' blob: 'wasm-unsafe-eval'${allowWorkerCodeGeneration ? " 'unsafe-eval'" : ""}`, "worker-src 'self' blob:",
    "style-src 'self' 'unsafe-inline'", `img-src 'self' data: blob:${effectAssets}`, "font-src 'self' data: blob:",
    `media-src 'self' data: blob:${effectAssets}`, `connect-src 'self' data: blob:${effectAssets}`, "frame-src 'self'",
    `frame-ancestors 'self' ${hostOrigins.join(" ")}`, "base-uri 'none'", "form-action 'none'", "object-src 'none'",
].join("; ");

const server = createServer(async (request, response) => {
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.setHeader("Referrer-Policy", "same-origin");
    const url = new URL(request.url, runtimeOrigin);
    const effectAssets = url.pathname === `${mountPath}index.html` && url.searchParams.get("tool") === "effect-library" ? " https://frameronin.com/effects/" : "";
    // The pinned ndarray optimizer compiles its kernel inside this worker only.
    const allowWorkerCodeGeneration = url.pathname === `${mountPath}runtime/assets/hd2dOptimize.worker-BzmHR9mD.js`;
    response.setHeader("Content-Security-Policy", contentPolicy(effectAssets, allowWorkerCodeGeneration));
    if (request.url === `${mountPath}local-media`) {
        await serveAtelierMedia(request, response, runtimeOrigin);
        return;
    }
    if (request.url === `${mountPath}file-convert`) {
        await serveAtelierFileConvert(request, response, runtimeOrigin);
        return;
    }
    if (request.url === `${mountPath}image-edit` || request.url === `${mountPath}jianying-draft`) {
        const pin = process.env.CATSTV_ATELIER_REALESRGAN_DIR;
        const runtime = process.env.CATSTV_ATELIER_CREATIVE_DIR || (pin && dirname(pin));
        const origin = hostOrigins.find(value => value === request.headers.origin);
        response.setHeader("Vary", "Origin");
        if (request.url === `${mountPath}jianying-draft`) await serveJianyingDraft(request, response, origin, runtime);
        else await serveAtelierImageEdit(request, response, origin, runtime, root);
        return;
    }
    if (request.url === `${mountPath}image-upscale`) {
        await serveAtelierUpscale(request, response, runtimeOrigin);
        return;
    }
    if (request.method !== "GET" && request.method !== "HEAD") {
        response.writeHead(405, { Allow: "GET, HEAD" }).end();
        return;
    }
    try {
        if (serveTerrainResource && url.pathname.startsWith(terrainMountPath)) {
            await serveTerrainResource(request, response, url);
            return;
        }
        const pathname = decodeURIComponent(url.pathname);
        if (!pathname.startsWith(mountPath) || pathname.split("/").some((part) => part.startsWith("."))) { response.writeHead(404).end(); return; }
        const relative = pathname.slice(mountPath.length) || "index.html";
        const path = await realpath(resolve(root, relative));
        const file = await stat(path);
        if (!path.startsWith(root + sep) || !file.isFile()) { response.writeHead(404).end(); return; }
        const type = mimeTypes[extname(path).toLowerCase()] || "application/octet-stream";
        response.writeHead(200, { "Content-Type": type, "Content-Length": file.size });
        if (request.method === "HEAD") response.end();
        else createReadStream(path).on("error", () => response.destroy()).pipe(response);
    } catch {
        if (!response.headersSent) response.writeHead(404).end();
        else response.destroy();
    }
});

server.listen(port, "127.0.0.1", () => {
    process.stdout.write(`Atelier tools listening at http://127.0.0.1:${port}${mountPath}index.html\n`);
});
