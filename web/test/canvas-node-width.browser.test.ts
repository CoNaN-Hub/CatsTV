import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { chromium, type Browser, type Locator, type Page } from "playwright";
import { productCss } from "./fixtures/product-css";

let browser: Browser;
let server: ReturnType<typeof Bun.serve>;

beforeAll(async () => {
    const bundle = await Bun.build({
        entrypoints: [import.meta.dir + "/fixtures/canvas-node-width-harness.tsx"],
        target: "browser",
        define: { "import.meta.env.DEV": "false", "import.meta.env.PROD": "true", "import.meta.env.MODE": '"production"', "import.meta.env.VITE_CANVAS_LOCAL_MODE": '"true"', "import.meta.env.VITE_CANVAS_BACKEND_URL": '"/api"', "process.env.NODE_ENV": '"production"' },
        plugins: [{ name: "aliases", setup(builder) {
            builder.onResolve({ filter: /^@\/components\/model-logo$/ }, () => ({ path: "model-logo", namespace: "test-icons" }));
            builder.onLoad({ filter: /.*/, namespace: "test-icons" }, () => ({ contents: "export function ModelLogo() { return null; }", loader: "js" }));
            builder.onResolve({ filter: /^@\// }, args => ({ path: Bun.resolveSync("../src/" + args.path.slice(2), import.meta.dir) }));
        } }],
    });
    if (!bundle.success) throw new Error(bundle.logs.join("\n"));
    const js = await bundle.outputs.find(output => output.path.endsWith(".js"))!.text();
    const bundledStyles = await Promise.all(bundle.outputs.filter(output => output.path.endsWith(".css")).map(output => output.text()));
    const css = await productCss() + "\n" + bundledStyles.join("\n");
    server = Bun.serve({ port: 0, fetch(request) {
        const path = new URL(request.url).pathname;
        if (path === "/harness.js") return new Response(js, { headers: { "Content-Type": "text/javascript" } });
        if (path === "/harness.css") return new Response(css, { headers: { "Content-Type": "text/css" } });
        return new Response('<!doctype html><link rel="stylesheet" href="/harness.css"><div id="root"></div><script type="module" src="/harness.js"></script>', {
            headers: { "Content-Type": "text/html" },
        });
    } });
    const executablePath = [process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].find((path): path is string => Boolean(path && existsSync(path)));
    browser = await chromium.launch({ headless: true, executablePath });
}, 60_000);

afterAll(async () => { await browser?.close(); server?.stop(true); });

test("generated documents fit their cards and keep editable source, Word tables and plain text in sync", async () => {
    const page = await browser.newPage({ viewport: { width: 1100, height: 850 } });
    page.setDefaultTimeout(3500);
    await page.addInitScript(() => {
        Object.defineProperty(navigator, "clipboard", { value: {
            writeText: async (text: string) => document.body.setAttribute("data-fallback", text),
            write: async ([item]: ClipboardItem[]) => {
                for (const type of item.types) {
                    const text = await (await item.getType(type)).text();
                    document.body.setAttribute(type.endsWith("html") ? "data-html" : "data-plain", text);
                }
            },
        } });
    });
    try {
        await page.goto(new URL("?type=document&dark", server.url).toString());
        const card = page.locator('[data-node-id="document"]');
        await card.getByRole("heading", { name: "那班车" }).waitFor();
        expect(await card.locator("tbody td").count()).toBe(6);
        expect(await card.locator("li").count()).toBe(2);
        expect(await card.locator("td strong").innerText()).toBe("望向窗外");
        expect(await card.locator("li").last().evaluate(el => el.getBoundingClientRect().bottom <= el.closest("[data-node-id]")!.getBoundingClientRect().bottom)).toBe(true);
        expect(await card.locator("td").first().evaluate(el => getComputedStyle(el).userSelect)).toBe("text");
        const paragraph = (await card.locator("p").first().boundingBox())!;
        await page.mouse.move(paragraph.x + 1, paragraph.y + 10);
        await page.mouse.down();
        await page.mouse.move(paragraph.x + 120, paragraph.y + 10, { steps: 4 });
        await page.mouse.up();
        expect(await page.evaluate(() => window.getSelection()?.toString())).toContain("傍晚的咖啡厅");
        await card.getByRole("button", { name: "放大编辑文本" }).click();
        const preview = page.locator(".doc-preview");
        await preview.locator("table").waitFor();
        await page.getByRole("button", { name: "复制全文" }).click();
        await page.waitForSelector("body[data-plain][data-html]");
        expect(await page.locator("body").getAttribute("data-plain")).toContain("段落\t画面\t声音\n开场\t");
        const html = await page.locator("body").getAttribute("data-html");
        expect(html).toContain("<table");
        expect(html).toContain("border-collapse: collapse");
        expect(html).toContain("<strong>望向窗外</strong>");
        await page.evaluate(() => Object.defineProperty(window, "ClipboardItem", { value: undefined }) && null);
        await page.getByRole("button", { name: "复制全文" }).click();
        await page.waitForSelector("body[data-fallback]");
        expect(await page.locator("body").getAttribute("data-fallback")).toEqual(await page.locator("body").getAttribute("data-plain"));
        await page.getByRole("button", { name: "编辑原文" }).click();
        const source = page.locator(".canvas-document .ProseMirror");
        await source.click();
        await page.keyboard.press("ControlOrMeta+End");
        await page.keyboard.insertText("追加备注。");
        await page.getByRole("button", { name: "排版预览" }).click();
        expect(await preview.innerText()).toContain("追加备注。");
        await page.getByRole("button", { name: "保存", exact: true }).click();
        await page.getByRole("button", { name: "关闭文本编辑器" }).click();
        expect(await card.innerText()).toContain("追加备注。");
        expect(await card.locator("tbody td").count()).toBe(6);
        const input = new URL("?type=document", server.url);
        input.searchParams.set("content", "# 引用\n![图像](https://example.invalid/example.png)\n<img src='https://example.invalid/raw.png'>");
        await page.goto(input.toString());
        await card.getByRole("heading", { name: "引用" }).waitFor();
        expect(await card.locator("img").count()).toBe(0);
        const plain = "近景    无对白\n\n  画面渐暗。";
        input.searchParams.set("content", plain);
        await page.goto(input.toString());
        expect(await card.locator("[data-canvas-selectable-text]").innerText()).toBe(plain);
    } finally { await page.close(); }
}, 20_000);

async function drag(page: Page, grip: Locator, dx: number, dy: number) {
    const box = await grip.boundingBox({ timeout: 1500 });
    if (!box) throw new Error("未找到可拖动的宽度手柄");
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx, y + dy, { steps: 6 });
    await page.mouse.up();
}

test("dragging a compact image corner does not snap to the larger result size", async () => {
    const page = await browser.newPage({ viewport: { width: 1150, height: 850 } });
    try {
        await page.goto(new URL("?type=image&compact", server.url).toString());
        const node = page.locator('[data-canvas-node-type="image"]');
        await node.waitFor();
        const initial = (await node.boundingBox())!;
        const corner = node.locator('[class~="-right-[14px]"][class~="-bottom-[14px]"]');
        await drag(page, corner, -14, -14);
        const resized = (await node.boundingBox())!;
        expect(resized.width).toBeLessThanOrEqual(initial.width);
        expect(resized.height).toBeLessThanOrEqual(initial.height);
        expect(resized.x).toBe(initial.x);
        expect(resized.y).toBe(initial.y);
    } finally { await page.close(); }
}, 10_000);

test("text fits legacy manual cards and protects the extra space from an explicit resize", async () => {
    const page = await browser.newPage({ viewport: { width: 1150, height: 850 } });
    try {
        await page.goto(new URL("?type=text", server.url).toString());
        const frame = page.locator('[data-node-id="frame"]');
        const long = page.locator('[data-node-id="long-text"]');
        const short = page.locator('[data-node-id="short-text"]');
        await long.getByRole("heading", { name: "制作方案" }).waitFor();
        const initial = (await long.boundingBox())!;
        const richBody = (await long.locator("ul").boundingBox())!;
        const anchor = (await page.locator('[data-test-anchor="long-text"]').boundingBox())!;
        expect(richBody.y + richBody.height).toBeLessThan(initial.y + initial.height);
        expect(initial.height).toBeGreaterThan(240 * 0.75);
        expect(initial.width).toBeCloseTo(340 * 0.75, 1);
        expect(anchor.y).toBeCloseTo(initial.y + initial.height / 2, 1);
        expect(anchor.x).toBeCloseTo(initial.x + initial.width, 1);

        const empty = (await short.boundingBox())!;
        await page.getByRole("button", { name: "输入长文本" }).click();
        const typed = (await short.boundingBox())!;
        const enclosing = (await frame.boundingBox())!;
        expect(typed.y).toBeCloseTo(empty.y, 1);
        expect(typed.height).toBeGreaterThan(empty.height);
        expect(enclosing.y + enclosing.height).toBeGreaterThan(typed.y + typed.height);
        const body = short.locator(".canvas-text-body");
        expect(await body.evaluate(element => element.scrollHeight <= element.clientHeight + 1)).toBe(true);

        await page.getByRole("button", { name: "输入短文本" }).click();
        expect((await short.boundingBox())!.height).toBeLessThan(empty.height);
        await page.getByRole("button", { name: "输入长文本" }).click();

        const corner = short.locator('[class~="-right-[14px]"][class~="-bottom-[14px]"]');
        await drag(page, corner, 16, 45);
        const manuallySized = (await short.boundingBox())!;
        expect(manuallySized.height).toBeCloseTo(typed.height + 45, 1);
        await page.getByRole("button", { name: "输入短文本" }).click();
        expect((await short.boundingBox())!.height).toBeCloseTo(manuallySized.height, 1);
        expect(await body.evaluate(element => element.scrollHeight <= element.clientHeight + 1)).toBe(true);
    } finally { await page.close(); }
}, 10_000);

test("top corners keep the opposite edges anchored when wrapped text limits the height", async () => {
    for (const side of ["left", "right"] as const) {
        const page = await browser.newPage({ viewport: { width: 1150, height: 850 } });
        try {
            await page.goto(new URL("?type=text", server.url).toString());
            const node = page.locator('[data-node-id="long-text"]');
            await node.getByRole("heading", { name: "制作方案" }).waitFor();
            const initial = (await node.boundingBox())!;
            const grip = node.locator(`[class~="-${side}-[14px]"][class~="-top-[14px]"]`);
            await drag(page, grip, side === "left" ? 26 : -26, 65);
            const resized = (await node.boundingBox())!;
            expect(resized.width).toBeCloseTo(initial.width - 26, 1);
            expect(resized.y + resized.height).toBeCloseTo(initial.y + initial.height, 1);
            if (side === "left") expect(resized.x + resized.width).toBeCloseTo(initial.x + initial.width, 1);
            else expect(resized.x).toBeCloseTo(initial.x, 1);
            expect(resized.height).toBeGreaterThanOrEqual(initial.height);
        } finally { await page.close(); }
    }
}, 10_000);

for (const [type, ratio] of [["image", 1], ["video", 16 / 9]] as const) {
    test(`${type} 刚加入时宽高正确，左右拖动各自固定另一侧`, async () => {
        const page = await browser.newPage({ viewport: { width: 1150, height: 720 } });
        page.on("pageerror", error => console.error(error.message));
        try {
            await page.goto(new URL(`?type=${type}`, server.url).toString());
            const node = page.locator(`[data-canvas-node-type="${type}"]`);
            await node.waitFor({ timeout: 4500 });
            const initial = (await node.boundingBox())!;
            expect(initial.width / initial.height).toBeCloseTo(ratio, 2);

            await drag(page, node.getByRole("button", { name: "从右侧调整宽度" }), 72, 38);
            const fromRight = (await node.boundingBox())!;
            expect(fromRight.x).toBeCloseTo(initial.x, 1);
            expect(fromRight.width).toBeCloseTo(initial.width + 72, 1);
            expect(fromRight.y).toBeCloseTo(initial.y, 1);
            expect(fromRight.height).toBeCloseTo(initial.height, 1);

            await drag(page, node.getByRole("button", { name: "从左侧调整宽度" }), -52, 29);
            const fromLeft = (await node.boundingBox())!;
            expect(fromLeft.x).toBeCloseTo(fromRight.x - 52, 1);
            expect(fromLeft.x + fromLeft.width).toBeCloseTo(fromRight.x + fromRight.width, 1);
            expect(fromLeft.y).toBeCloseTo(initial.y, 1);
            expect(fromLeft.height).toBeCloseTo(initial.height, 1);
        } finally { await page.close(); }
    }, 10_000);

    test(`${type} 调整结果节点后仍按素材原比例显示`, async () => {
        const page = await browser.newPage({ viewport: { width: 1150, height: 720 } });
        page.on("pageerror", error => console.error(error.message));
        try {
            await page.goto(new URL(`?type=${type}&result`, server.url).toString());
            const node = page.locator(`[data-canvas-node-type="${type}"]`);
            const media = node.locator("img");
            await media.waitFor({ timeout: 4500 });
            if (type === "image") {
                expect(await node.locator("[data-node-width-handle]").count()).toBe(0);
                for (const corner of ["bottom-right", "top-left", "bottom-left", "top-right"]) {
                    const before = (await node.boundingBox())!;
                    const left = corner.endsWith("left"), top = corner.startsWith("top");
                    await drag(page, node.locator(`[data-resize-corner="${corner}"]`), left ? -15 : 15, top ? -8 : 8);
                    const after = (await node.boundingBox())!;
                    expect(after.width).toBeGreaterThan(before.width);
                    expect(after.width / after.height).toBeCloseTo(2, 2);
                    expect(after.x + (left ? after.width : 0)).toBeCloseTo(before.x + (left ? before.width : 0), 1);
                    expect(after.y + (top ? after.height : 0)).toBeCloseTo(before.y + (top ? before.height : 0), 1);
                }
            } else {
                await drag(page, node.getByRole("button", { name: "从右侧调整宽度" }), 120, -30);
            }
            const source = await media.evaluate((element: HTMLImageElement) => ({
                fit: getComputedStyle(element).objectFit,
                ratio: element.naturalWidth / element.naturalHeight,
            }));
            expect(source).toEqual({ fit: "contain", ratio: 2 });
        } finally { await page.close(); }
    }, 10_000);
}
