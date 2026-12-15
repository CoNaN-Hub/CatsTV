import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, extname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const runtimePython = join(homedir(), ".cache/codex-runtimes/codex-primary-runtime/dependencies/python/bin/python3");
const python = process.env.CATSTV_ATELIER_PYTHON || (existsSync(runtimePython) ? runtimePython : "python3");
const pythonConverter = fileURLToPath(new URL("./atelier-file-convert.py", import.meta.url));
const ffmpeg = process.env.CATSTV_ATELIER_FFMPEG || "ffmpeg";
const soffice = process.env.CATSTV_ATELIER_SOFFICE || "soffice";
const bsdtar = process.env.CATSTV_ATELIER_BSDTAR || "bsdtar";
const sips = "sips";
const maxBytes = 120 * 1024 * 1024;
const maxFiles = 40;
const imageInputs = new Set(["jpg", "png", "webp", "bmp", "tiff", "ico", "heic", "heif", "gif"]);
const imageOutputs = new Set(["jpg", "png", "webp", "bmp", "tiff", "ico", "pdf"]);
const tableInputs = new Set(["xlsx", "csv", "tsv"]);
const tableOutputs = new Set(["xlsx", "csv", "tsv"]);
const documentInputs = new Set(["doc", "docx", "xls", "xlsx", "csv", "tsv", "ppt", "pptx"]);
const archiveInputs = new Set(["zip", "tar", "tgz", "7z", "rar"]);
const inputDemuxers = {
    mp4: "mov", mov: "mov", webm: "matroska", mkv: "matroska", avi: "avi",
    mp3: "mp3", wav: "wav", flac: "flac", m4a: "mov", aac: "aac", ogg: "ogg",
};
const audioCodecs = {
    mp3: ["-c:a", "libmp3lame"], wav: ["-c:a", "pcm_s16le"], flac: ["-c:a", "flac"],
    m4a: ["-c:a", "aac"], ogg: ["-c:a", "libvorbis"],
};
const videoOutputs = new Set(["mp4", "webm", "gif"]);
const mime = {
    jpg: "image/jpeg", png: "image/png", webp: "image/webp", bmp: "image/bmp", tiff: "image/tiff",
    ico: "image/x-icon", gif: "image/gif", pdf: "application/pdf", txt: "text/plain", csv: "text/csv",
    tsv: "text/tab-separated-values", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", mp4: "video/mp4", webm: "video/webm",
    wav: "audio/wav", mp3: "audio/mpeg", flac: "audio/flac", m4a: "audio/mp4", ogg: "audio/ogg",
    zip: "application/zip", "7z": "application/x-7z-compressed",
};
const allOperations = new Set(["convert", "merge-pdf", "split-pdf", "extract-pdf", "compress-pdf"]);
let concurrent = 0;

function json(response, value, status = 200) {
    response.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }).end(JSON.stringify(value));
}

function normalizeInteger(value, defaultValue, min, max) {
    if (value === undefined || value === "") return defaultValue;
    const number = Number(value);
    if (!Number.isInteger(number) || number < min || number > max) throw new Error("转换参数超出支持范围。");
    return number;
}

function basenameStem(name) {
    return basename(name.replace(/\\/g, "/"), extname(name)).replace(/[^\p{L}\p{N}_.-]+/gu, "_").slice(0, 88) || "转换文件";
}

function sourceExtension(name) {
    const extension = extname(name).slice(1).toLowerCase();
    return ({ jpeg: "jpg", tif: "tiff" })[extension] || extension;
}

