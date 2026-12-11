import { expect, test } from "bun:test";
import { chromium } from "playwright";

import { imageConversionName } from "@/pages/tools/file-conversion-image";

test("duplicate-name suffix survives filename sanitization and length limits", () => {
    const original = "Very long input name".repeat(12) + ".png";
    expect(imageConversionName(original, "jpg")).not.toBe(imageConversionName(original, "jpg", "-2"));
    expect(imageConversionName(original, "jpg", "-2")).toEndWith("-2.jpg");
});

test("batch image conversion preserves PNG alpha and applies JPEG flattening and width", async () => {
    const build = await Bun.build({
        entrypoints: [import.meta.dir + "/fixtures/tools-file-conversion-harness.tsx"],
        target: "browser",
        define: { "import.meta.env": "{}", "process.env.NODE_ENV": '"production"' },
        plugins: [{ name: "source-alias", setup(builder) {
            builder.onResolve({ filter: /^@\// }, (args) => ({ path: Bun.resolveSync("../src/" + args.path.slice(2), import.meta.dir) }));
        } }],
    });
    const script = await build.outputs.find((output) => output.kind === "entry-point")!.text();
    const server = Bun.serve({ port: 0, fetch(request) {
        if (new URL(request.url).pathname === "/harness.js") {
            return new Response(script, { headers: { "Content-Type": "text/javascript" } });
        }
        return new Response('<div id="root"></div><script type="module" src="/harness.js"></script>', {
            headers: { "Content-Type": "text/html" },
        });
    } });
    try {
        const browser = await chromium.launch({ headless: true });
        try {
            const page = await browser.newPage();
            page.setDefaultTimeout(7000);
            await page.goto(server.url.toString());
            const base64 = await page.evaluate(() => {
                const canvas = document.createElement("canvas");
                canvas.width = 80;
                canvas.height = 40;
                const context = canvas.getContext("2d")!;
                context.fillStyle = "red";
                context.fillRect(0, 0, 35, 40);
                return canvas.toDataURL().split(",")[1];
            });
            await page.getByLabel("选择要转换的图片").setInputFiles(["alpha.png", "second.png"].map((name) => ({
                name, mimeType: "image/png", buffer: Buffer.from(base64, "base64"),
            })));
            await page.getByRole("button", { name: "开始转换" }).click();
            const download = page.getByRole("link", { name: "下载所选结果" });
            const sampleResult = () => download.evaluate(async (link: HTMLAnchorElement) => {
                const blob = await (await fetch(link.href)).blob();
                const bitmap = await createImageBitmap(blob);
                const canvas = document.createElement("canvas");
                canvas.width = bitmap.width;
                canvas.height = bitmap.height;
                const context = canvas.getContext("2d")!;
                context.drawImage(bitmap, 0, 0);
                const pixel = Array.from(context.getImageData(bitmap.width - 1, 0, 1, 1).data);
                return { type: blob.type, width: canvas.width, height: canvas.height, pixel };
            });
            expect(await sampleResult()).toEqual({ type: "image/png", width: 80, height: 40, pixel: [0, 0, 0, 0] });
            await page.getByRole("button", { name: /second.png.*(?:B|字节)/ }).click();
            expect(await download.getAttribute("download")).toBe("second.png");

            await page.getByRole("combobox", { name: "输出格式" }).click();
            await page.getByRole("option", { name: "JPEG" }).click();
            const targetWidth = page.getByRole("spinbutton", { name: "目标宽度" });
            await targetWidth.fill("40");
            await targetWidth.press("Tab");
            await page.getByRole("button", { name: "开始转换" }).click();
            await page.locator('a[download="alpha.jpg"]').waitFor();
            const jpeg = await sampleResult();
            expect(jpeg).toMatchObject({ type: "image/jpeg", width: 40, height: 20 });
            expect(jpeg.pixel).toEqual([255, 255, 255, 255]);

            await page.getByRole("combobox", { name: "输出格式" }).click();
            await page.getByRole("option", { name: "WebP" }).click();
            await page.getByRole("button", { name: "开始转换" }).click();
            await page.locator('a[download="alpha.webp"]').waitFor();
            expect(await sampleResult()).toMatchObject({ type: "image/webp", width: 40, height: 20, pixel: [0, 0, 0, 0] });
        } finally { await browser.close(); }
    } finally { server.stop(true); }
}, 20_000);
