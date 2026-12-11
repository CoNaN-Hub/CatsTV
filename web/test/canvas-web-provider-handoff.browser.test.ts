import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { chromium, type Browser, type Page } from "playwright";

let browser: Browser;
let server: ReturnType<typeof Bun.serve>;

beforeAll(async () => {
    const build = await Bun.build({ entrypoints: [`${import.meta.dir}/fixtures/canvas-web-provider-handoff-harness.tsx`], target: "browser", define: {
        "process.env.NODE_ENV": '"production"',
    }, plugins: [{ name: "source", setup(builder) {
        builder.onResolve({ filter: /^@\// }, args => ({ path: Bun.resolveSync(`../src/${args.path.slice(2)}`, import.meta.dir) }));
    } }] });
    if (!build.success) throw new Error(build.logs.join("\n"));
    const js = await build.outputs.find(output => output.path.endsWith(".js"))!.text();
    const css = await build.outputs.find(output => output.path.endsWith(".css"))!.text();
    server = Bun.serve({ port: 0, fetch(request) {
        const path = new URL(request.url).pathname;
        if (path === "/harness.js") return new Response(js, { headers: { "Content-Type": "application/javascript" } });
        if (path === "/harness.css") return new Response(css, { headers: { "Content-Type": "text/css" } });
        return new Response('<meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/harness.css"><div id="root"></div><script type="module" src="/harness.js"></script>', { headers: { "Content-Type": "text/html" } });
    } });
    const executablePath = [process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].find((item): item is string => Boolean(item && existsSync(item)));
    browser = await chromium.launch({ executablePath, headless: true });
}, 30000);

afterAll(async () => { server?.stop(true); await browser?.close(); }, 30000);

const operations = (page: Page) => page.evaluate(() => (window as Window & { handoffOperations?: unknown[] }).handoffOperations);

test("browser handoff preserves fixed official destinations and requires explicit copy and import", async () => {
    const page = await browser.newPage({ viewport: { width: 390, height: 850 } });
    page.setDefaultTimeout(5000);
    try {
        await page.goto(server.url.toString());
        const gemini = page.getByRole("link", { name: "打开 Gemini 网页" });
        expect(await gemini.getAttribute("href")).toBe("https://gemini.google.com/");
        expect(await gemini.getAttribute("rel")).toContain("noreferrer");
        expect(await operations(page)).toEqual([]);
        await page.getByRole("button", { name: "复制提示词" }).click();
        expect(await operations(page)).toEqual([{ type: "copy", value: " 合成提示词 & 数据\n第二行 " }]);
        await gemini.click();

        const input = page.getByLabel("选择结果文件", { exact: true });
        const result = page.getByLabel("粘贴文本结果", { exact: true });
        const filesButton = page.getByRole("button", { name: "导入素材" });
        const textButton = page.getByRole("button", { name: "导入文本" });
        expect(await filesButton.isDisabled()).toBe(true);
        expect(await textButton.isDisabled()).toBe(true);
        await input.setInputFiles({ name: "output.png", mimeType: "image/png", buffer: Buffer.from("image bytes") });
        await result.fill("文本结果\n段落 2");
        expect(await operations(page)).toHaveLength(2);
        await filesButton.click();
        await page.getByText("已导入素材", { exact: true }).waitFor();
        await textButton.click();
        await page.getByText("已导入文本", { exact: true }).waitFor();
        expect(await operations(page)).toEqual([
            { type: "copy", value: " 合成提示词 & 数据\n第二行 " },
            { type: "open", value: "https://gemini.google.com/" },
            { type: "files", provider: "gemini-web", value: ["output.png/image bytes"] },
            { type: "text", provider: "gemini-web", value: "文本结果\n段落 2" },
        ]);

        await result.fill("不应传到另一个渠道");
        await page.getByRole("button", { name: "Flow 标签页" }).click();
        const flow = page.getByRole("link", { name: "打开 Google Flow" });
        expect(await flow.getAttribute("href")).toBe("https://flow.google.com/");
        expect(await result.inputValue()).toBe("");
        await flow.click();
        await result.fill("不应传到另一个画布");
        await page.getByRole("button", { name: "画布 B", exact: true }).click();
        await page.getByText("导入到画布乙", { exact: true }).waitFor();
        expect(await result.inputValue()).toBe("");
        expect(await operations(page)).toHaveLength(5);
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    } finally {
        await page.close();
    }
}, 30000);