function validateConversion(raw, inputs) {
    const { operation, target } = raw;
    if (!allOperations.has(operation) || typeof target !== "string" || !/^[a-z0-9]{2,12}$/.test(target)) {
        throw new Error("未知文件转换操作。");
    }
    if (!inputs.length || (operation !== "merge-pdf" && inputs.length !== 1)) throw new Error("文件数量与转换方式不匹配。");
    const formats = inputs.map(file => sourceExtension(file.name));
    const format = formats[0];
    const pages = raw.pages ?? "";
    if (typeof pages !== "string" || pages.length > 500) throw new Error("页码范围过长。");
    const settings = {
        operation, target, pages,
        compression: ["Screen", "Ebook", "Print"].includes(raw.compression) ? raw.compression : "Ebook",
        width: normalizeInteger(raw.width, 0, 0, 16384),
        quality: normalizeInteger(raw.quality, 90, 1, 100),
        dpi: normalizeInteger(raw.dpi, 150, 36, 600),
        maxHeight: normalizeInteger(raw.maxHeight, 0, 0, 2160),
        audioBitrate: normalizeInteger(raw.audioBitrate, 192, 32, 512),
        mediaQuality: ["Balanced", "High", "Economy"].includes(raw.mediaQuality) ? raw.mediaQuality : "Balanced",
    };
    if (operation === "merge-pdf") {
        if (formats.every(extension => imageInputs.has(extension))) return { ...settings, kind: "image", target: "pdf" };
        if (formats.every(extension => extension === "pdf")) return { ...settings, kind: "pdf", target: "pdf" };
        throw new Error("请选择全为图片或全为 PDF 的文件合并。");
    }
    if (format === "pdf" && (operation !== "convert" || ["pdf", "jpg", "png", "txt", "docx"].includes(target))) return { ...settings, kind: "pdf" };
    if (operation !== "convert") throw new Error("此选项仅适用于 PDF。");
    if (imageInputs.has(format) && imageOutputs.has(target)) return { ...settings, kind: "image" };
    if (Object.hasOwn(inputDemuxers, format) && (Object.hasOwn(audioCodecs, target) || videoOutputs.has(target))) {
        return { ...settings, kind: "media", inputFormat: format };
    }
    if (tableInputs.has(format) && tableOutputs.has(target)) return { ...settings, kind: "table" };
    if (documentInputs.has(format) && ["pdf", "docx", "xlsx", "csv", "tsv", "png", "jpg"].includes(target)) return { ...settings, kind: "office" };
    if (archiveInputs.has(format) && ["folder", "zip", "7z"].includes(target)) return { ...settings, kind: "archive" };
    throw new Error("本机暂不支持这组输入与输出格式。");
}

async function converterHealth() {
    const checks = [
        ["images", python, ["-c", "import PIL"]],
        ["pdf", python, ["-c", "import pypdf, pypdfium2, docx"]],
        ["ffmpeg", ffmpeg, ["-version"]],
        ["libreoffice", soffice, ["--version"]],
        ["tables", python, ["-c", "import openpyxl"]],
        ["archives", python, ["-c", "import zipfile, tarfile"]],
        ["archiveRead", python, ["-c", "import ctypes.util; assert ctypes.util.find_library('archive')"]],
        ["archiveWrite", bsdtar, ["--version"]],
    ];
    return Object.fromEntries(await Promise.all(checks.map(async ([id, exe, args]) => {
        try {
            await run(exe, args, { timeout: 5000 });
            return [id, true];
        } catch {
            return [id, false];
        }
    })));
}

