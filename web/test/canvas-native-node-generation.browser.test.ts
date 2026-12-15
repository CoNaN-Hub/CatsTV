import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { chromium, type Browser } from "playwright";

let browser: Browser;
let server: ReturnType<typeof Bun.serve>;
let submitted: Record<string, unknown> | undefined;
let confirmedLovartJob: string | undefined;
const operations: string[] = [];

beforeAll(async () => {
    const build = await Bun.build({ entrypoints: [`${import.meta.dir}/fixtures/native-node-generation-harness.tsx`], target: "browser", define: {
        "import.meta.env.DEV": "false", "import.meta.env.PROD": "true", "import.meta.env.MODE": '"production"',
        "import.meta.env.VITE_CANVAS_BACKEND_URL": '"/api"', "process.env.NODE_ENV": '"production"',
    }, plugins: [{ name: "fixture", setup(builder) {
        builder.onResolve({ filter: /^@\/components\/model-logo$/ }, () => ({ path: "model-logo", namespace: "icons" }));
        builder.onLoad({ filter: /.*/, namespace: "icons" }, () => ({ contents: "export function ModelLogo() { return null; }", loader: "js" }));
        builder.onResolve({ filter: /^@\/services\/local-workspace-repository$/ }, args => args.importer.endsWith("/use-canvas-native-node-generation.ts")
            ? { path: "save", namespace: "document" } : undefined);
        builder.onLoad({ filter: /.*/, namespace: "document" }, () => ({ contents: "export async function persistCanvasDocument() { await fetch('/save', { method: 'POST' }); }", loader: "js" }));
        builder.onResolve({ filter: /^@\// }, args => ({ path: Bun.resolveSync(`../src/${args.path.slice(2)}`, import.meta.dir) }));
    } }] });
    expect(build.success).toBe(true);
    const js = await build.outputs.find(output => output.path.endsWith(".js"))!.text();
    const css = await build.outputs.find(output => output.path.endsWith(".css"))!.text();
    const ok = (data: unknown) => Response.json({ code: 0, data });
    server = Bun.serve({ port: 0, async fetch(req) {
        const { pathname } = new URL(req.url);
        switch (pathname) {
            case "/harness.js": return new Response(js, { headers: { "Content-Type": "application/javascript" } });
            case "/harness.css": return new Response(css, { headers: { "Content-Type": "text/css" } });
            case "/save": operations.push("save"); return ok({});
            case "/api/assistant/ui-session": return ok({ token: "fixture", expiresAt: new Date(Date.now() + 1800000).toISOString() });
            case "/api/assistant/local-creation/providers/codex": return ok({ available: true, connected: true, imageModels: ["codex-image-fixture"] });
            case "/api/assistant/local-creation/providers/dreamina": return ok({ available: true, connected: true, imageModels: ["5.0"], videoModels: ["seedance2.5"] });
            case "/api/assistant/local-creation/providers/lovart": return ok({ available: true, connected: true });
            case "/api/assistant/local-creation/providers/gemini-web": return ok({ available: true, connected: true, catalogReady: true,
                imageModels: ["Nano Banana 3"], videoModels: ["Gemini Omni 1.2 Flash"] });
            case "/api/assistant/local-creation/providers/google-flow": {
                const musicCatalogPending = req.headers.get("referer")?.includes("music-catalog-pending");
                return ok({ available: true, connected: true, audioConnected: true, automaticTabs: true,
                    flowSettings: true, catalogReady: true, imageModels: ["Nano Banana 2.1"], videoModels: ["Omni 1.2 Flash"],
                    audioModels: musicCatalogPending ? [] : ["Lyria 3.5"] });
            }
            case "/api/assistant/local-creation/jobs/previous-creation/settings": return ok({ model: "Omni 1.2 Flash", ratio: "16:9", resolution: "360p", durationSeconds: 3 });
            case "/api/assistant/local-creation/jobs": {
                submitted = await req.json();
                operations.push("submit");
                if (submitted!.provider === "lovart") {
                    return ok({ id: submitted!.id, provider: "lovart", kind: submitted!.kind, state: "awaiting_confirmation", confirmationCredits: 3 });
                }
                return ok({ id: submitted!.id, provider: submitted!.provider, kind: submitted!.kind, state: "running" });
            }
            case "/api/resources/copied-image": return ok({ resource: { id: "copied-image", kind: submitted?.kind || "image", status: "ready",
                size: 900, width: 200, height: 300, mimeType: "image/png" } });
        }
        if (submitted?.provider === "lovart" && pathname === `/api/assistant/local-creation/jobs/${submitted.id}/confirm`) {
            const quote = await req.json();
            if (quote.credits !== 3) return new Response(null, { status: 400 });
            confirmedLovartJob = String(submitted.id);
            return ok({ id: submitted.id, provider: "lovart", kind: submitted.kind, state: "running" });
        }
        if (pathname === `/api/assistant/local-creation/jobs/${submitted?.id}`) {
            if (submitted!.provider === "lovart" && confirmedLovartJob !== submitted!.id) {
                return ok({ id: submitted!.id, provider: "lovart", kind: submitted!.kind, state: "awaiting_confirmation", confirmationCredits: 3 });
            }
            return ok({ id: submitted!.id, provider: submitted!.provider, kind: submitted!.kind, state: "completed", resourceId: "copied-image", prompt: submitted!.prompt });
        }
        if (pathname.startsWith("/api/")) return ok({});
        return new Response('<!doctype html><link rel="stylesheet" href="/harness.css"><div id="root"></div><script type="module" src="/harness.js"></script>', { headers: { "Content-Type": "text/html" } });
    } });
    const executablePath = [process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].find((path): path is string => Boolean(path && existsSync(path)));
    browser = await chromium.launch({ headless: true, executablePath });
}, 60_000);

afterAll(async () => { await browser?.close(); server?.stop(true); });

test("Super Agent sends Dreamina video to the selected original node and still delivers after closing the dialog", async () => {
    const page = await browser.newPage();
    try {
        await page.goto(new URL("?external&target&kind=video", server.url).toString());
        const dialog = page.getByRole("dialog", { name: "外部渠道" });
        expect(await dialog.getByRole("combobox", { name: "回填到" }).inputValue()).toBe("target");
        await dialog.getByRole("combobox", { name: "模型", exact: true }).selectOption("seedance2.5");
        await dialog.getByRole("combobox", { name: "即梦视频时长" }).selectOption("6");
        const dispatch = page.waitForResponse(response => response.url().endsWith("/local-creation/jobs") && response.request().method() === "POST");
        await dialog.getByRole("button", { name: "提交到渠道", exact: true }).click();
        await dispatch;
        expect(submitted).toMatchObject({ kind: "video", provider: "dreamina", model: "seedance2.5", durationSeconds: 6, prompt: "树叶被风吹动" });
        await dialog.getByRole("button", { name: "Close", exact: true }).click();
        await page.getByText("resource:copied-image", { exact: true }).waitFor({ timeout: 9000 });
        expect(await page.getByLabel("当前节点结果").textContent()).toBe("resource:copied-image");
        expect(await page.getByLabel("自动新增结果数").textContent()).toBe("0");
    } finally { await page.close(); }
}, 20000);

test("Super Agent automatically adds a CLI result when no original node is selected", async () => {
    const page = await browser.newPage();
    try {
        await page.goto(new URL("?external", server.url).toString());
        const dialog = page.getByRole("dialog", { name: "外部渠道" });
        const dispatch = page.waitForResponse(response => response.url().endsWith("/local-creation/jobs") && response.request().method() === "POST");
        await dialog.getByRole("button", { name: "提交到渠道", exact: true }).click();
        await dispatch;
        await dialog.getByText("已添加到画布", { exact: true }).waitFor({ timeout: 10000 });
        expect(await page.getByLabel("自动新增结果数").textContent()).toBe("1");
        expect(await page.getByLabel("其他节点结果").textContent()).toBe("resource:existing-image");
        expect(await dialog.getByRole("button", { name: "添加到「测试画布」", exact: true }).count()).toBe(0);
    } finally { await page.close(); }
}, 18000);

test("confirming a Lovart quote in Super Agent still delivers to the original node", async () => {
    const page = await browser.newPage();
    try {
        await page.goto(new URL("?external&target", server.url).toString());
        const dialog = page.getByRole("dialog", { name: "外部渠道" });
        await dialog.getByRole("tab", { name: "Lovart", exact: true }).click();
        await dialog.getByRole("button", { name: "提交到渠道", exact: true }).click();
        await Promise.all([
            page.waitForResponse(response => new URL(response.url()).pathname.endsWith("/confirm") && response.ok(), { timeout: 8000 }),
            dialog.getByRole("button", { name: "确认预计 3 积分", exact: true }).click({ timeout: 8000 }),
        ]);
        await dialog.getByRole("button", { name: "Close", exact: true }).click();
        await page.getByText("resource:copied-image", { exact: true }).waitFor({ timeout: 9000 });
        expect(await page.getByLabel("当前成品提示词").textContent()).toBe("树叶被风吹动");
        expect(await page.getByLabel("自动新增结果数").textContent()).toBe("0");
    } finally { await page.close(); }
}, 20000);

test("editing an image, video, or audio prompt keeps a single set of generation controls", async () => {
    const page = await browser.newPage();
    try {
        for (const [kind, label] of [["image", "图片提示词"], ["video", "视频提示词"], ["audio", "音频提示词"]]) {
            await page.goto(new URL(`?kind=${kind}`, server.url).toString());
            const editor = page.getByRole("textbox", { name: label, exact: true });
            await editor.waitFor();
            expect(await editor.innerText()).toBe("一片春天的草地");
            for (const prompt of ["阳光下的草地", "一片春天的草地"]) {
                await editor.fill(prompt);
                expect(await editor.innerText()).toBe(prompt);
                expect(await page.getByRole("button", { name: "生成", exact: true }).count()).toBe(1);
                expect(await page.getByRole("combobox", { name: "生成模型", exact: true }).count()).toBe(1);
                expect(await page.getByRole("button", { name: "本机模型", exact: true }).count()).toBe(0);
            }
        }
    } finally {
        await page.close();
    }
}, 30000);

test("the video editor exposes presets and camera controls below the prompt through More tools", async () => {
    const page = await browser.newPage();
    try {
        await page.goto(new URL("?kind=video", server.url).toString());
        const prompt = page.getByRole("textbox", { name: "视频提示词", exact: true });
        const moreTools = page.getByRole("button", { name: "更多工具", exact: true });
        const tools = page.getByRole("group", { name: "提示词工具", exact: true });
        await prompt.waitFor();
        expect(await moreTools.getAttribute("aria-expanded")).toBe("false");
        expect(await tools.count()).toBe(0);

        await moreTools.click();
        await tools.getByRole("button", { name: "预设", exact: true }).waitFor();
        await tools.getByRole("button", { name: "运镜", exact: true }).waitFor();
        expect(await moreTools.getAttribute("aria-expanded")).toBe("true");
        expect(await moreTools.getAttribute("aria-controls")).toBe(await tools.getAttribute("id"));
        const promptBounds = (await prompt.boundingBox())!;
        expect((await tools.boundingBox())!.y).toBeGreaterThanOrEqual(promptBounds.y + promptBounds.height);

        await moreTools.click();
        await tools.waitFor({ state: "hidden" });
        expect(await moreTools.getAttribute("aria-expanded")).toBe("false");
    } finally {
        await page.close();
    }
}, 15000);

test("the node prompt sends its native model, saves a submission ID first, and receives the result after closing the editor", async () => {
    operations.length = 0;
    const page = await browser.newPage();
    try {
        await page.goto(server.url.toString());
        await page.getByRole("combobox", { name: "生成模型", exact: true }).click();
        const menu = page.getByRole("dialog", { name: "选择生成模型" });
        await menu.getByRole("group", { name: "自定义渠道" }).getByRole("button", { name: "Fixture API" }).waitFor();
        await menu.getByRole("group", { name: "官方与本地工具" }).getByRole("button", { name: "Codex", exact: true }).waitFor();
        expect(await menu.getByRole("button", { name: "LibTV", exact: true }).count()).toBe(0);
        const height = await menu.evaluate(element => element.clientHeight);
        await menu.getByRole("searchbox", { name: "筛选模型" }).fill("no-model-has-this-name");
        await menu.getByText("没有匹配的模型").waitFor();
        expect(await menu.evaluate(element => element.clientHeight)).toBe(height);
        await menu.getByRole("button", { name: "Codex", exact: true }).click();
        await menu.getByRole("option", { name: "codex-image-fixture", exact: true }).click();
        await page.getByRole("button", { name: /高级设置/ }).click({ timeout: 3000 });
        await page.getByLabel("画幅", { exact: true }).selectOption("16:9");
        await page.getByLabel("分辨率", { exact: true }).selectOption("2K");
        await page.getByRole("button", { name: /高级设置/ }).click();
        const dispatch = page.waitForResponse(response => response.url().endsWith("/local-creation/jobs") && response.request().method() === "POST");
        await page.getByRole("button", { name: "生成", exact: true }).click();
        await dispatch;
        expect(operations).toEqual(["save", "submit"]);
        expect(submitted).toMatchObject({ canvasId: "native-test", provider: "codex", kind: "image",
            model: "codex-image-fixture", ratio: "16:9", resolution: "2K", prompt: "一片春天的草地" });
        await page.getByRole("button", { name: "关闭编辑器", exact: true }).click();
        await page.getByText("resource:copied-image", { exact: true }).waitFor({ timeout: 8000 });
        expect(await page.getByLabel("其他节点结果").textContent()).toBe("resource:existing-image");
        await page.goto(new URL("?readonly=1", server.url).toString());
        await page.getByRole("button", { name: "关闭编辑器", exact: true }).waitFor();
        expect(await page.getByRole("button", { name: "本机模型", exact: true }).count()).toBe(0);
    } finally {
        await page.close();
    }
}, 30000);

test("a node picker follows edits to the shared channel visibility settings", async () => {
    const page = await browser.newPage();
    try {
        await page.goto(new URL("?visibility", server.url).toString());
        const settings = page.getByRole("region", { name: "官方与本地工具", exact: true });
        const codex = settings.getByRole("button", { name: /Codex/ });
        await codex.locator("[data-configured=true]").waitFor({ state: "attached", timeout: 5000 });
        await codex.click();
        const picker = page.getByRole("combobox", { name: "生成模型", exact: true });
        const menu = page.getByRole("dialog", { name: "选择生成模型", exact: true });
        await picker.click();
        await menu.getByRole("button", { name: "即梦 CLI", exact: true }).waitFor({ timeout: 5000 });
        expect(await menu.getByRole("button", { name: "Codex", exact: true }).count()).toBe(0);
        await menu.getByRole("searchbox").press("Escape");
        await codex.click();
        await picker.click();
        await menu.getByRole("group", { name: "官方与本地工具" }).getByRole("button", { name: "Codex", exact: true }).waitFor({ timeout: 5000 });
    } finally {
        await page.close();
    }
}, 20000);

test("an API model still uses the same node submit after selecting an external model", async () => {
    const page = await browser.newPage();
    try {
        await page.goto(server.url.toString());
        const trigger = page.getByRole("combobox", { name: "生成模型" });
        const menu = page.getByRole("dialog", { name: "选择生成模型" });
        await trigger.click();
        await menu.getByRole("button", { name: "Codex", exact: true }).click();
        await menu.getByRole("option", { name: "codex-image-fixture", exact: true }).click();
        await trigger.click();
        await menu.getByRole("button", { name: "Fixture API", exact: true }).click();
        await menu.getByRole("option", { name: "image-fixture", exact: true }).click();
        await page.getByRole("button", { name: "生成", exact: true }).click();
        expect(await page.getByLabel("API 提交").textContent()).toBe("image|image|fixture-api::image-fixture|一片春天的草地");
    } finally {
        await page.close();
    }
}, 25000);

test("a connected Flow Music channel can submit from an audio node before discovering Lyria models", async () => {
    const page = await browser.newPage();
    try {
        await page.goto(new URL("?kind=audio&music-catalog-pending", server.url).toString());
        await page.getByRole("combobox", { name: "生成模型", exact: true }).click();
        const menu = page.getByRole("dialog", { name: "选择生成模型", exact: true });
        await menu.getByRole("button", { name: "Flow Music", exact: true }).click();
        await menu.getByRole("option", { name: "网页当前模型", exact: true }).click({ timeout: 5000 });
        const dispatch = page.waitForResponse(response => response.url().endsWith("/local-creation/jobs") && response.request().method() === "POST");
        await page.getByRole("button", { name: "生成", exact: true }).click();
        await dispatch;
        expect(submitted).toMatchObject({ provider: "google-flow", kind: "audio", prompt: "一片春天的草地" });
        expect(submitted?.model).toBeUndefined();
        await page.getByText("resource:copied-image", { exact: true }).waitFor({ timeout: 9000 });
        expect(await page.getByLabel("当前节点结果").textContent()).toBe("resource:copied-image");
        expect(await page.getByLabel("自动新增结果数").textContent()).toBe("0");
    } finally { await page.close(); }
}, 20000);

test("the node picker exposes only the official models for its image, video, or audio output", async () => {
    const page = await browser.newPage();
    try {
        const cases = [
            { kind: "image", channel: "Google Flow", flowModel: "Nano Banana 2.1", geminiModel: "Nano Banana 3" },
            { kind: "video", channel: "Google Flow", flowModel: "Omni 1.2 Flash", geminiModel: "Gemini Omni 1.2 Flash" },
            { kind: "audio", channel: "Flow Music", flowModel: "Lyria 3.5" },
        ];
        for (const { kind, channel, flowModel, geminiModel } of cases) {
            await page.goto(new URL(`?kind=${kind}`, server.url).toString());
            const picker = page.getByRole("combobox", { name: "生成模型", exact: true });
            const menu = page.getByRole("dialog", { name: "选择生成模型", exact: true });
            await picker.click();
            await menu.getByRole("button", { name: channel, exact: true }).click();
            const flow = menu.getByRole("option", { name: flowModel, exact: true });
            await flow.waitFor();
            expect(await menu.getByRole("option").count()).toBe(1);
            await flow.click();
            await page.getByRole("button", { name: /高级设置/ }).waitFor();
            await picker.click();
            if (geminiModel) {
                await menu.getByRole("button", { name: "Gemini 网页", exact: true }).click();
                await menu.getByRole("option", { name: geminiModel, exact: true }).waitFor();
                expect(await menu.getByRole("option").count()).toBe(1);
            } else {
                expect(await menu.getByRole("button", { name: "Gemini 网页", exact: true }).count()).toBe(0);
            }
        }
    } finally {
        await page.close();
    }
}, 30000);

test("editing a Flow result uses its original model and settings and updates the same node", async () => {
    const page = await browser.newPage();
    try {
        await page.goto(new URL("?kind=video&regenerate&legacy", server.url).toString());
        const prompt = page.getByRole("textbox", { name: "视频提示词", exact: true });
        expect(await prompt.innerText()).toBe("一片春天的草地");
        await page.getByRole("region", { name: "原生成设置" }).getByText("Omni 1.2 Flash", { exact: true }).waitFor({ timeout: 4000 });
        await prompt.fill("一片春天的草地，风吹动草叶");
        const receive = page.waitForResponse(response => response.url().endsWith("/local-creation/jobs") && response.request().method() === "POST");
        await page.getByRole("button", { name: "重新生成", exact: true }).click();
        await receive;
        expect(submitted).toMatchObject({ provider: "google-flow", kind: "video", model: "Omni 1.2 Flash", ratio: "16:9",
            resolution: "360p", durationSeconds: 3, prompt: "一片春天的草地，风吹动草叶" });
        expect(await page.getByLabel("当前节点结果").textContent()).toBe("resource:previous");
        await page.getByText("resource:copied-image", { exact: true }).waitFor({ timeout: 8000 });
        expect(await page.getByLabel("当前成品提示词").textContent()).toBe("一片春天的草地，风吹动草叶");
        expect(await page.getByLabel("其他节点结果").textContent()).toBe("resource:existing-image");
    } finally { await page.close(); }
}, 20000);

test("Gemini images and Flow Music regenerate through their original browser channels", async () => {
    const page = await browser.newPage();
    try {
        for (const [kind, label, provider, channel] of [["image", "图片提示词", "gemini-web", "Gemini 网页"], ["audio", "音频提示词", "google-flow", "Flow Music"]]) {
            await page.goto(new URL(`?kind=${kind}&regenerate`, server.url).toString());
            const original = page.getByRole("region", { name: "原生成设置" });
            await original.getByText(channel, { exact: true }).waitFor();
            await page.getByRole("textbox", { name: label, exact: true }).fill("重新生成一片春天的草地");
            const receive = page.waitForResponse(response => response.url().endsWith("/local-creation/jobs") && response.request().method() === "POST");
            await page.getByRole("button", { name: "重新生成", exact: true }).click();
            await receive;
            expect(submitted).toMatchObject({ kind, provider, prompt: "重新生成一片春天的草地" });
            await page.getByText("resource:copied-image", { exact: true }).waitFor({ timeout: 8000 });
            expect(await page.getByLabel("当前成品提示词").textContent()).toBe("重新生成一片春天的草地");
            expect(await page.getByLabel("其他节点结果").textContent()).toBe("resource:existing-image");
        }
    } finally { await page.close(); }
}, 25000);

test("selected Lovart video model reads its own options and sends settings", async () => {
    const page = await browser.newPage();
    try {
        await page.route("**/providers/lovart", route => route.fulfill({ json: {code:0, data:{available:true,connected:true,videoModels:["demo-v1","demo-v2"]}} }));
        await page.route("**/providers/lovart/video-options?*", route => route.fulfill({ json: {code:0, data:{
            extra:[{key:"fps",label:"帧率",values:["24","30"]}], ratios:["9:16"], resolutions:["720p"], durations: new URL(route.request().url()).searchParams.get("model") === "demo-v1" ? [5,7] : [10,12],
        }} }));
        await page.goto(new URL("?external&target&kind=video", server.url).toString());
        const dialog = page.getByRole("dialog", { name: "外部渠道" });
        await dialog.getByRole("tab", { name: "Lovart", exact: true }).click();
        const model = dialog.getByRole("combobox", {name:"模型",exact:true});
        await model.selectOption("demo-v1");
        const duration = dialog.getByRole("combobox", {name:"时长（秒）"});
        await duration.selectOption("7");
        await model.selectOption("demo-v2");
        await duration.selectOption("12");
        await dialog.getByLabel("帧率").selectOption("24");
        expect(await duration.locator("option").allTextContents()).toEqual(["渠道默认","10 秒","12 秒"]);
        await dialog.getByLabel("画幅").selectOption("9:16");
        await dialog.getByLabel("分辨率").selectOption("720p");
        const sent = page.waitForRequest(req => req.url().endsWith("/local-creation/jobs") && req.method() === "POST");
        await dialog.getByRole("button", {name:"提交到渠道",exact:true}).click();
        expect((await sent).postDataJSON()).toMatchObject({model:"demo-v2",modelParams:{fps:"24"},durationSeconds:12,ratio:"9:16",resolution:"720p"});
    } finally { await page.close(); }
}, 15000);
