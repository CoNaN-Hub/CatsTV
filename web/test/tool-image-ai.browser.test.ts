import { expect, test } from "bun:test";
import { chromium } from "playwright";

test("instruction editing and product compositing submit their respective image roles in order", async () => {
    const build = await Bun.build({
        entrypoints: [import.meta.dir + "/fixtures/tool-image-ai-harness.tsx"],
        target: "browser",
        define: { "import.meta.env": "{}", "import.meta.glob": "globalThis.toolTestGlob", "process.env.NODE_ENV": '"production"' },
        plugins: [{ name: "source-alias", setup(builder) {
            builder.onResolve({ filter: /^@\// }, (args) => ({ path: Bun.resolveSync("../src/" + args.path.slice(2), import.meta.dir) }));
        } }],
    });
    const entry = build.outputs.find((output) => output.kind === "entry-point" && output.path.endsWith(".js"));
    expect(entry).toBeDefined();
    const script = await entry!.text();
    let png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j3ioAAAAASUVORK5CYII=", "base64");
    const fixtureFile = (name: string) => ({ name, mimeType: "image/png", buffer: png });
    const task = {
        id: "completed-edit", type: "canvas_image", status: "succeeded", resultState: "READY", prompt: "修改",
        attempts: 1, createdAt: "2026-12-10T00:00:00Z", updatedAt: "2026-12-10T00:00:00Z",
        outputs: [{ outputIndex: 0, resourceId: "finished-image", mediaType: "image" }],
    };
    const uploaded = new Set<string>();
    let cli = false;
    let edited = png;
    const local: {images:string[];model:string;prompt:string}[] = [];
    let submission: { input: { prompt: string; referenceImages: { storageKey: string }[] } } | undefined;
    const server = Bun.serve({
        port: 0,
        async fetch(request) {
            const { pathname } = new URL(request.url);
            if (pathname === "/harness.js") return new Response(script, { headers: { "Content-Type": "text/javascript" } });
            if (pathname === "/api/assistant/ui-session") return Response.json({ code: 0, data: { token: "fixture", expiresAt: new Date(Date.now() + 60000).toISOString() } });
            if (pathname === "/api/assistant/local-creation/providers/codex" && cli) return Response.json({code:0,data:{
                connected:true,imageModels:["image_gen"],toolReferences:[{kind:"image",model:"image_gen",maxImages:10,priority:4}],
            }});
            if (pathname.startsWith("/api/assistant/local-creation/tools/")) {
                if (request.method === "POST") local.push(await request.json() as typeof local[number]);
                return Response.json({code:0,data:{id:pathname.split("/").at(-1),provider:"codex",kind:"image",state:"completed",resourceId:"edited"}});
            }
            if (pathname.startsWith("/api/resources/edited")) return new Response(edited,{headers:{"Content-Type":"image/png"}});
            if (pathname === "/api/resources" && request.method === "POST") {
                const file = (await request.formData()).get("file") as File;
                uploaded.add(file.name);
                return Response.json({ code: 0, data: { resource: { id: file.name.slice(0, -4), kind: "image", mimeType: file.type } } });
            }
            if (pathname.startsWith("/api/resources/")) return new Response(png, { headers: { "Content-Type": "image/png" } });
            if (pathname === "/api/tasks" && request.method === "POST") {
                submission = await request.json() as typeof submission;
                return Response.json({ code: 0, data: { ...task, status: "queued" } });
            }
            if (pathname === "/api/tasks/completed-edit") return Response.json({ code: 0, data: task });
            if (pathname.startsWith("/api/")) return Response.json({ code: 0, data: [] });
            return new Response('<div id="root"></div><script>globalThis.toolTestGlob = () => ({});</script><script type="module" src="/harness.js"></script>',
                { headers: { "Content-Type": "text/html" } });
        },
    });
    try {
        const browser = await chromium.launch({ headless: true });
        try {
            const page = await browser.newPage();
            page.setDefaultTimeout(5_000);
            await page.goto(server.url.toString());
            const original = page.getByRole("region", { name: "原图", exact: true });
            const references = page.getByRole("region", { name: "参考图", exact: true });
            await original.getByRole("button", { name: "移除原图" }).click();
            expect(await original.getByText("拖入一张原图", { exact: true }).isVisible()).toBeTrue();
            await original.getByRole("button", { name: "恢复原图" }).click();
            await references.getByLabel("选择本地参考图").setInputFiles([
                fixtureFile("first.png"), fixtureFile("second.png"), fixtureFile("third.png"), fixtureFile("extra.png"),
            ]);
            await references.getByText("仅添加前 3 张，参考图最多 3 张。", { exact: true }).waitFor();
            expect(await references.getByRole("img").count()).toBe(3);
            expect(await references.getByRole("button", { name: "@图片4", exact: true }).isVisible()).toBeTrue();
            const prompt = page.getByRole("textbox", { name: "修改要求" });
            await prompt.fill("保留 @图片1，参考 ");
            await references.getByRole("button", { name: "@图片4", exact: true }).click();
            await references.getByRole("button", { name: "移除参考图 2", exact: true }).click();
            expect(await prompt.inputValue()).toBe("保留 @图片1，参考 @图片3 ");
            await references.getByRole("button", { name: "从素材库选参考图", exact: true }).click();
            await page.getByText("素材库样图", { exact: true }).click();
            await page.getByRole("button", { name: "使用已选素材（1）", exact: true }).click();
            await references.getByRole("img", { name: "素材库样图", exact: true }).waitFor();
            await page.getByRole("button", { name: "开始改图", exact: true }).click();
            await page.getByText("finished-image", { exact: true }).waitFor();
            expect(submission?.input.prompt).toBe("保留 @图片1，参考 @图片3");
            expect(submission?.input.referenceImages.map(({ storageKey }) => storageKey)).toEqual([
                "resource:original", "resource:first", "resource:third", "resource:library-ref",
            ]);
            expect([...uploaded].sort()).toEqual(["first.png", "third.png"]);

            const productUrl = new URL(server.url);
            productUrl.searchParams.set("product", "");
            await page.goto(productUrl.toString());
            await page.getByRole("region", { name: "服装图", exact: true }).waitFor();
            await page.getByText("手持产品", { exact: true }).click();
            const product = page.getByRole("region", { name: "产品图", exact: true });
            await product.getByLabel("选择本地产品图").setInputFiles(fixtureFile("product.png"));
            await page.getByRole("button", { name: "开始商品合图", exact: true }).click();
            await page.getByText("finished-image", { exact: true }).waitFor();
            expect(submission?.input.prompt).toContain("自然手持");
            expect(submission?.input.referenceImages.map(({ storageKey }) => storageKey)).toEqual([
                "resource:original", "resource:product",
            ]);
            const previous = submission;
            cli=true;
            const pixel = async (color: string) => Buffer.from(await page.evaluate(color=>{
                const ctx = document.createElement("canvas").getContext("2d")!;
                ctx.canvas.width=80;ctx.canvas.height=64;
                ctx.fillStyle=color; ctx.fillRect(0,0,80,64);
                return ctx.canvas.toDataURL("image/png").split(",")[1];
            },color),"base64");
            png = await pixel("blue");
            edited = await pixel("red");
            for (const mask of [false, true]) {
                await page.goto(new URL(mask ? "?offline&mask" : "?offline", server.url).toString());
                await page.getByText(/Codex/).first().waitFor();
                if (mask) {
                    await page.getByRole("button", { name: "涂抹重绘区域" }).click();
                    await page.locator('canvas[aria-label="局部重绘蒙版"]').click();
                    await page.getByRole("button", { name: "使用选区" }).click();
                }
                await page.getByLabel("修改要求", { exact: true }).fill("让车身变红");
                await page.getByRole("button", { name: mask ? "开始重绘" : "开始改图" }).click();
                await page.getByText(mask ? "改图.png" : "edited", { exact: true }).waitFor().catch(async e=>{
                    throw Error(String(e)+" "+await page.locator("output").innerText());
                });
            }
            expect(local.map(job=>job.model)).toEqual(["image_gen","image_gen"]);
            expect(local[0].images).toEqual(["original"]);
            expect(local[1].images).toEqual(["source"]);
            expect(local[1].prompt).toContain("magenta");
            expect(local[1].prompt).toContain("让车身变红");
            await page.goto(new URL("?offline&canvas", server.url).toString());
            // The fixture runs without Tailwind. Reproduce the node at the
            // left edge of a zoomed canvas beside a docked sidebar.
            await page.addStyleTag({ content: `
                [data-image-mask-edit-inline], [aria-label="局部重绘蒙版"] {position:absolute; inset:0; width:100%; height:100%}
                canvas.hidden {display:none}
                [data-image-mask-edit-inline] > [data-canvas-live-scale] {position:absolute; left:50%; width:360px; display:flex}
                [data-image-mask-edit-inline] > [data-canvas-live-scale]:not(:last-of-type) {bottom:100%}
                [data-image-mask-edit-inline] > [data-canvas-live-scale]:last-of-type {top:100%; width:520px}
            ` });
            await page.getByRole("button", { name: "局部重绘设置" }).click();
            await page.getByText(/还原选区外像素/).waitFor();
            expect(await page.getByLabel("局部重绘模型").inputValue()).toBe("tool-local:codex:image:image_gen");
            await page.getByRole("button", { name: "局部重绘设置" }).click();
            const board = page.locator('canvas[aria-label="局部重绘蒙版"]');
            const bounds = (await board.boundingBox())!;
            await page.mouse.move(bounds.x + 35, bounds.y + 30);
            await page.mouse.down();
            await page.mouse.move(bounds.x + 90, bounds.y + 30, { steps: 7 });
            // Simulate losing capture in a native WebView and moving toward the prompt.
            await board.dispatchEvent("pointermove", { pointerId: 1, buttons: 0, clientX: bounds.x + 140, clientY: bounds.y + 80 });
            await page.mouse.up();
            // A captured WKWebView stroke can report zero buttons from
            // pointerdown onwards, including every move before pointerup.
            await board.evaluate(canvas => {
                for (const type of ["pointerdown", "pointermove"]) {
                    canvas.addEventListener(type, event => Object.defineProperty(event, "buttons", { value: 0 }));
                }
            });
            await page.mouse.move(bounds.x + 32, bounds.y + 72);
            await page.mouse.down();
            await page.mouse.move(bounds.x + 96, bounds.y + 72, { steps: 6 });
            await page.mouse.up();
            await page.mouse.move(bounds.x + 140, bounds.y + 80);
            await page.getByLabel("局部重绘要求").fill("调整车窗");
            await page.getByRole("button", { name: "AI 修改" }).click();
            await page.getByText("tool-local:codex:image:image_gen 调整车窗 data:image/png;base64").waitFor();
            expect(await page.locator("output").evaluate(async (out) => {
                const image = new Image();
                image.src = out.dataset.mask!;
                await image.decode();
                const ctx = new OffscreenCanvas(512, 288).getContext("2d")!;
                ctx.drawImage(image, 0, 0);
                const alpha = (x: number, y: number) => ctx.getImageData(x, y, 1, 1).data[3];
                return [alpha(100, 86), alpha(200, 86), alpha(257, 86), alpha(260, 206), alpha(400, 228)];
            })).toEqual([0, 0, 0, 0, 255]);
            const viewport = page.locator("[data-canvas-viewport]");
            const bars = page.locator("[data-image-mask-edit-inline] > [data-canvas-live-scale]");
            for (const offset of [{ x: 0, y: 100 }, { x: 510, y: 596 }, { x: 10, y: 0 }, { x: 300, y: 250 }]) {
                await viewport.evaluate((v, pos) => {
                    const node = v.firstElementChild as HTMLElement;
                    node.style.marginLeft = pos.x + "px";
                    node.style.marginTop = pos.y + "px";
                    v.dispatchEvent(new CustomEvent("canvas:graphics-viewport-preview", { detail: { ...pos, k: 0.35 } }));
                }, offset);
                await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
                const rect = (await viewport.boundingBox())!;
                const image = (await board.boundingBox())!;
                for (const el of await bars.all()) {
                    const bar = (await el.boundingBox())!;
                    expect(bar.x).toBeGreaterThanOrEqual(rect.x);
                    expect(bar.x + bar.width).toBeLessThanOrEqual(rect.x + rect.width);
                    expect(bar.y).toBeGreaterThanOrEqual(rect.y);
                    expect(bar.y + bar.height).toBeLessThanOrEqual(rect.y + rect.height);
                    if (offset.y === 250) {
                        // Returning to the center must clear any past correction.
                        expect(bar.y + bar.height <= image.y + 1 || bar.y >= image.y + image.height - 1).toBe(true);
                    }
                }
            }
            expect(submission).toBe(previous);
        } finally { await browser.close(); }
    } finally { server.stop(true); }
}, 20_000);
