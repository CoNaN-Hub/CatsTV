import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { chromium, type Browser, type Page } from "playwright";
import { compileAppStyles } from "./helpers/app-styles";
import { buildAssistantBrowserHarness } from "./helpers/build-assistant-browser-harness";

let browser: Browser;
let server: ReturnType<typeof Bun.serve>;
const ok = (data: unknown) => Response.json({ code: 0, data });

beforeAll(async () => {
    const bundle = await buildAssistantBrowserHarness(import.meta.dir + "/fixtures/canvas-native-model-controls-harness.tsx");
    if (!bundle.success) throw new Error(bundle.logs.join("\n"));
    const js = bundle.outputs.find(item => item.path.endsWith(".js"))!;
    const css = await compileAppStyles(await Promise.all(bundle.outputs.filter(item => item.path.endsWith(".css")).map(item => item.text())));
    server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
        const { pathname, searchParams } = new URL(request.url);
        if (pathname === "/app.js") return new Response(js, { headers: { "Content-Type": "application/javascript" } });
        if (pathname === "/app.css") return new Response(css, { headers: { "Content-Type": "text/css" } });
        if (pathname === "/api/assistant/ui-session") return ok({ token: "local-test", expiresAt: new Date(Date.now() + 60000).toISOString() });
        if (pathname.startsWith("/api/assistant/local-creation/providers/")) {
            const provider = pathname.split("/")[5];
            if (pathname.endsWith("/video-options")) {
                const limited = searchParams.get("model") === "short-video";
                return ok({
                    ratios: ["adaptive", "16:9", "1:1"], resolutions: ["720p", "1080p"],
                    durations: limited ? [5, 10] : [5, 6, 10, 30],
                    defaults: { ratio: "adaptive", resolution: "720p", durationSeconds: 10 },
                });
            }
            if (provider === "codex") return ok({ available: true, connected: true, imageModels: ["image_gen"], referenceImageModels: ["image_gen"] });
            if (provider === "libtv") return ok({ available: true, connected: false, videoModels: ["Lib Video"], detail: "请先授权账号。" });
            if (provider === "pippit" || provider === "lovart") return ok({
                available: true, connected: true, catalogReady: true,
                videoModels: provider === "pippit" ? ["long-video"] : ["other-video", "short-video"],
            });
            return ok({ available: false, connected: false });
        }
        if (pathname.startsWith("/api/")) return ok({});
        return new Response('<!doctype html><link rel="stylesheet" href="/app.css"><body class="app-product-overlays"><div id="root" class="app-product-workspace"></div><script type="module" src="/app.js"></script></body>', { headers: { "Content-Type": "text/html" } });
    } });
    const executablePath = [process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].find((path): path is string => !!path && existsSync(path));
    browser = await chromium.launch({ executablePath, headless: true });
}, 60000);

afterAll(async () => { server?.stop(true); await browser?.close(); });

async function open(params = "") {
    const page = await browser.newPage();
    page.setDefaultTimeout(4000);
    await page.route("**/*", route => new URL(route.request().url()).origin === server.url.origin ? route.continue() : route.abort());
    await page.goto(server.url.toString() + "?" + params);
    await page.locator("main").waitFor();
    return page;
}

test("AI 打光让支持参考图的 Codex 使用唯一上游原图", async () => {
    const page = await open("image&linked");
    try {
        await page.getByText("已关联上游参考图片。", { exact: true }).waitFor();
        expect(await page.getByText(/该模型无法接收当前引用/).count()).toBe(0);
        await page.getByRole("button", { name: "生成", exact: true }).click();
        const request = JSON.parse((await page.getByLabel("请求", { exact: true }).textContent())!);
        expect(request).toMatchObject({ provider: "codex", kind: "image", model: "image_gen", referenceResourceId: "fixture-image" });
        expect(request.firstFrame).toBeUndefined();
    } finally { await page.close(); }
});

