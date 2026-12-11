import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { extname, join } from "node:path";

const commit = "19be21b72e210851a822cd2b5725b40744206cc0";
const upstream = `https://raw.githubusercontent.com/ZyFou/ProceduralTerrains/${commit}/public/`;
export const terrainMountPath = `/atelier-tools/terrain-resources/${commit}/`;
const types = { ".cur": "application/octet-stream", ".json": "application/json", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".svg": "image/svg+xml" };

function matches(bytes, entry) {
    return bytes.length === entry.size && createHash("sha256").update(bytes).digest("hex") === entry.sha256;
}

export async function createTerrainResourceHost(root) {
    const manifest = await readFile(join(root, "terrain-manifest.json"), "utf8").then(JSON.parse, () => null);
    if (!manifest || manifest.commit !== commit || manifest.source !== upstream || !manifest.files) return null;
    const directory = join(root, ".terrain-cache");
    await mkdir(directory, { recursive: true });
    const active = new Map();

    async function load(path, entry) {
        const file = join(directory, entry.sha256);
        const local = await readFile(file).catch(() => null);
        if (local && matches(local, entry)) return local;
        const address = new URL(path.split("/").map(encodeURIComponent).join("/"), upstream);
        const response = await fetch(address, { redirect: "error", signal: AbortSignal.timeout(30_000) });
        if (!response.ok || Number(response.headers.get("content-length")) > entry.size) throw new Error("Terrain resource unavailable");
        const reader = response.body?.getReader();
        if (!reader) throw new Error("Terrain resource has no response body");
        const bytes = Buffer.alloc(entry.size);
        let cursor = 0;
        let chunk = await reader.read();
        while (!chunk.done) {
            if (cursor + chunk.value.length > bytes.length) { await reader.cancel(); throw new Error("Unexpected terrain resource size"); }
            bytes.set(chunk.value, cursor);
            cursor += chunk.value.length;
            chunk = await reader.read();
        }
        if (cursor !== bytes.length || !matches(bytes, entry)) throw new Error("Terrain resource failed validation");
        await writeFile(file, bytes);
        return bytes;
    }

    return async (request, response, url) => {
        const path = decodeURIComponent(url.pathname.slice(terrainMountPath.length));
        const entry = manifest.files[path];
        if (!entry || !/^[a-f0-9]{64}$/u.test(entry.sha256) || !Number.isInteger(entry.size) || entry.size < 1 || entry.size > 32 * 1024 * 1024
            || path.split("/").some((part) => part === "." || part === ".." || !part)) {
            response.writeHead(404).end();
            return;
        }
        try {
            let pending = active.get(entry.sha256);
            if (!pending) { pending = load(path, entry); active.set(entry.sha256, pending); }
            const bytes = await pending;
            response.writeHead(200, { "Content-Type": types[extname(path)] || "application/octet-stream", "Content-Length": bytes.length, "Cache-Control": "public,max-age=31536000,immutable" });
            response.end(request.method === "HEAD" ? undefined : bytes);
        } catch { response.writeHead(502).end(); }
        finally { active.delete(entry.sha256); }
    };
}
