import { expect, test } from "bun:test";
import { chromium } from "playwright";

test("tiling previews the panned composition and exports the same transparent pixels as a PNG", async () => {
    const build = await Bun.build({
        entrypoints: [import.meta.dir + "/fixtures/tools-tile-harness.tsx"],
        target: "browser",
        define: { "import.meta.env": "{}", "process.env.NODE_ENV": '"production"' },
        plugins: [{ name: "source-alias", setup(builder) {
            builder.onResolve({ filter: /^@\// }, args => ({ path: Bun.resolveSync("../src/" + args.path.slice(2), import.meta.dir) }));
        } }],
    });
    const script = await build.outputs.find((output) => output.kind === "entry-point")!.text();
    const style = await build.outputs.find((output) => output.path.endsWith(".css"))?.text();
    const server = Bun.serve({
        port: 0,
        fetch(request) {
            const pathname = new URL(request.url).pathname;
            if (pathname === "/harness.js") return new Response(script, { headers: { "Content-Type": "text/javascript" } });
            if (pathname === "/harness.css") return new Response(style, { headers: { "Content-Type": "text/css" } });
            if (pathname === "/sample.svg") return new Response(
                '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><path fill="red" d="M0 0H3V8H0Z"/><path fill="blue" d="M3 0H6V8H3Z"/></svg>',
                { headers: { "Content-Type": "image/svg+xml" } },
            );
            if (pathname === "/sample2.svg") return new Response(
                '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><path fill="lime" d="M0 0H8V8H0Z"/></svg>',
                { headers: { "Content-Type": "image/svg+xml" } },
            );
            return new Response('<link rel="stylesheet" href="/harness.css"><div id="root"></div><script type="module" src="/harness.js"></script>', {
                headers: { "Content-Type": "text/html" },
            });
        },
    });
    try {
        const browser = await chromium.launch({ headless: true });
        try {
            const page = await browser.newPage();
            page.setDefaultTimeout(5_000);
            await page.goto(server.url.toString());
            await page.getByRole("button", { name: "上载样图" }).click();
            const width = page.getByRole("spinbutton", { name: "导出宽度" });
            const height = page.getByRole("spinbutton", { name: "导出高度" });
            await width.fill("64");
            await width.press("Tab");
            await height.fill("48");
            await height.press("Tab");

            const preview = page.locator("canvas[aria-label='平铺预览']");
            const pixels = () => preview.evaluate((element: HTMLCanvasElement) => {
                const image = element.getContext("2d")!.getImageData(0, 0, element.width, element.height);
                return { width: image.width, height: image.height, data: Array.from(image.data) };
            });
            const initial = await pixels();
            expect([initial.width, initial.height]).toEqual([64, 48]);
            expect(initial.data.slice(0, 4)).toEqual([255, 0, 0, 255]);
            expect(initial.data.slice(24, 28)).toEqual([0, 0, 0, 0]);
            const viewport = (await preview.boundingBox())!;
            await page.mouse.move(viewport.x + 15, viewport.y + 15);
            await page.mouse.down();
            await page.mouse.move(viewport.x + 18, viewport.y + 15);
            await page.mouse.up();
            const panned = await pixels();
            expect(panned.data).not.toEqual(initial.data);

            await page.getByRole("button", { name: "生成平铺 PNG" }).click();
            const exported = await page.getByAltText("导出结果").evaluate(async (image: HTMLImageElement) => {
                await image.decode();
                const canvas = document.createElement("canvas");
                canvas.width = image.naturalWidth;
                canvas.height = image.naturalHeight;
                const context = canvas.getContext("2d")!;
                context.drawImage(image, 0, 0);
                return Array.from(context.getImageData(0, 0, canvas.width, canvas.height).data);
            });
            expect(exported).toEqual(panned.data);

            await page.getByRole("button", { name: "重置构图" }).click();
            expect((await pixels()).data).toEqual(initial.data);

            await page.getByRole("button", { name: "换另一张样图" }).click();
            const sample1 = page.getByRole("button", { name: "双色纹理.svg", exact: true });
            await sample1.waitFor();
            const cornerPixel = () => preview.evaluate((canvas: HTMLCanvasElement) => Array.from(canvas.getContext("2d")!.getImageData(0, 0, 1, 1).data));
            expect(await cornerPixel()).toEqual([0, 255, 0, 255]);
            await sample1.click();
            expect(await cornerPixel()).toEqual([255, 0, 0, 255]);
        } finally { await browser.close(); }
    } finally { server.stop(true); }
}, 20_000);
