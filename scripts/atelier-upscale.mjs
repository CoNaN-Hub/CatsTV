import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { access, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const modelIds = { general: "realesrgan-x4plus", anime: "realesrgan-x4plus-anime" };
const pin = process.env.CATSTV_ATELIER_REALESRGAN_DIR;
const binary = process.env.CATSTV_ATELIER_REALESRGAN || (pin && join(pin, "realesrgan-ncnn-vulkan"));
const models = process.env.CATSTV_ATELIER_REALESRGAN_MODELS || (binary && join(dirname(binary), "models"));
const creativeRuntime = process.env.CATSTV_ATELIER_CREATIVE_DIR || (pin && dirname(pin));
const creativeEditor = creativeRuntime && resolve(creativeRuntime, "mflux-venv/bin/mflux-generate-flux2-edit");
const creativeModel = creativeRuntime && resolve(creativeRuntime, "flux2-klein-4b-4bit");
const creativeWeights = {
    "text_encoder/0.safetensors": 2_135_435_122,
    "text_encoder/1.safetensors": 127_582_140,
    "transformer/0.safetensors": 2_145_323_732,
    "transformer/1.safetensors": 34_727_761,
    "vae/0.safetensors": 165_107_943,
};
const creativeStyle = {
    adaptive: "Preserve the source image’s visual style.",
    realistic: "Use realistic materials, lighting and photographic details.",
    cartoon: "Use the look of a polished 3D cartoon.",
    ink: "Use Chinese ink-wash textures and flowing brushwork.",
    watercolor: "Use softly layered watercolor washes.",
    oil: "Use layered oil paint with visible brushwork.",
};
const creativePresets = {
    denoise: "Remove noise while retaining fine texture.",
    balanced: "Restore fine edges and coherent textures.",
    deblur: "Resolve blurred details and make edges crisp.",
    repair: "Restore visibly damaged areas without introducing new objects.",
    fidelity: "Concentrate on subtle restoration and preserve existing details.",
    smart: "Resolve the most visible defects while preserving clean areas.",
};
const suppliedPython = process.env.CATSTV_ATELIER_PYTHON;
const codexPython = join(homedir(), ".cache/codex-runtimes/codex-primary-runtime/dependencies/python/bin/python3");
const imagePrep = fileURLToPath(new URL("./atelier-upscale.py", import.meta.url));
const sizeLimit = 36 * 1024 * 1024;
const maxTargetPixels = 32 * 1024 * 1024;
let busy = false;

function json(response, value, status = 200) {
    response.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }).end(JSON.stringify(value));
}

async function configured() {
    if (!binary || !models) return false;
    try {
        await access(resolve(binary), constants.X_OK);
        await Promise.all(Object.values(modelIds).flatMap(model =>
            [access(join(models, model + ".bin"), constants.R_OK), access(join(models, model + ".param"), constants.R_OK)],
        ));
        return true;
    } catch {
        return false;
    }
}

async function creativeConfigured() {
    if (process.platform !== "darwin" || process.arch !== "arm64" || !creativeEditor || !creativeModel) return false;
    try {
        await access(creativeEditor, constants.X_OK);
        const weights = await Promise.all(Object.entries(creativeWeights).map(async ([name, size]) =>
            (await stat(join(creativeModel, name))).size === size));
        await Promise.all(["text_encoder/model.safetensors.index.json", "transformer/model.safetensors.index.json",
            "vae/model.safetensors.index.json", "tokenizer/tokenizer.json", "tokenizer/tokenizer_config.json",
        ].map(name => access(join(creativeModel, name), constants.R_OK)));
        return weights.every(Boolean);
    } catch {
        return false;
    }
}

async function pythonExecutable() {
    if (suppliedPython) return suppliedPython;
    try {
        await access(codexPython, constants.X_OK);
        return codexPython;
    } catch {
        return "python3";
    }
}

async function readImageRequest(request) {
    const type = request.headers["content-type"];
    if (!type?.startsWith("multipart/form-data; boundary=")) throw new Error("请选择一张图片。");
    const chunks = [];
    let total = 0;
    for await (const chunk of request) {
        total += chunk.length;
        if (total > sizeLimit + 16_384) throw new Error("请选择 36 MiB 以内的图片。");
        chunks.push(chunk);
    }
    const form = await new Response(Buffer.concat(chunks), { headers: { "Content-Type": type } }).formData();
    const image = form.get("image");
    if (!(image instanceof Blob) || !["image/png", "image/jpeg", "image/webp"].includes(image.type) || !image.size || image.size > sizeLimit) {
        throw new Error("请选择 36 MiB 以内的 PNG、JPEG 或 WebP 图片。");
    }
    const width = Number(form.get("width"));
    const height = Number(form.get("height"));
    if (![width, height].every(value => Number.isInteger(value) && value >= 1 && value <= 8192) || width * height > maxTargetPixels) {
        throw new Error("目标尺寸不超过 32MP，单边不超过 8192 像素。");
    }
    const model = form.get("model");
    if (typeof model !== "string" || !Object.hasOwn(modelIds, model)) throw new Error("请选择通用或动漫插画模型。");
    const engine = form.get("engine") ?? "faithful";
    if (engine !== "faithful" && engine !== "creative") throw new Error("请选择有效的放大方式。");
    if (engine === "faithful") return { image, width, height, model: modelIds[model] };

    function integer(name, min, max) {
        const value = form.get(name);
        if (typeof value !== "string" || !/^-?\d+$/.test(value)) throw new Error("创意放大的数值设置无效。");
        const number = Number(value);
        if (!Number.isSafeInteger(number) || number < min || number > max) throw new Error("创意放大的数值设置超出范围。");
        return number;
    }
    const style = form.get("style");
    const preset = form.get("optimization");
    const description = form.get("prompt");
    if (typeof style !== "string" || !Object.hasOwn(creativeStyle, style)
        || typeof preset !== "string" || !Object.hasOwn(creativePresets, preset)
        || typeof description !== "string" || description.length > 2000) {
        throw new Error("创意放大的风格、优化模式或描述无效。");
    }
    const creativity = integer("creativity", -9, 10);
    const similarity = integer("similarity", -10, 10);
    const structure = integer("structure", 0, 3);
    const detail = integer("detailRepair", 0, 3);
    const resolution = integer("resolution", 512, 1024);
    if (![512, 768, 1024].includes(resolution)) throw new Error("请选择有效的重绘分辨率。");
    const prompt = [
        "Restore and enhance the reference image. Preserve its composition, main subjects and framing.",
        creativeStyle[style],
        creativePresets[preset],
        creativity > 3 ? "Allow more creative detail while retaining recognizable subjects." : "Keep the scene close to the source.",
        structure > 0 ? "Preserve outlines, faces and readable text in their original positions." : "",
        detail > 1 ? "Bring out natural fine surface texture inside existing shapes." : "",
        description.trim(),
    ].filter(Boolean).join(" ");
    return {
        image, width, height, model: modelIds[model],
        creative: { prompt, resolution, seed: integer("seed", 0, 4_294_967_295),
            originalMix: Math.max(0, Math.min(0.65, (similarity + 10) / 45 + structure * 0.04 - (creativity + 10) * 0.012)) },
    };
}

