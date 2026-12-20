import { execFile } from "node:child_process";
import { access, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const script = fileURLToPath(new URL("../backend/internal/imagetools/process.py", import.meta.url));
const maxBytes = 36 * 1024 * 1024;
let busy = false;

export async function serveAtelierImageEdit(req, res, hostOrigin, runtime, staged) {
    const error = (status, reason) => res.writeHead(status, { "Content-Type": "text/plain; charset=utf-8" }).end(reason);
    if (req.method !== "POST" || !hostOrigin || req.headers.origin !== hostOrigin) return error(403, "来源无效。");
    res.setHeader("Access-Control-Allow-Origin", hostOrigin);
    res.setHeader("Cache-Control", "no-store");
    if (!runtime || !staged) return error(503, "未配置本地图片工具。");
    if (busy) return error(429, "本地模型正在处理另一张图，请稍后重试。");
    const controller = new AbortController();
    res.once("close", () => { if (!res.writableEnded) controller.abort(); });
    let dir;
    busy = true;
    try {
        const type = req.headers["content-type"];
        if (!type?.startsWith("multipart/form-data; boundary=")) return error(400, "图片请求格式无效。");
        const chunks = [];
        let length = 0;
        for await (const chunk of req) {
            length += chunk.length;
            if (length > maxBytes + 128 * 1024) return error(413, "原图不能超过 36 MiB。");
            chunks.push(chunk);
        }
        const request = await new Response(Buffer.concat(chunks), { headers: { "Content-Type": type } }).formData();
        const source = request.get("image");
        const options = request.get("options");
        if (!(source instanceof Blob) || !source.size || source.size > maxBytes ||
            typeof options !== "string" || options.length > 120000) return error(400, "请检查图片和标记。");
        const python = resolve(runtime, "mflux-venv/bin/python");
        try { await access(python); } catch { return error(503, "本地图片推理环境尚未安装。"); }
        dir = await mkdtemp(join(tmpdir(), "catstv-edit-"));
        await writeFile(join(dir, "source"), new Uint8Array(await source.arrayBuffer()));
        await writeFile(join(dir, "options.json"), options);
        await run(python, [script, resolve(runtime), resolve(staged, "models/imgly-1.7.0")], {
            cwd: dir, timeout: 300000, maxBuffer: 512 * 1024, signal: controller.signal,
            env: { PATH: process.env.PATH, HOME: process.env.HOME, HF_HUB_OFFLINE: "1", HF_HUB_DISABLE_TELEMETRY: "1",
                PYTHONPATH: resolve(runtime, "image-tools-libs"), MPLCONFIGDIR: join(dir, "mpl") },
        });
        const result = JSON.parse(await readFile(join(dir, "result.json"), "utf8"));
        const body = new FormData();
        if (result.points) body.set("points", JSON.stringify(result.points));
        const ext = result.gif ? "gif" : "png";
        for (let i = 0; i < result.count; i++) {
            const bytes = await readFile(join(dir, i + "." + ext));
            body.append("images", new Blob([bytes], { type: "image/" + ext }), i + "." + ext);
        }
        const reply = new Response(body);
        const data = Buffer.from(await reply.arrayBuffer());
        res.writeHead(200, { "Content-Type": reply.headers.get("content-type"), "Content-Length": data.length }).end(data);
    } catch (err) {
        if (res.destroyed) return;
        let reason;
        if (dir) {
            try { reason = JSON.parse(await readFile(join(dir, "error.json"), "utf8")); }
            catch { /* Never return subprocess output, paths or user prompts. */ }
        }
        error(422, reason || (err.killed ? "本地推理超时。" : "本地图片推理失败，请检查源图、模型权重和运行环境。"));
    } finally {
        busy = false;
        if (dir) await rm(dir, { recursive: true, force: true });
    }
}
