import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { chromium, type Locator } from "playwright";
import { buildAssistantBrowserHarness } from "./helpers/build-assistant-browser-harness";

// Measure the pixels Chromium actually paints, not just the presence of SVG paths.
// Each probe sits at the centre of a two-second section of the generated WAV.
async function heights(wave: Locator, seconds: number) {
    const png = await wave.screenshot();
    return wave.page().evaluate(
        async ({ data, seconds }) => {
            const image = await createImageBitmap(await (await fetch("data:image/png;base64," + data)).blob());
            const canvas = document.createElement("canvas");
            canvas.width = image.width;
            canvas.height = image.height;
            const ctx = canvas.getContext("2d")!;
            ctx.drawImage(image, 0, 0);
            return [1, 3, 5].map((t) => {
                const pixels = ctx.getImageData(Math.round((t * image.width) / seconds), 0, 1, image.height).data;
                let outer = 0,
                    inner = 0;
                for (let i = 0; i < pixels.length; i += 4) {
                    if (pixels[i] > 60) outer++;
                    if (pixels[i] > 110) inner++;
                }
                return { outer: outer / image.height, inner: inner / image.height };
            });
        },
        { data: png.toString("base64"), seconds },
    );
}

function check([silent, loud, soft]: Awaited<ReturnType<typeof heights>>) {
    expect(silent.outer).toBeLessThan(0.09);
    expect(loud.outer).toBeGreaterThan(0.75);
    expect(loud.inner).toBeGreaterThan(0.6);
    expect(loud.inner).toBeLessThan(loud.outer);
    expect(soft.outer).toBeGreaterThan(0.15);
    expect(soft.outer).toBeLessThan(0.36);
}

test("真实 WAV 解码后在音频卡片、序列缩略图和时间线按成片时长与入点绘制双层波形", async () => {
    const build = await buildAssistantBrowserHarness(import.meta.dir + "/fixtures/canvas-audio-waveform-harness.tsx");
    if (!build.success) throw new Error(build.logs.join("\n"));
    const script = await build.outputs.find((item) => item.path.endsWith(".js"))!.text();
    const css = await build.outputs.find((item) => item.path.endsWith(".css"))!.text();
    const chrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
    const executablePath = [process.env.CHROME_PATH, chromium.executablePath(), chrome].find((p) => p && existsSync(p));
    const browser = await chromium.launch({ headless: true, executablePath });
    try {
        const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
        page.setDefaultTimeout(6000);
        const errors: string[] = [];
        page.on("pageerror", (e) => errors.push(e.message));
        await page.route("**/*", (route) =>
            route.request().resourceType() === "document"
                ? route.fulfill({ contentType: "text/html", body: '<!doctype html><meta charset="utf-8"><style>*{box-sizing:border-box}body{color:#eee;background:#171717}</style><main id="root"></main>' })
                : route.abort(),
        );
        await page.goto("http://waveform.test/");
        await page.addStyleTag({ content: css });
        await page.addScriptTag({ type: "module", content: script });
        const card = page.locator(".audio-scrub .audio-wave");
        const sequence = page.locator(".seq-inline .seq-wave .audio-wave");
        const original = await heights(card, 53);
        const compact = await heights(sequence, 6);
        check(original);
        check(compact);
        await page.getByRole("button", { name: "去编辑" }).click();
        const clip = page.getByRole("button", { name: "合成音频", exact: true });
        const timeline = clip.locator(".audio-wave");
        expect(await clip.textContent()).toContain("00:06");
        expect((await clip.boundingBox())!.width).toBeCloseTo(480, 0);
        const editor = await heights(timeline, 6);
        check(editor);
        await clip.click();
        const input = page.getByLabel("入点（秒）");
        await input.fill("6");
        await input.blur();
        const [loud, soft, silent] = await heights(timeline, 6);
        check([silent, loud, soft]);
        await page.getByRole("button", { name: "关闭编辑器" }).click();
        const compactTrim = await heights(sequence, 6);
        check([compactTrim[2], compactTrim[0], compactTrim[1]]);
        expect(await heights(card, 53)).toEqual(original);
        expect(errors).toEqual([]);
    } finally {
        await browser.close();
    }
}, 30000);