async function runMedia(settings, source, output, options) {
    const { target, inputFormat, maxHeight, mediaQuality, audioBitrate } = settings;
    const args = ["-nostdin", "-v", "error", "-protocol_whitelist", "file,pipe", "-f", inputDemuxers[inputFormat], "-i", source,
        "-map_metadata", "-1", "-map_chapters", "-1", "-t", "1800", "-threads", "4", "-fs", String(maxBytes)];
    const outputFile = join(output, "result." + target);
    if (Object.hasOwn(audioCodecs, target)) {
        args.push("-vn", "-map", "0:a:0", ...audioCodecs[target]);
        if (target !== "wav" && target !== "flac") args.push("-b:a", `${audioBitrate}k`);
    } else {
        args.push("-map", "0:v:0", "-map", "0:a:0?");
        const scale = maxHeight ? `scale=-2:min(ih\\,${maxHeight})` : "scale=trunc(iw/2)*2:trunc(ih/2)*2";
        if (target === "gif") args.push("-vf", "fps=12," + scale, "-an");
        else if (target === "mp4") args.push("-vf", scale, "-c:v", "libx264", "-preset", "fast", "-crf", mediaQuality === "High" ? "18" : mediaQuality === "Economy" ? "29" : "23", "-pix_fmt", "yuv420p", "-c:a", "aac", "-movflags", "+faststart");
        else args.push("-vf", scale, "-c:v", "libvpx-vp9", "-crf", mediaQuality === "High" ? "25" : mediaQuality === "Economy" ? "38" : "32", "-b:v", "0", "-c:a", "libopus");
    }
    await run(ffmpeg, [...args, "-y", outputFile], options);
    return [outputFile];
}

async function runPython(settings, files, output, options) {
    const { stdout } = await run(python, [pythonConverter, JSON.stringify(settings), output, ...files], options);
    const names = JSON.parse(stdout);
    if (!Array.isArray(names) || !names.length || !names.every(name => name && name === basename(name))) throw new Error("本机转换未返回可用文件。");
    return names.map(name => join(output, name));
}

async function runOffice(settings, source, output, workspace, options) {
    const target = ["png", "jpg"].includes(settings.target) ? "pdf" : settings.target === "tsv" ? "csv" : settings.target;
    const profile = join(workspace, "office-profile");
    const profileUser = join(profile, "user");
    await mkdir(profileUser, { recursive: true });
    await writeFile(join(profileUser, "registrymodifications.xcu"), '<?xml version="1.0" encoding="UTF-8"?><oor:items xmlns:oor="http://openoffice.org/2001/registry"><item oor:path="/org.openoffice.Office.Common/Security/Scripting"><prop oor:name="MacroSecurityLevel" oor:op="fuse"><value>3</value></prop></item></oor:items>');
    await run(soffice, [`-env:UserInstallation=${pathToFileURL(profile).href}`, "--headless", "--nologo", "--nodefault", "--nofirststartwizard",
        "--convert-to", target, "--outdir", output, source], options);
    const match = (await readdir(output)).find(name => extname(name) === "." + target);
    if (!match) throw new Error("LibreOffice 无法生成所选格式。");
    const converted = join(output, match);
    if (target === settings.target) return [converted];
    return runPython({ ...settings, kind: target === "pdf" ? "pdf" : "table" }, [converted], output, options);
}

async function runArchive(settings, files, output, workspace, options) {
    if (settings.target !== "7z") return runPython(settings, files, output, options);
    const unpacked = join(workspace, "archive");
    await mkdir(unpacked);
    await runPython({ ...settings, target: "7z-stage" }, files, unpacked, options);
    const target = join(output, "result.7z");
    await run(bsdtar, ["-c", "--format=7zip", "-f", target, "-C", unpacked, "."], options);
    return [target];
}

async function normalizeHeic(input, workspace, options) {
    return Promise.all(input.map(async (file, index) => {
        if (!/\.hei[cf]$/i.test(file)) return file;
        const target = join(workspace, `raster-${index}.png`);
        await run(sips, ["-s", "format", "png", file, "--out", target], options);
        return target;
    }));
}

async function readForm(request) {
    const type = request.headers["content-type"];
    if (!type?.startsWith("multipart/form-data; boundary=")) throw new Error("转换请求应包含上传的文件。");
    const chunks = [];
    let count = 0;
    for await (const chunk of request) {
        count += chunk.length;
        if (count > maxBytes) throw new Error("一次最多上传 120 MiB 文件。");
        chunks.push(chunk);
    }
    return new Response(Buffer.concat(chunks), { headers: { "Content-Type": type } }).formData();
}

