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
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j3ioAAAAASUVORK5CYII=", "base64");
    const fixtureFile = (name: string) => ({ name, mimeType: "image/png", buffer: png });
    const task = {
        id: "completed-edit", type: "canvas_image", status: "succeeded", resultState: "READY", prompt: "修改",
        attempts: 1, createdAt: "2026-12-10T00:00:00Z", updatedAt: "2026-12-10T00:00:00Z",
        outputs: [{ outputIndex: 0, resourceId: "finished-image", mediaType: "image" }],
    };
    const uploaded = new Set<string>();
    let submission: { input: { prompt: string; referenceImages: { storageKey: string }[] } } | undefined;
    const server = Bun.serve({
        port: 0,
        async fetch(request) {
            const { pathname } = new URL(request.url);
            if (pathname === "/harness.js") return new Response(script, { headers: { "Content-Type": "text/javascript" } });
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
        } finally { await browser.close(); }
    } finally { server.stop(true); }
}, 20_000);
