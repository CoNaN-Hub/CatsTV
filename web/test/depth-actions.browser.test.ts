import { expect, test } from "bun:test";
import { chromium } from "playwright";
import type * as Actions from "../src/pages/tools/atelier-native/depth-actions";
import type { RasterLayer } from "../src/pages/tools/atelier-native/psd-project";
import type { AtelierGenerationRequest, AtelierImageLayer } from "../src/services/tool-generation/bridge";

test("3D 拆件、修改和高清放大保留画面坐标及源透明度，失败和取消不多提交", async () => {
    const build = await Bun.build({
        entrypoints: [import.meta.dir + "/../src/pages/tools/atelier-native/depth-actions.ts"],
        target: "browser",
        format: "esm",
        plugins: [
            {
                name: "fake-model",
                setup(builder) {
                    builder.onResolve({ filter: /^@\/services\/(tool-generation\/bridge|api\/resources)$/ }, (args) => ({ path: args.path, namespace: "fake" }));
                    builder.onLoad({ filter: /.*/, namespace: "fake" }, () => ({
                        loader: "js",
                        contents: `
                    export async function uploadResourceFile(file, _, size) {
                        if (!file.size || size.width !== 8 || size.height !== 6) throw Error("invalid layer upload");
                        return {id:"layer"};
                    }
                    export async function cancelAtelierGeneration() { globalThis.cancelled++; }
                    export async function findAtelierGeneration() { throw Error("unexpected task lookup"); }
                    export async function submitAtelierGeneration(request, options) {
                        if (options.projectId !== "project" || request.toolId !== "image-extract" || request.images[0].resourceId !== "layer") throw Error("invalid request");
                        globalThis.calls.push(request);
                        return { id:String(globalThis.calls.length) };
                    }
                    export async function readAtelierGeneration(id) {
                        globalThis.interrupt?.abort();
                        return {task:{id,mode:"image"}, ...globalThis.results.shift()};
                    }
                `,
                    }));
                    builder.onResolve({ filter: /^\.\/game-tool-delivery$/ }, (args) => ({ path: args.path, namespace: "exporter" }));
                    builder.onLoad({ filter: /.*/, namespace: "exporter" }, () => ({ contents: "export function exportGameToolArchive(){} export function exportGameToolFile(){}", loader: "js" }));
                    builder.onResolve({ filter: /^@\// }, (args) => ({ path: Bun.resolveSync("../src/" + args.path.slice(2), import.meta.dir) }));
                },
            },
        ],
    });
    if (!build.success) throw Error(build.logs.join("\n"));
    const browser = await chromium.launch();
    try {
        const page = await browser.newPage();
        const report = await page.evaluate(
            async (script) => {
                const url = URL.createObjectURL(new Blob([script], { type: "text/javascript" }));
                const { processDepthLayer, depthActionCount } = (await import(url)) as typeof Actions;
                URL.revokeObjectURL(url);
                const state = globalThis as typeof globalThis & { calls: AtelierGenerationRequest[]; results: unknown[]; interrupt?: AbortController; cancelled: number };
                state.calls = [];
                state.results = [];
                state.cancelled = 0;
                const result = (images: Blob[], imageLayers?: AtelierImageLayer[]) => state.results.push({ images: images.map((blob) => ({ blob })), imageLayers });
                const plane = async (color: string, w = 8, h = 6, rects: [string, number, number, number, number][] = []) => {
                    const canvas = new OffscreenCanvas(w, h);
                    const ctx = canvas.getContext("2d")!;
                    ctx.fillStyle = color;
                    ctx.fillRect(0, 0, w, h);
                    for (const [fill, x, y, r, b] of rects) {
                        ctx.fillStyle = fill;
                        ctx.fillRect(x, y, r, b);
                    }
                    return canvas.convertToBlob();
                };
                const read = async (layer: RasterLayer, x: number, y: number) => {
                    const bitmap = await createImageBitmap(layer.image!);
                    const ctx = new OffscreenCanvas(bitmap.width, bitmap.height).getContext("2d")!;
                    ctx.drawImage(bitmap, 0, 0);
                    bitmap.close();
                    return Array.from(ctx.getImageData(x, y, 1, 1).data);
                };
                const input = await plane("transparent", 8, 6, [
                    ["#f00", 1, 1, 5, 4],
                    ["#f008", 6, 1, 1, 4],
                ]);
                const layer = { id: "source", name: "角色", image: input, x: 41, y: 23, width: 4, height: 3, opacity: 0.8, visible: true };
                const model = { id: "single", label: "single", preferred: false, ratios: [], resolutions: ["1K", "2K", "4K"], durations: [], supportsImageReference: true };
                const native = { ...model, id: "native", supportsImageLayers: true };
                const abort = new AbortController();
                const run = { layer, model, projectId: "project", signal: abort.signal, action: "split" as const, elements: ["帽子", "头发"], prompt: "改成蓝色", onProgress: () => {} };
                const counts = [depthActionCount("split", model, run.elements), depthActionCount("split", native, run.elements), depthActionCount("edit", model, []), depthActionCount("upscale", model, [])];
                const mask = await plane("black", 8, 6, [["white", 0, 0, 3, 6]]);
                result([mask]);
                result([await plane("black", 8, 6, [["white", 3, 0, 1, 6]])]);
                const parts = await processDepthLayer(run);
                const split = [await read(parts[0], 2, 2), await read(parts[0], 5, 2), await read(parts[1], 2, 2), await read(parts[1], 0, 0), await read(parts[2], 3, 1)];
                const blue = await plane("blue");
                result(
                    [blue, await plane("green", 2, 2)],
                    [
                        { imageIndex: 0, type: "background" },
                        { imageIndex: 1, name: "帽子", boundingBox: [1, 1, 2, 2] },
                    ],
                );
                const group = await processDepthLayer({ ...run, model: native });
                const nativePixels = [await read(group[0], 0, 0), await read(group[0], 6, 1), await read(group[1], 1, 1)];
                result([blue]);
                const [edit] = await processDepthLayer({ ...run, action: "edit" });
                const edited = [await read(edit, 0, 0), await read(edit, 6, 1)];
                result([await plane("blue", 16, 12)]);
                const [up] = await processDepthLayer({ ...run, action: "upscale" });
                const bitmap = await createImageBitmap(up.image!);
                const enlarged = [bitmap.width, bitmap.height, await read(up, 0, 0), await read(up, 4, 4)];
                bitmap.close();
                const aligned = [...parts, ...group, edit, up].every((item) => item.x === 41 && item.y === 23 && item.width === 4 && item.height === 3 && item.opacity === 0.8);
                const ids = [new Set([...parts, ...group].map((part) => part.id)).size, edit.id, up.id];
                result([blue]);
                const small = await processDepthLayer({ ...run, action: "upscale" }).then(
                    () => "",
                    (e: Error) => e.message,
                );
                result([blue]);
                const invalid = await processDepthLayer(run).then(
                    () => "",
                    (e: Error) => e.message,
                );
                result(
                    [blue, blue],
                    [
                        { imageIndex: 0, type: "background" },
                        { imageIndex: 1, name: "帽子" },
                    ],
                );
                const opaque = await processDepthLayer({ ...run, model: native }).then(
                    () => "",
                    (e: Error) => e.message,
                );
                result([
                    await plane("black", 8, 6, [
                        ["#fff", 1, 1, 1, 1],
                        ["#808080", 6, 1, 1, 4],
                    ]),
                ]);
                const feather = await processDepthLayer({ ...run, elements: ["边缘"] });
                const remainder = (await read(feather[0], 6, 1))[3];
                const piece = (await read(feather[1], 6, 1))[3];
                const recomposed = Math.round(layer.opacity * (piece + ((255 - layer.opacity * piece) * remainder) / 255));
                state.interrupt = abort;
                result([mask]);
                const stopped = await processDepthLayer(run).then(
                    () => "",
                    (e: Error) => e.name,
                );
                return { opaque, piece, recomposed, counts, split, nativePixels, edited, enlarged, aligned, ids, small, invalid, stopped, cancelled: state.cancelled, models: state.calls.map((call) => call.model) };
            },
            await build.outputs[0].text(),
        );
        expect(report.counts).toEqual([2, 1, 1, 1]);
        expect(report.models).toEqual(["single", "single", "native", "single", "single", "single", "single", "native", "single", "single"]);
        expect(report.opaque).toContain("透明");
        expect(report.piece).toBe(68);
        expect(report.recomposed).toBe(109);
        expect(report.split).toEqual([
            [0, 0, 0, 0],
            [255, 0, 0, 255],
            [255, 0, 0, 255],
            [0, 0, 0, 0],
            [255, 0, 0, 255],
        ]);
        expect(report.nativePixels).toEqual([
            [0, 0, 0, 0],
            [0, 0, 255, 136],
            [0, 128, 0, 255],
        ]);
        expect(report.edited).toEqual([
            [0, 0, 0, 0],
            [0, 0, 255, 136],
        ]);
        expect(report.enlarged).toEqual([16, 12, [0, 0, 0, 0], [0, 0, 255, 255]]);
        expect(report.aligned).toBe(true);
        expect(report.ids).toEqual([5, "source", "source"]);
        expect(report.small).toContain("更高分辨率");
        expect(report.invalid).toContain("蒙版");
        expect(report.stopped).toBe("AbortError");
        expect(report.cancelled).toBe(1);
    } finally {
        await browser.close();
    }
}, 30000);