test("首页折叠多项进度仍同步原任务，单次点击直接回到视频节点", async () => {
    const page = await browser.newPage();
    const writes: string[] = [];
    page.setDefaultTimeout(4000);
    try {
        await page.route("**/*", route => {
            const req = route.request(), url = new URL(req.url());
            if (url.origin !== server.url.origin) return route.abort();
            if (req.method() === "POST") writes.push(url.pathname);
            if (!url.pathname.includes("/local-creation/jobs/")) return route.continue();
            const state = url.pathname.endsWith("active") ? "running" : req.method() === "POST" ? "completed" : "pending";
            return route.fulfill({ json: { code: 0, data: { kind: "video", provider: "pippit", state } } });
        });
        const second = page.waitForResponse(res => res.url().includes("/waiting/retrieve?") && res.request().method() === "POST");
        await page.goto(server.url.toString() + "?activity");
        await second;
        const activity = page.getByRole("group", { name: "生成进度" });
        expect(await activity.getByRole("link").count()).toBe(1);
        expect(await page.getByRole("heading").innerText()).toContain("视频任务");
        expect(await page.getByRole("link", { name: "接着做" }).getAttribute("href")).toBe("/canvas/film?chatResult=active");
        await activity.getByRole("button", { name: "查看全部 2 项" }).click();
        const done = activity.getByRole("link").filter({ hasText: "已完成" });
        expect(await done.getAttribute("href")).toBe("/canvas/film?chatResult=waiting");
        expect(writes).toEqual(["/api/assistant/ui-session", "/api/assistant/local-creation/jobs/waiting/retrieve"]);
    } finally { await page.close(); }
}, 12000);

async function menu(page: Page, provider: string) {
    await page.getByRole("combobox", { name: "生成模型" }).click();
    const picker = page.getByRole("dialog", { name: "选择生成模型" });
    await picker.getByRole("button", { name: provider, exact: true }).click();
    return picker;
}

async function choose(page: Page, provider: string, model: string) {
    const picker = await menu(page, provider);
    await picker.getByRole("option", { name: model, exact: true }).click();
    await picker.waitFor({ state: "hidden" });
}

async function chooseApi(page: Page) {
    await page.getByRole("combobox", { name: "生成模型" }).click();
    await page.getByRole("searchbox", { name: "筛选模型" }).fill("minimax-h3-max-turbo");
    await page.getByRole("option").first().click();
}

test("未选模型的节点不显示虚构的视频参数或首帧用途", async () => {
    const page = await open("linked");
    try {
        expect(await page.getByRole("combobox", { name: "生成模型" }).getAttribute("title")).toBe("选择生成模型");
        expect(await page.getByRole("button", { name: /^高级设置/ }).count()).toBe(0);
        expect(await page.locator("[data-reference-frame-role]").count()).toBe(0);
    } finally { await page.close(); }
});

test("窄节点保留可编辑空间，费用、参考图和状态行可完整阅读", async () => {
    const page = await open("linked");
    try {
        await choose(page, "小云雀 CLI", "long-video");
        const card = page.locator("[data-canvas-node-inline-editor]");
        const cost = card.locator("[data-native-cost]");
        await cost.waitFor();
        expect(await cost.evaluate(item => parseFloat(getComputedStyle(item).fontSize))).toBeGreaterThanOrEqual(12);
        for (const [width, height] of [[420, 236], [320, 180]]) {
            await card.evaluate((element, [width, height]) => {
                element.style.width = width + "px";
                element.style.height = height + "px";
            }, [width, height]);
            const prompt = card.getByRole("textbox", { name: "视频提示词", exact: true });
            expect((await prompt.boundingBox())!.height).toBeGreaterThanOrEqual(36);
            const role = card.getByText("参考图", { exact: true });
            expect(await role.isVisible()).toBe(true);
            expect(await card.evaluate(item => item.scrollWidth <= item.clientWidth &&
                (item.scrollHeight <= item.clientHeight || getComputedStyle(item).overflowY === "auto"))).toBe(true);
            await cost.scrollIntoViewIfNeeded();
            expect(await cost.evaluate(item => {
                const rect = item.getBoundingClientRect();
                const bounds = item.closest("[data-canvas-node-inline-editor]")!.getBoundingClientRect();
                return rect.top >= bounds.top && rect.bottom <= bounds.bottom && item.scrollHeight <= item.clientHeight;
            })).toBe(true);
        }
    } finally { await page.close(); }
}, 10000);

