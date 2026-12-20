import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { chromium, type Browser } from "playwright";
import { productCss } from "./fixtures/product-css";

let browser: Browser;
let server: ReturnType<typeof Bun.serve>;

beforeAll(async () => {
    const bundle = await Bun.build({
        entrypoints: [import.meta.dir + "/fixtures/canvas-inline-node-editor-harness.tsx"],
        target: "browser",
        define: {
            "import.meta.env.DEV": "false",
            "import.meta.env.PROD": "true",
            "import.meta.env.MODE": '"production"',
            "import.meta.env.VITE_CANVAS_LOCAL_MODE": '"true"',
            "import.meta.env.VITE_CANVAS_BACKEND_URL": '"/api"',
            "process.env.NODE_ENV": '"production"',
        },
        plugins: [{ name: "source", setup(builder) {
            builder.onResolve({ filter: /^@\/components\/model-logo$/ }, () => ({ path: "model-logo", namespace: "test-icons" }));
            builder.onLoad({ filter: /.*/, namespace: "test-icons" }, () => ({ contents: "export function ModelLogo() { return null; }", loader: "js" }));
            builder.onResolve({ filter: /^@\// }, args => ({ path: Bun.resolveSync("../src/" + args.path.slice(2), import.meta.dir) }));
        } }],
    });
    if (!bundle.success) throw new Error(bundle.logs.join("\n"));
    const script = bundle.outputs.find(output => output.path.endsWith(".js"))!;
    const css = (await productCss()) + (await Promise.all(bundle.outputs.filter(output => output.path.endsWith(".css")).map(output => output.text()))).join("\n");
    const avatars = new Map(bundle.outputs.filter(output => output.path.endsWith(".png"))
        .map(output => ["/" + output.path.split("/").at(-1), output]));
    server = Bun.serve({ port: 0, fetch(request) {
        const path = new URL(request.url).pathname;
        if (path === "/harness.js") return new Response(script, { headers: { "Content-Type": "application/javascript" } });
        if (path === "/harness.css") return new Response(css, { headers: { "Content-Type": "text/css" } });
        const avatar = avatars.get(path);
        if (avatar) return new Response(avatar, { headers: { "Content-Type": "image/png" } });
        if (path.startsWith("/api/")) return Response.json({ code: 0, data: { items: [], providers: [] } });
        return new Response('<!doctype html><link rel="stylesheet" href="/harness.css"><div id="root"></div><script type="module" src="/harness.js"></script>', { headers: { "Content-Type": "text/html" } });
    } });
    const executablePath = [process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].find((path): path is string => Boolean(path && existsSync(path)));
    browser = await chromium.launch({ headless: true, executablePath });
}, 60_000);

afterAll(async () => { await browser?.close(); server?.stop(true); });

test("Lovart 回执到达后，取消选中和再次收起编辑器仍可见实时动效与计时", async () => {
    const page = await browser.newPage();
    page.setDefaultTimeout(6000);
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.stack || error.message));
    try {
        await page.route("**/*", route => new URL(route.request().url()).origin === server.url.origin ? route.continue() : route.abort());
        await page.goto(`${server.url}?mode=image&local-run`);
        const card = page.locator('[data-node-id="sample"]');
        const editor = card.locator("[data-canvas-node-inline-editor]");
        const progress = card.getByRole("status", { name: "Lovart · 生成中" });
        await card.getByRole("button", { name: "写图片提示词" }).click();
        await editor.waitFor();
        await page.getByRole("button", { name: "模拟回执并取消选中" }).click();
        await progress.waitFor();
        expect(await card.getAttribute("data-node-selected")).toBe("false");
        expect(await card.getByRole("button", { name: "交给 Agent" }).count()).toBe(0);
        expect(await progress.locator('[data-generation-scene="image"]').isVisible()).toBe(true);
        await progress.getByText(/已用 [1-9]\d*秒/).waitFor();
        const scene = await progress.locator('[data-generation-scene="image"]').elementHandle();
        for (const state of ["pending", "running", "pending"]) {
            await page.getByRole("button", { name: "切换取回状态" }).click();
            expect(await card.locator("[data-native-creation-state]").getAttribute("data-native-creation-state")).toBe(state);
            expect(await scene!.evaluate(element => element.isConnected)).toBe(true);
            expect(await progress.textContent()).toContain("16:9 · 2K");
            expect(await progress.textContent()).not.toContain("已用 0秒");
        }
        await progress.dblclick();
        await editor.getByRole("button", { name: "关闭创作面板" }).click();
        await progress.getByText("youchuan/midjourney").waitFor();
        expect(await progress.textContent()).not.toContain("已用 0秒");
        await page.getByRole("button", { name: "载入上一版" }).click();
        const previous = card.getByRole("img", { name: "Sample" });
        await previous.evaluate(image => (image as HTMLImageElement).decode());
        expect(await previous.isVisible()).toBe(true);
        expect(await progress.isVisible()).toBe(true);
        expect(await progress.textContent()).toContain("16:9 · 2K");
        expect(errors).toEqual([]);
    } finally { await page.close(); }
}, 20_000);

