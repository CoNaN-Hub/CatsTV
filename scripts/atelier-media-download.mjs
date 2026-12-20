import { execFile } from "node:child_process";
import { createReadStream } from "node:fs";
import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";

const run = promisify(execFile);
const binary = process.env.CATSTV_ATELIER_YTDLP || "yt-dlp";
const python = process.env.CATSTV_ATELIER_YTDLP_PYTHON;
const sourceHosts = ["youtube.com", "youtu.be", "bilibili.com", "b23.tv", "douyin.com", "tiktok.com", "vimeo.com", "xiaohongshu.com", "xhslink.com", "kuaishou.com", "weibo.com", "reddit.com", "instagram.com", "x.com", "twitter.com"];
const flags = ["--ignore-config", "--no-plugin-dirs", "--no-playlist", "--no-warnings", "--no-cookies", "--no-cookies-from-browser", "--socket-timeout", "15"];
const types = { mp4: "video/mp4", webm: "video/webm", mkv: "video/x-matroska", mov: "video/quicktime", m4a: "audio/mp4", mp3: "audio/mpeg", opus: "audio/opus", ogg: "audio/ogg", wav: "audio/wav" };

export function parseMediaSource(raw) {
    const address = typeof raw === "string" ? raw.match(/https?:\/\/[^\s<>"'，。]+/iu)?.[0] : undefined;
    if (!address || address.length > 4000) throw new Error("请输入公开的媒体链接。");
    const url = new URL(address);
    const supported = sourceHosts.some((host) => url.hostname === host || url.hostname.endsWith(`.${host}`));
    if (!supported || url.username || url.password || url.port) throw new Error("该链接暂不在支持的平台范围。");
    url.hash = "";
    return url;
}

export function listMediaFormats(info) {
    const formats = (Array.isArray(info.formats) ? info.formats : [info]).filter((format) =>
        /^[\w.-]{1,64}$/u.test(format.format_id ?? "") && (types[format.ext] || format.vcodec !== "none"));
    const video = formats.filter((format) => format.vcodec !== "none");
    const audio = formats.filter((format) => format.vcodec === "none" && format.acodec !== "none");
    return [
        ...video.reverse().map((format) => ({ ...format, label: format.height ? `${format.height}p` : format.format_note || format.ext })),
        ...audio.reverse().map((format) => ({ ...format, label: `音频 · ${format.abr ? `${Math.round(format.abr)} kbps` : format.ext}` })),
    ].slice(0, 150).map((format) => ({
        id: format.format_id, quality: format.label, label: `${format.label} · ${String(format.ext || "").toUpperCase()}`,
        filesize: format.filesize ?? format.filesize_approx, width: format.width, height: format.height,
    }));
}

const active = new Map();
const parsed = new Map();
let healthCheck;

function json(response, value, status = 200) {
    response.writeHead(status, { "Content-Type": "application/json; charset=utf-8" }).end(JSON.stringify(value));
}

function runDownloader(args, options) {
    return run(python || binary, [...(python ? [binary] : []), ...flags, ...args], { encoding: "utf8", maxBuffer: 6 * 1024 * 1024, ...options });
}

function downloaderHealth() {
    if (healthCheck && Date.now() - healthCheck.startedAt < 30_000) return healthCheck.result;
    const result = Promise.all([
        runDownloader(["--version"], { timeout: 40_000 }),
        run("ffmpeg", ["-version"], { timeout: 6000 }).then(() => true, () => false),
    ]).then(([{ stdout }, ffmpeg]) => ({ ready: true, message: "媒体下载已就绪。", version: stdout.trim(), ffmpeg }),
        () => ({ ready: false, message: "当前运行环境未找到可执行的 yt-dlp。", version: null, ffmpeg: false }));
    healthCheck = { startedAt: Date.now(), result };
    return result;
}

export async function serveAtelierMedia(request, response, runtimeOrigin) {
    if (request.method !== "POST" || request.headers.origin !== runtimeOrigin || !request.headers["content-type"]?.startsWith("application/json")) {
        json(response, { error: "来源无效。" }, 403);
        return;
    }
    let controller;
    let key;
    try {
        let input = "";
        for await (const bytes of request) {
            input += bytes;
            if (input.length > 12_000) { json(response, { error: "链接过长。" }, 413); return; }
        }
        const { operation, raw, requestId, formatId } = JSON.parse(input);
        if (operation === "health") return json(response, await downloaderHealth());
        if ((typeof requestId !== "string") || !/^[a-f0-9-]{36}$/iu.test(requestId)) throw new Error("无效的操作请求。");
        if (operation === "cancel") {
            active.get(requestId)?.abort();
            return json(response, {});
        }
        if (active.has(requestId)) throw new Error("这项操作正在进行中。");
        const source = parseMediaSource(raw);
        key = requestId;
        controller = new AbortController();
        active.set(key, controller);
        response.once("close", () => { if (!response.writableEnded) controller.abort(); });
        if (operation === "parse") {
            const { stdout } = await runDownloader(["--dump-single-json", "--skip-download", "--", source.href], { signal: controller.signal, timeout: 45_000 });
            const info = JSON.parse(stdout);
            if (info.is_live || info._type === "playlist") throw new Error("请选择可下载的单个媒体，而不是直播或列表。");
            const formats = listMediaFormats(info);
            if (!formats.length) throw new Error("这个链接没有可用的下载格式。");
            if (parsed.size >= 24) parsed.delete(parsed.keys().next().value);
            parsed.set(source.href, { title: info.title, formats: new Set(formats.map((format) => format.id)), duration: info.duration });
            return json(response, { url: source.href, title: info.title, duration: info.duration, host: source.hostname, formats });
        }
        if (operation !== "download" || typeof formatId !== "string" || !parsed.get(source.href)?.formats.has(formatId)) {
            throw new Error("请重新解析链接并选择可用格式。");
        }
        const directory = await mkdtemp(join(tmpdir(), "catstv-atelier-media-"));
        try {
            await runDownloader(["--format", `${formatId}+bestaudio/${formatId}`, "--merge-output-format", "mp4/webm/mkv", "--max-filesize", "2G", "--output", "media.%(ext)s", "--", source.href], {
                cwd: directory, signal: controller.signal, timeout: 8 * 60_000,
            });
            const name = (await readdir(directory)).find((entry) => /^media\.[a-z0-9]+$/i.test(entry) && types[entry.split(".").pop()]);
            if (!name) throw new Error("下载结束但未生成可播放的文件。");
            const extension = name.split(".").pop();
            const file = join(directory, name);
            const { size } = await stat(file);
            const title = String(parsed.get(source.href)?.title || "媒体下载").slice(0, 120);
            response.writeHead(200, { "Content-Type": types[extension], "Content-Length": size, "X-CatsTV-Title": encodeURIComponent(title), "X-CatsTV-Extension": extension });
            await pipeline(createReadStream(file), response, { signal: controller.signal });
        } finally { await rm(directory, { recursive: true, force: true }); }
    } catch (error) {
        if (response.headersSent || response.destroyed) { response.destroy(); return; }
        const message = error?.name === "AbortError" ? "操作已取消。" : error?.code === "ENOENT" ? "未找到 yt-dlp。"
            : error?.stderr ? "该平台暂未返回可用的公开媒体，请检查链接和访问权限。" : error?.message || "媒体操作失败。";
        json(response, { error: message }, 422);
    } finally {
        if (key) active.delete(key);
    }
}