test("上游图片在小云雀按参考图提交，Lovart 按来源首帧提交，切回 API 可改首尾帧模式", async () => {
    const page = await open("linked&api");
    try {
        const shelf = page.getByRole("group", { name: "已连接素材" });
        const submit = page.getByRole("button", { name: "生成", exact: true });
        const request = async () => JSON.parse((await page.getByLabel("请求", { exact: true }).textContent())!);
        await page.getByRole("button", { name: "首尾帧模式" }).click();
        await shelf.getByText("首帧", { exact: true }).waitFor();
        await choose(page, "小云雀 CLI", "long-video");
        await page.getByText("已关联上游参考图片。", { exact: true }).waitFor();
        expect(await shelf.textContent()).toContain("参考图");
        expect(await shelf.textContent()).not.toContain("首帧");
        expect(await page.getByRole("group", { name: "视频参考模式" }).count()).toBe(0);
        await page.getByRole("button", { name: "放大编辑提示词" }).click();
        const expanded = page.getByRole("dialog");
        await expanded.getByText("参考图", { exact: true }).waitFor();
        expect(await expanded.getByRole("button", { name: "首尾帧模式" }).count()).toBe(0);
        await page.keyboard.press("Escape");
        await expanded.waitFor({ state: "hidden" });
        await submit.click();
        expect(await request()).toMatchObject({ provider: "pippit", referenceResourceId: "fixture-image" });
        expect((await request()).firstFrame).toBeUndefined();
        await choose(page, "Lovart", "other-video");
        expect(await shelf.textContent()).toContain("首帧");
        await submit.click();
        expect(await request()).toMatchObject({ provider: "lovart", firstFrame: { jobId: "fixture-job", resourceId: "fixture-image" } });
        expect((await request()).referenceResourceId).toBeUndefined();
        await chooseApi(page);
        await page.getByRole("button", { name: "首尾帧模式" }).click();
        await shelf.getByText("首帧", { exact: true }).waitFor();
    } finally { await page.close(); }
}, 18000);

test("仅迁移手动设置，跨渠道只提示变更的时长，切回后恢复用户的 30 秒", async () => {
    const page = await open();
    try {
        await choose(page, "小云雀 CLI", "long-video");
        await page.getByRole("button", { name: "高级设置：自适应 · 720p · 10 秒" }).click();
        await page.getByLabel("画幅", { exact: true }).selectOption("16:9");
        await page.getByLabel("分辨率", { exact: true }).selectOption("1080p");
        await page.getByLabel("时长（秒）", { exact: true }).selectOption("30");
        await page.keyboard.press("Escape");
        await choose(page, "Lovart", "other-video");
        await page.getByRole("button", { name: "高级设置：16:9 · 1080p · 30 秒" }).waitFor();
        await choose(page, "Lovart", "short-video");
        const notice = page.getByRole("status").filter({ hasText: /时长.*30 秒.*10 秒/ });
        await notice.waitFor();
        expect(await notice.textContent()).not.toMatch(/分辨率|画幅/);
        await page.getByRole("button", { name: "生成", exact: true }).click();
        const request = JSON.parse((await page.getByLabel("请求", { exact: true }).textContent())!);
        expect(request).toMatchObject({ provider: "lovart", model: "short-video", ratio: "16:9", resolution: "1080p", durationSeconds: 10 });
        await choose(page, "小云雀 CLI", "long-video");
        await page.getByRole("button", { name: "高级设置：16:9 · 1080p · 30 秒" }).waitFor();
        expect(await notice.count()).toBe(0);
    } finally { await page.close(); }
}, 18000);

test("节点显式画幅、数字分辨率和时长可传入本机模型", async () => {
    const page = await open("explicit");
    try {
        await choose(page, "小云雀 CLI", "long-video");
        await page.getByRole("button", { name: "高级设置：16:9 · 1080p · 30 秒" }).waitFor();
    } finally { await page.close(); }
}, 10000);