for (const [mode, label] of Object.entries({ text: "文本正文", image: "图片提示词", video: "视频提示词", audio: "音频提示词" })) {
    test(`${mode} opens in the selected card by double click or button and Escape closes it`, async () => {
        const page = await browser.newPage();
        page.setDefaultTimeout(6_000);
        const errors: string[] = [];
        page.on("pageerror", error => errors.push(error.message));
        await page.route("**/*", route => new URL(route.request().url()).origin === server.url.origin ? route.continue() : route.abort());
        try {
            await page.goto(`${server.url}?mode=${mode}`, { waitUntil: "domcontentloaded", timeout: 12_000 });
            const card = page.locator('[data-node-id="sample"]');
            const shell = card.locator(".canvas-node-shell");
            const editor = card.locator("[data-canvas-node-inline-editor]");
            const starter = card.locator(`[data-canvas-node-starter="${mode}"]`);
            const agentAction = starter.getByRole("button", { name: "交给 Agent", exact: true });
            await starter.waitFor();
            expect(await agentAction.evaluate(button => getComputedStyle(button).pointerEvents)).toBe("auto");
            const avatar = starter.locator("img");
            await avatar.evaluate(image => (image as HTMLImageElement).decode());
            const avatarBox = (await avatar.boundingBox())!;
            expect(avatarBox.y + avatarBox.height).toBeLessThanOrEqual((await agentAction.boundingBox())!.y);
            const idleLook = await shell.evaluate(element => ({
                background: getComputedStyle(element).backgroundColor,
                rim: getComputedStyle(element).borderColor,
            }));
            await shell.click({ position: { x: 25, y: 40 } });
            expect(await card.getAttribute("data-node-selected")).toBe("true");
            expect(await shell.evaluate(element => getComputedStyle(element).borderColor)).not.toBe(idleLook.rim);
            expect(await page.getByRole("textbox", { name: label, exact: true }).count()).toBe(0);
            await agentAction.click();
            expect(await page.getByTestId("agent-handoff").textContent()).toBe("sample");
            expect(await editor.count()).toBe(0);
            await shell.dblclick({ position: { x: 25, y: 40 } });
            const input = editor.getByRole("textbox", { name: label, exact: true });
            await input.waitFor();
            expect(await shell.evaluate(element => getComputedStyle(element).backgroundColor)).not.toBe(idleLook.background);
            await input.evaluate(element => {
                if (document.activeElement !== element) throw new Error("The inline editor did not receive focus");
            });
            // The async estimate adds a row and moves the settings trigger.
            if (mode === "image" || mode === "video") {
                await editor.locator(".canvas-node-composer-submit-cost").waitFor();
            }
            const frame = (await shell.boundingBox())!;
            const inputBox = (await input.boundingBox())!;
            expect(inputBox.height).toBeGreaterThan(40);
            expect(inputBox.y).toBeGreaterThanOrEqual(frame.y);
            expect(inputBox.y + inputBox.height).toBeLessThanOrEqual(frame.y + frame.height);
            if (mode !== "text") {
                const footer = editor.locator(`[data-canvas-node-prompt-controls="${mode}"]`);
                const footerBox = (await footer.boundingBox())!;
                expect(footerBox.y).toBeGreaterThanOrEqual(inputBox.y + inputBox.height);
                expect(footerBox.y + footerBox.height).toBeLessThanOrEqual(frame.y + frame.height);
                const modelName = mode === "audio" ? "audio-production-studio-test" : `${mode}-test`;
                const modelPicker = footer.getByRole("combobox", { name: "生成模型", exact: true });
                expect(await modelPicker.getAttribute("title")).toBe(modelName);
                const settings = footer.getByRole("button", { name: /^高级设置/ });
                const settingsBox = (await settings.boundingBox())!;
                const modelBox = (await modelPicker.boundingBox())!;
                expect(settingsBox.x + settingsBox.width).toBeLessThanOrEqual(modelBox.x);
                expect(await footer.getByRole("button", { name: "点选连线引用", exact: true }).count()).toBe(0);
                await settings.click();
                const popover = page.locator("[data-canvas-settings-popover]");
                await popover.waitFor();
                const panelBox = (await popover.boundingBox())!;
                expect(panelBox.y + panelBox.height <= settingsBox.y || panelBox.y >= settingsBox.y + settingsBox.height).toBe(true);
                await settings.click();
                await popover.waitFor({ state: "detached" });
                if (mode === "audio") {
                    const more = footer.getByRole("button", { name: "更多工具" });
                    await more.click();
                    const tools = editor.getByRole("group", { name: "提示词工具" });
                    await tools.waitFor({ state: "visible" });
                    expect(await tools.getByRole("group", { name: "提示词字号" }).count()).toBe(0);
                    expect((await input.boundingBox())!.height).toBe(inputBox.height);
                    const toolsBox = (await tools.boundingBox())!;
                    expect(toolsBox.y).toBeGreaterThanOrEqual(frame.y);
                    expect(toolsBox.y + toolsBox.height).toBeLessThanOrEqual(footerBox.y);
                    await more.click();
                    await tools.waitFor({ state: "hidden" });
                }
            }
            await input.press("Escape");
            await editor.waitFor({ state: "detached" });
            expect(await card.getAttribute("data-node-selected")).toBe("true");
            await starter.locator('[data-canvas-node-starter-action="edit"]').click();
            await input.fill("保留的草稿");
            if (mode === "text") {
                await editor.getByRole("button", { name: "完成" }).click();
                await editor.waitFor({ state: "detached" });
                await card.getByText("保留的草稿", { exact: true }).waitFor();
            } else {
                await editor.getByRole("button", { name: "关闭创作面板" }).click();
                await editor.waitFor({ state: "detached" });
                await shell.click({ position: { x: 25, y: 40 } });
                expect(await page.getByRole("textbox", { name: label, exact: true }).count()).toBe(0);
                await starter.locator('[data-canvas-node-starter-action="edit"]').click();
                const draft = await input.evaluate(element => element instanceof HTMLTextAreaElement ? element.value : element.textContent);
                expect(draft).toBe("保留的草稿");
            }
            expect(errors).toEqual([]);
        } finally {
            await page.close();
        }
    }, 20_000);
}
