import { afterAll, beforeAll, expect, test } from "bun:test";
import { readPsd } from "ag-psd";
import { unzipSync } from "fflate";
import { chromium, type Browser, type Page } from "playwright";

let browser: Browser;
let script: string;
let styles: string;

beforeAll(async () => {
    const fixture = import.meta.dir + "/fixtures/artwork-layers-harness.tsx";
    const stubs = new Set([
        "@/services/tool-generation/model-policy", "@/services/tool-generation/tool-channels",
        "@/services/tool-generation/bridge", "@/services/api/resources", "@/services/desktop-media-save",
        "../atelier/transfer", "../tools-delivery",
    ]);
    const build = await Bun.build({
        entrypoints: [fixture], target: "browser",
        define: { "import.meta.env": "{}", "process.env.NODE_ENV": '"production"' },
        plugins: [{ name: "local-tool", setup(builder) {
            builder.onResolve({ filter: /.*/ }, args => {
                if (stubs.has(args.path)) return { path: fixture };
                if (args.path.startsWith("@/")) return { path: Bun.resolveSync("../src/" + args.path.slice(2), import.meta.dir) };
            });
        } }],
    });
    if (!build.success) throw new Error(build.logs.join("\n"));
    script = await build.outputs.find(output => output.path.endsWith(".js"))!.text();
    styles = await build.outputs.find(output => output.path.endsWith(".css"))!.text();
    browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
}, 30_000);

afterAll(async () => { await browser?.close(); });

async function open(search = "") {
    const page = await browser.newPage({ viewport: { width: 1080, height: 800 } });
    page.setDefaultTimeout(4500);
    await page.route("**/*", route => route.request().isNavigationRequest()
        ? route.fulfill({ contentType: "text/html", body: '<!doctype html><div id="root"></div><output id="calls"></output>' })
        : route.abort());
    await page.goto("http://localhost/" + search);
    await page.addStyleTag({ content: styles });
    await page.addScriptTag({ content: script, type: "module" });
    return page;
}

async function download(page: Page, label: string) {
    const result = page.waitForEvent("download");
    await page.getByRole("button", { name: label }).click();
    const file = await result;
    const data = await Bun.file(await file.path()).bytes();
    await file.delete();
    return data;
}

test("画布原图经确认才提交，蒙版图层按原坐标预览、导出和送回", async () => {
    const page = await open();
    try {
        const button = (name: string) => page.getByRole("button", { name, exact: true });
        const calls = page.locator("#calls");
        await page.getByAltText("原图预览").waitFor();
        await button("识别前景 · 1 次识图").click();
        expect(await calls.textContent()).toBe("");
        await button("确认识图").click();
        await button("开始拆分 · 2 次图像任务").waitFor();
        const draft = page.getByRole("textbox", { name: "前景元素" });
        expect(await draft.inputValue()).toBe("红色标志");
        await draft.fill("背景");
        expect(await button("开始拆分").isDisabled()).toBe(true);
        await draft.fill("左侧\n左侧");
        expect(await button("开始拆分").isDisabled()).toBe(true);
        await draft.fill("红色标志");
        await button("开始拆分 · 2 次图像任务").click();
        expect(await calls.textContent()).toBe("canvas-A/text/source");
        await button("确认拆分").click();
        await page.getByText("已生成 2 个图层。").waitFor();
        expect(await calls.textContent()).toBe("canvas-A/text/source,canvas-A/image/source,canvas-A/image/source");
        const background = page.getByRole("checkbox", { name: "显示背景" });
        await background.uncheck();
        expect(await page.getByAltText("背景").count()).toBe(0);
        await button("红色标志").click();
        await page.getByAltText("红色标志").waitFor();
        const psd = readPsd(await download(page, "导出分层 PSD"), { skipCompositeImageData: true, skipLayerImageData: true, skipThumbnail: true });
        expect(psd.children?.map(layer => [layer.name, !!layer.hidden, layer.left, layer.top])).toEqual([
            ["背景", true, 0, 0], ["红色标志", false, 4, 2],
        ]);
        const pngs = unzipSync(await download(page, "导出 PNG 包"));
        expect(Object.keys(pngs).sort()).toEqual(["01-背景.png", "02-红色标志.png"]);
        const sample = await page.evaluate(async (bytes) => {
            const bitmap = await createImageBitmap(new Blob([new Uint8Array(bytes)]));
            const context = document.createElement("canvas").getContext("2d")!;
            context.drawImage(bitmap, 0, 0);
            const pixel = (x: number, y: number) => Array.from(context.getImageData(x, y, 1, 1).data);
            return [bitmap.width, bitmap.height, pixel(0, 0), pixel(4, 2)];
        }, Array.from(pngs["02-红色标志.png"]));
        expect(sample).toEqual([24, 16, [0, 0, 0, 0], [255, 0, 0, 255]]);
        await button("发送可见图层到画布").click();
        await page.getByText("/canvas/canvas-A?files=01-红色标志.png", { exact: true }).waitFor();
    } finally { await page.close(); }
}, 20_000);

test("本地上传后可空列表发起一次多层任务，重新拆分后可恢复可见性", async () => {
    const page = await open("?upload&native");
    try {
        await page.locator('input[type="file"]').evaluate(async (input: HTMLInputElement) => {
            const canvas = document.createElement("canvas");
            canvas.width = 24;
            canvas.height = 16;
            const image = await new Promise<Blob>(resolve => canvas.toBlob(blob => resolve(blob!)));
            const data = new DataTransfer();
            data.items.add(new File([image], "输入.png", { type: "image/png" }));
            input.files = data.files;
            input.dispatchEvent(new Event("change", { bubbles: true }));
        });
        await page.getByAltText("原图预览").waitFor();
        await page.getByText("开始拆分 · 1 次图像任务", { exact: true }).click();
        await page.getByText("确认拆分", { exact: true }).click();
        await page.getByText("已生成 2 个图层。").waitFor();
        expect(await page.locator("#calls").textContent()).toBe("upload/image/uploaded");
        expect(await page.getByText("发送可见图层到画布").count()).toBe(0);
        const background = page.getByRole("checkbox", { name: "显示背景" });
        await background.uncheck();
        await page.getByText("重新拆分 · 1 次图像任务", { exact: true }).click();
        await page.getByText("确认拆分", { exact: true }).click();
        await page.getByText("恢复上一版", { exact: true }).click();
        expect(await background.isChecked()).toBe(false);
        await page.setViewportSize({ width: 390, height: 720 });
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    } finally { await page.close(); }
}, 18_000);
