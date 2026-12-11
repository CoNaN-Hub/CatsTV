import { expect, test } from "bun:test";
import { chromium } from "playwright";

test("dual background workspace reconstructs alpha in a worker and shows the input, mask and export", async () => {
    const [ui, worker] = await Promise.all([
        Bun.build({
            entrypoints: [import.meta.dir + "/fixtures/tools-dual-background-harness.tsx"],
            target: "browser",
            define: { "import.meta.env": "{}", "process.env.NODE_ENV": '"production"' },
            plugins: [{ name: "source-alias", setup(builder) {
                builder.onResolve({ filter: /^@\// }, (args) => ({ path: Bun.resolveSync("../src/" + args.path.slice(2), import.meta.dir) }));
            } }],
        }),
        Bun.build({ entrypoints: [import.meta.dir + "/../src/pages/tools/tool-dual-background-worker.ts"], target: "browser" }),
    ]);
    const script = await ui.outputs.find((output) => output.kind === "entry-point")!.text();
    const style = await ui.outputs.find((output) => output.path.endsWith(".css"))?.text();
    const workerScript = await worker.outputs[0].text();
    const server = Bun.serve({
        port: 0,
        fetch(request) {
            const path = new URL(request.url).pathname;
            if (path === "/harness.js") return new Response(script, { headers: { "Content-Type": "text/javascript" } });
            if (path === "/harness.css") return new Response(style, { headers: { "Content-Type": "text/css" } });
            if (path === "/tool-dual-background-worker.ts") return new Response(workerScript, { headers: { "Content-Type": "text/javascript" } });
            if (path === "/api/tasks") return Response.json({ code: 0, data: [] });
            return new Response('<link rel="stylesheet" href="/harness.css"><div id="root"></div><script type="module" src="/harness.js"></script>', { headers: { "Content-Type": "text/html" } });
        },
    });
    const svg = (colors: [string, string, string]) => Buffer.from(`<svg width="3" height="1" xmlns="http://www.w3.org/2000/svg">${colors.map((fill, x) =>
        `<rect x="${x}" width="1" height="1" fill="${fill}"/>`).join("")}</svg>`);
    try {
        const browser = await chromium.launch({ headless: true });
        try {
            const page = await browser.newPage();
            page.setDefaultTimeout(5_000);
            await page.goto(server.url.toString());
            await page.getByLabel("上传白底图片文件").setInputFiles({ name: "white.svg", mimeType: "image/svg+xml", buffer: svg(["#dcecfc", "#466ec8", "#fff"]) });
            await page.getByLabel("上传黑底图片文件").setInputFiles({ name: "black.svg", mimeType: "image/svg+xml", buffer: svg(["#102030", "#466ec8", "#000"]) });
            await page.getByRole("button", { name: "开始抠图", exact: true }).click();
            const png = page.getByAltText("透明抠图结果");
            const pixels = await png.evaluate(async (image: HTMLImageElement) => {
                await image.decode();
                const canvas = document.createElement("canvas");
                canvas.width = 3;
                canvas.height = 1;
                const context = canvas.getContext("2d")!;
                context.drawImage(image, 0, 0);
                return Array.from(context.getImageData(0, 0, 3, 1).data);
            });
            expect(pixels.filter((_, index) => index % 4 === 3)).toEqual([51, 255, 0]);
            expect(pixels.slice(4, 8)).toEqual([70, 110, 200, 255]);
            await page.getByRole("button", { name: "100%", exact: true }).click();
            expect(await page.getByLabel("预览缩放比例").textContent()).toBe("100%");
            await page.getByRole("button", { name: "蒙版", exact: true }).click();
            const mask = await page.getByAltText("透明度蒙版").evaluate(async (image: HTMLImageElement) => {
                await image.decode();
                const canvas = document.createElement("canvas");
                canvas.width = 3;
                canvas.height = 1;
                const context = canvas.getContext("2d")!;
                context.drawImage(image, 0, 0);
                return Array.from(context.getImageData(0, 0, 3, 1).data);
            });
            expect(mask).toEqual([51, 51, 51, 255, 255, 255, 255, 255, 0, 0, 0, 255]);
            await page.getByRole("button", { name: "白底原图", exact: true }).click();
            await page.getByAltText("白底原图").waitFor();
            await page.getByRole("button", { name: "从历史选择白底图" }).click();
            await page.getByRole("complementary", { name: "选择历史图片" }).waitFor();
            expect(await page.getByRole("link", { name: "导出透明 PNG" }).getAttribute("download")).toBe("black-透明.png");
            await page.getByRole("button", { name: "交换", exact: true }).click();
            expect(await page.getByRole("link", { name: "导出透明 PNG" }).count()).toBe(0);
        } finally { await browser.close(); }
    } finally { server.stop(true); }
}, 20_000);
