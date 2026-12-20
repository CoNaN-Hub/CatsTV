import { expect, test } from "bun:test";
import { chromium } from "playwright";
import type * as Pipeline from "../src/pages/tools/atelier-native/artwork-layers";
import type { RasterLayer } from "../src/pages/tools/atelier-native/psd-project";
import type { AtelierGenerationRequest, AtelierGenerationResult } from "../src/services/tool-generation/bridge";

test("拆层按所选模型执行，验证原图坐标、透明度与中断后的提交次数", async () => {
    const build = await Bun.build({
        entrypoints: [import.meta.dir + "/../src/pages/tools/atelier-native/artwork-layers.ts"],
        target: "browser",
        format: "esm",
        plugins: [{ name: "fake-provider", setup(builder) {
            builder.onResolve({ filter: /^@\/services\/(tool-generation\/bridge|api\/resources)$/ }, args => ({ path: args.path, namespace: "fake" }));
            builder.onLoad({ filter: /.*/, namespace: "fake" }, () => ({ contents: `
                export async function uploadResourceFile(){ throw Error("existing resource should be reused"); }
                export async function cancelAtelierGeneration(){}
                export async function findAtelierGeneration(){ throw Error("unexpected task lookup"); }
                export async function submitAtelierGeneration(request, options){
                    if (options.projectId !== "canvas" || request.images[0].resourceId !== "source") throw Error("wrong source");
                    globalThis.calls.push(request);
                    return { id: "task-" + globalThis.calls.length };
                }
                export async function readAtelierGeneration(id) { return globalThis.results.shift(); }
            `, loader: "js" }));
            builder.onResolve({ filter: /^\.\/game-tool-delivery$/ }, args => ({ path: args.path, namespace: "exporter" }));
            builder.onLoad({ filter: /.*/, namespace: "exporter" }, () => ({ contents: "export function exportGameToolArchive(){} export function exportGameToolFile(){}", loader: "js" }));
            builder.onResolve({ filter: /^@\// }, args => ({ path: Bun.resolveSync("../src/" + args.path.slice(2), import.meta.dir) }));
        }}],
    });
    if (!build.success) throw Error(build.logs.join("\n"));
    const browser = await chromium.launch();
    try {
        const page = await browser.newPage();
        const report = await page.evaluate(async script => {
            const url = URL.createObjectURL(new Blob([script], {type:"text/javascript"}));
            const { splitArtwork, analyzeArtwork } = await import(url) as typeof Pipeline;
            URL.revokeObjectURL(url);
            const state = globalThis as typeof globalThis & { calls: AtelierGenerationRequest[]; results: unknown[] };
            const plane = async (color: string, w = 12, h = 8, mask = false) => {
                const canvas = new OffscreenCanvas(w,h);
                const context = canvas.getContext("2d")!;
                context.fillStyle = color;
                context.fillRect(0,0,w,h);
                if (mask) { context.fillStyle = "#fff"; context.fillRect(2,3,4,2); }
                return canvas.convertToBlob();
            };
            const original = await plane("#123456");
            const source = { file: new File([original],"image.png"), width:12,height:8, resourceId:"source", uploadKey:"key" };
            const controller = new AbortController();
            const run = {source,projectId:"canvas",signal:controller.signal,
                model: {id:"vision",label:"vision",preferred:false,ratios:[],resolutions:[],durations:[],supportsImageReference:true}};
            const response = (n: number, blobs: Blob[], imageLayers?: AtelierGenerationResult["imageLayers"]) =>
                ({task:{id:"task-"+n,mode:"image"},images:blobs.map(blob=>({blob})),imageLayers});
            state.calls = [];
            state.results = [{ task: { id: "task-1", mode:"text" }, text:'["红花"]' }];
            const elements = await analyzeArtwork(run);
            const layers: RasterLayer[] = [];
            const input = {...run, elements, onLayer:(layer:RasterLayer)=>layers.push(layer), onProgress:()=>{}};
            const base = await plane("#fff");
            state.results = [response(2,[base]),response(3,[await plane("#000",12,8,true)])];
            await splitArtwork({...input,model:{...run.model,id:"image_gen"}});
            const colorAt = async (layer: RasterLayer,x:number,y:number) => {
                const bitmap = await createImageBitmap(layer.image!);
                const ctx = new OffscreenCanvas(12,8).getContext("2d")!;
                ctx.drawImage(bitmap,layer.x,layer.y);
                bitmap.close();
                return Array.from(ctx.getImageData(x,y,1,1).data);
            };
            const mask = [await colorAt(layers[1],2,3),await colorAt(layers[1],0,0)];
            layers.length=0;
            state.results = [response(4,[await plane("#ff0000",4,2),base,original],[
                {imageIndex:0, name:"红花",boundingBox:[2,3,4,2]}, {imageIndex:1,type:"background"}, {imageIndex:2,type:"composite"}])];
            await splitArtwork({...input,model:{...run.model,id:"seedream",supportsImageLayers:true}});
            const native = [await colorAt(layers[1],2,3),await colorAt(layers[1],0,0)];
            const labels = layers.map(layer=>layer.name);
            const abortRun = {...input,model:{...run.model,id:"dreamina"},elements:["主体","文字"]};
            state.results = [response(5,[base]),response(6,[original])];
            const failed = await splitArtwork(abortRun).then(()=>"", (error: Error)=>error.message);
            state.results = [response(7,[base])];
            const stopped = await splitArtwork({...abortRun,onLayer:()=>controller.abort()}).then(()=>"", (error:Error)=>error.name);
            return {mask,native,labels,failed,stopped,models:state.calls.map(call=>call.model),nativeCalls:state.calls.filter(call=>call.options?.imageLayers).length};
        },await build.outputs[0].text());
        expect(report.models).toEqual(["vision","image_gen","image_gen","seedream","dreamina","dreamina","dreamina"]);
        expect(report.mask).toEqual([[18,52,86,255],[0,0,0,0]]);
        expect(report.native).toEqual([[255,0,0,255],[0,0,0,0]]);
        expect(report.labels).toEqual(["背景","红花"]);
        expect(report.nativeCalls).toBe(1);
        expect(report.failed).toContain("蒙版");
        expect(report.stopped).toBe("AbortError");
    } finally { await browser.close(); }
}, 30000);