test("切回 API 时按目标模型能力带回手动参数", async () => {
    const page = await open("api");
    try {
        await choose(page, "小云雀 CLI", "long-video");
        await page.getByRole("button", { name: "高级设置：自适应 · 720p · 10 秒" }).click();
        await page.getByLabel("画幅", { exact: true }).selectOption("16:9");
        await page.getByLabel("分辨率", { exact: true }).selectOption("1080p");
        await page.getByLabel("时长（秒）", { exact: true }).selectOption("30");
        await page.keyboard.press("Escape");
        await chooseApi(page);
        const metadata = JSON.parse((await page.getByLabel("节点", { exact: true }).textContent())!);
        expect(metadata).toMatchObject({ creationModelSelection: null, size: "16:9", vquality: "1080", seconds: "15" });
        await page.getByRole("status").filter({ hasText: /时长.*30 秒.*15 秒/ }).waitFor();
    } finally { await page.close(); }
}, 12000);

test("未授权 LibTV 只展示目录，搜索也能看到授权状态并打开接入", async () => {
    const page = await open();
    try {
        const picker = await menu(page, "LibTV");
        await picker.getByRole("searchbox").fill("Lib Video");
        expect(await picker.getByRole("option", { name: /Lib Video/ }).isDisabled()).toBe(true);
        expect(await picker.innerText()).toContain("未连接");
        expect(await picker.innerText()).toContain("请先授权账号");
        await picker.getByRole("button", { name: "打开 LibTV 设置" }).click();
        expect(await page.getByLabel("打开渠道").textContent()).toBe("libtv");
    } finally { await page.close(); }
}, 10000);

test("设置目录不把待授权 LibTV 算作可用模型，也不能设为默认", async () => {
    const page = await open("catalog");
    try {
        const group = page.getByRole("region", { name: "LibTV", exact: true });
        await group.getByText("Lib Video", { exact: true }).waitFor();
        expect(await group.innerText()).toContain("未连接");
        expect(await group.innerText()).toContain("已识别 1 个模型");
        expect(await group.getByRole("button", { name: "设为默认" }).count()).toBe(0);
        expect(await page.getByLabel("可用视频模型数").innerText()).toBe("3");
        await group.getByRole("button", { name: "检查授权" }).click();
        expect(await page.getByLabel("打开渠道").textContent()).toBe("libtv");
    } finally { await page.close(); }
}, 10000);

test("已有 LibTV 节点在连接失效时保留选择，停止生成并显示接入原因", async () => {
    const page = await open("disconnected");
    try {
        const connect = page.getByRole("button", { name: "连接 LibTV" });
        await connect.waitFor();
        expect(await page.getByRole("combobox", { name: "生成模型" }).innerText()).toContain("Lib Video");
        expect(await page.getByRole("button", { name: "生成", exact: true }).isDisabled()).toBe(true);
        expect(await page.getByRole("button", { name: /^高级设置/ }).count()).toBe(0);
        expect(await page.locator("main").innerText()).toContain("请先授权账号");
        await connect.click();
        expect(await page.getByLabel("打开渠道").textContent()).toBe("libtv");
    } finally { await page.close(); }
}, 10000);

test("对话默认模型失去授权后不再显示为可自动调用", async () => {
    const page = await open("assistant");
    try {
        const picker = page.getByRole("combobox", { name: "视频模型" });
        await picker.click();
        await page.getByRole("button", { name: "LibTV", exact: true }).click();
        await page.getByRole("option", { name: "Lib Video" }).waitFor();
        expect(await picker.innerText()).toContain("暂不可用");
        expect(await page.getByRole("button", { name: /^高级设置/ }).count()).toBe(0);
        await page.getByRole("button", { name: "打开 LibTV 设置" }).click();
        expect(await page.getByLabel("打开渠道").textContent()).toBe("libtv");
    } finally { await page.close(); }
}, 10000);

test("连接中心区分已识别和可用模型，保留渠道诊断与授权入口", async () => {
    const page = await open("center");
    try {
        const channel = page.getByRole("button", { name: /LibTV.*未连接.*已识别 1 个模型/ });
        await channel.click();
        await page.getByText("请先授权账号。", { exact: true }).waitFor();
        await page.getByText("已识别视频模型", { exact: true }).waitFor();
        expect(await page.getByRole("button", { name: "登录并授权 LibTV" }).isEnabled()).toBe(true);
    } finally { await page.close(); }
}, 10000);