function displayFileName(file, firstName, multiple) {
    const name = basename(file);
    const extension = extname(name);
    const stem = basenameStem(firstName);
    const page = name.match(/^page-(\d+)/);
    if (page) return `${stem}-${page[1]}${extension}`;
    return name.startsWith("result.") || !multiple ? `${stem}${extension}` : name;
}

export async function serveAtelierFileConvert(request, response, runtimeOrigin) {
    if (request.method !== "POST" || request.headers.origin !== runtimeOrigin) return json(response, { error: "来源无效。" }, 403);
    if (request.headers["content-type"] === "application/json") return json(response, await converterHealth());
    if (concurrent >= 2) return json(response, { error: "已有其他文件正在转换，请稍后重试。" }, 429);
    concurrent++;
    const controller = new AbortController();
    response.once("close", () => { if (!response.writableEnded) controller.abort(); });
    let workspace;
    try {
        const form = await readForm(request);
        const configuration = form.get("options");
        if (typeof configuration !== "string" || configuration.length > 8000) throw new Error("无效的转换参数。");
        const files = form.getAll("files");
        if (files.length > maxFiles || files.some(file => !(file instanceof Blob) || !file.size || !file.name)) {
            throw new Error("最多可转换 40 个非空文件。");
        }
        const settings = validateConversion(JSON.parse(configuration), files);
        workspace = await mkdtemp(join(tmpdir(), "beeftv-atelier-convert-"));
        const output = join(workspace, "output");
        await mkdir(output);
        const input = [];
        for (const [index, file] of files.entries()) {
            controller.signal.throwIfAborted();
            const path = join(workspace, `input-${index}.${sourceExtension(file.name)}`);
            await writeFile(path, new Uint8Array(await file.arrayBuffer()), { flag: "wx" });
            input.push(path);
        }
        const options = { cwd: workspace, timeout: 165_000, signal: controller.signal, maxBuffer: 512 * 1024 };
        const converted = settings.kind === "media" ? await runMedia(settings, input[0], output, options)
            : settings.kind === "office" ? await runOffice(settings, input[0], output, workspace, options)
                : settings.kind === "archive" ? await runArchive(settings, input, output, workspace, options)
                    : await runPython(settings, settings.kind === "image" ? await normalizeHeic(input, workspace, options) : input, output, options);
        const sizes = await Promise.all(converted.map(path => stat(path).then(info => info.size)));
        if (sizes.some(size => !size) || sizes.reduce((total, size) => total + size, 0) > maxBytes) {
            throw new Error("转换结果为空或超过 120 MiB。");
        }
        const result = new FormData();
        for (const path of converted) {
            const type = mime[extname(path).slice(1)] || "application/octet-stream";
            const name = displayFileName(path, files[0].name, converted.length > 1 || settings.target === "folder");
            result.append("files", new Blob([await readFile(path)], { type }), name);
        }
        const multipart = new Response(result);
        const payload = Buffer.from(await multipart.arrayBuffer());
        response.writeHead(200, {
            "Content-Type": multipart.headers.get("Content-Type"), "Content-Length": payload.length, "Cache-Control": "no-store",
        });
        response.end(payload);
    } catch (error) {
        if (response.destroyed) return;
        let nativeMessage;
        try { nativeMessage = JSON.parse(error.stderr)?.error; } catch { /* Other converters emit diagnostic text. */ }
        const message = nativeMessage || (error.code === "ENOENT" ? "当前本机未安装对应的转换组件。"
            : error.name === "AbortError" ? "文件转换已停止。"
                : error.stderr ? "本机转换器无法读取该文件或输出该格式。" : error.message);
        json(response, { error: message || "转换失败。" }, 422);
    } finally {
        concurrent--;
        if (workspace) await rm(workspace, { recursive: true, force: true });
    }
}