export async function serveAtelierUpscale(request, response, runtimeOrigin) {
    if (request.method !== "POST" || request.headers.origin !== runtimeOrigin) return json(response, { error: "来源无效。" }, 403);
    const ready = await configured();
    if (request.headers["content-type"] === "application/json") return json(response, { ready, creativeReady: ready && await creativeConfigured() });
    if (!ready) return json(response, { error: "当前运行环境未配置 Real-ESRGAN。" }, 503);
    if (busy) return json(response, { error: "另一个本地放大正在进行。" }, 429);
    busy = true;
    const controller = new AbortController();
    response.once("close", () => { if (!response.writableEnded) controller.abort(); });
    let directory;
    try {
        const { image, width, height, model, creative } = await readImageRequest(request);
        if (creative && !await creativeConfigured()) return json(response, { error: "本机创意放大模型尚未安装完整。" }, 503);
        directory = await mkdtemp(join(tmpdir(), "beeftv-atelier-upscale-"));
        const original = join(directory, "uploaded");
        const input = join(directory, "source.png");
        const restored = join(directory, "restored.png");
        const result = join(directory, "result.png");
        const environment = { cwd: directory, signal: controller.signal, maxBuffer: 512 * 1024 };
        const python = await pythonExecutable();
        await writeFile(original, new Uint8Array(await image.arrayBuffer()), { flag: "wx" });
        await run(python, [imagePrep, "prepare", original, input], { ...environment, timeout: 20_000 });
        let modelInput = input;
        let modelWidth = 0;
        let modelHeight = 0;
        if (creative) {
            const reference = join(directory, "reference.png");
            modelInput = join(directory, "redrawn.png");
            const prepared = await run(python, [imagePrep, "reference", input, reference, String(creative.resolution)], { ...environment, timeout: 20_000 });
            [modelWidth, modelHeight] = JSON.parse(prepared.stdout);
            await run(creativeEditor, [
                "--model", creativeModel, "--base-model", "flux2-klein-4b", "--image-paths", reference,
                "--width", String(modelWidth), "--height", String(modelHeight), "--steps", "4",
                "--seed", String(creative.seed), "--prompt", creative.prompt, "--output", modelInput,
            ], { ...environment, env: { ...process.env, HF_HUB_OFFLINE: "1", HF_HUB_DISABLE_TELEMETRY: "1",
                MPLCONFIGDIR: join(creativeRuntime, "matplotlib-cache") }, timeout: 300_000 });
        }
        let restoredPath = modelInput;
        if (!creative || width > modelWidth || height > modelHeight) {
            await run(resolve(binary), [
                "-i", modelInput, "-o", restored, "-m", resolve(models), "-n", model,
                "-s", "4", "-f", "png", "-t", "128", "-j", "1:1:1",
            ], { ...environment, timeout: 150_000 });
            restoredPath = restored;
        }
        const finishArgs = creative ? ["compose", restoredPath, result, input, String(width), String(height), String(creative.originalMix)]
            : ["finish", restoredPath, result, String(width), String(height)];
        await run(python, [imagePrep, ...finishArgs], { ...environment, timeout: 20_000 });
        const png = await readFile(result);
        response.writeHead(200, {
            "Content-Type": "image/png", "Content-Length": png.length, "Cache-Control": "no-store",
            "X-BeefTV-Upscale-Backend": creative ? "FLUX.2-klein-4B" : "Real-ESRGAN",
        }).end(png);
    } catch (error) {
        if (response.destroyed) return;
        let message;
        try { message = JSON.parse(error.stderr)?.error; } catch { /* Native model writes plain-text diagnostics. */ }
        if (error.stderr && !message) console.warn("Local image inference failed:", String(error.stderr).split("\n").filter(Boolean).at(-1)?.slice(0, 300));
        json(response, { error: message || (error.stderr ? "本地模型推理失败，请用较小的重绘分辨率重试。" : error.message) || "本地放大失败。" }, 422);
    } finally {
        busy = false;
        if (directory) await rm(directory, { recursive: true, force: true });
    }
}
