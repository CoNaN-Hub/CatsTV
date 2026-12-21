import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { chromium, type Browser, type Page } from "playwright";
import { defaultConfig } from "@/stores/use-config-store";
import { readAppGlobalsSource } from "./helpers/app-styles";

let browser: Browser;
let server: ReturnType<typeof Bun.serve>;
const version = readFileSync(new URL("../../VERSION", import.meta.url), "utf8").trim();

function createGate() {
    let enteredResolve!: () => void;
    let releaseResolve!: () => void;
    const entered = new Promise<void>((resolve) => { enteredResolve = resolve; });
    const released = new Promise<void>((resolve) => { releaseResolve = resolve; });
    return {
        enter: () => {
            enteredResolve();
            return released;
        },
        entered,
        release: () => releaseResolve(),
    };
}

let startCalls = 0;
let blockCuratedRemote = false;
let curatedGate = createGate();
let failCuratedRemote = false;
let failNpmSearch = false;

beforeEach(() => {
    startCalls = 0;
    blockCuratedRemote = false;
    curatedGate.release();
    curatedGate = createGate();
    failCuratedRemote = false;
    failNpmSearch = false;
});

beforeAll(async () => {
    const build = await Bun.build({
        entrypoints: [import.meta.dir + "/fixtures/account-sidebar-harness.tsx"],
        target: "browser",
        define: {
            __APP_VERSION__: JSON.stringify(version),
            "import.meta.env.VITE_APP_VERSION": JSON.stringify(version),
            "import.meta.env.VITE_BUILD_COMMIT": '"test"',
            "import.meta.env.DEV": "false",
            "import.meta.env.PROD": "true",
            "import.meta.env.MODE": '"production"',
            "import.meta.env.VITE_CANVAS_LOCAL_MODE": '"true"',
            "import.meta.env.VITE_CANVAS_BACKEND_URL": '"/api"',
            "process.env.NODE_ENV": '"production"',
        },
        plugins: [{
            name: "source",
            setup(builder) {
                const globalsCssPath = Bun.resolveSync("../src/styles/globals.css", import.meta.dir);
                builder.onResolve({ filter: /\?url$/ }, (args) => ({ path: args.path, namespace: "test-url" }));
                builder.onLoad({ filter: /.*/, namespace: "test-url" }, () => ({ contents: 'export default "";', loader: "js" }));
                builder.onResolve({ filter: /^@\/.*\?raw$/ }, (args) => ({ path: Bun.resolveSync("../src/" + args.path.slice(2, -4), import.meta.dir), namespace: "test-raw" }));
                builder.onLoad({ filter: /.*/, namespace: "test-raw" }, async (args) => ({
                    contents: `export default ${JSON.stringify(args.path === globalsCssPath ? readAppGlobalsSource() : await Bun.file(args.path).text())};`,
                    loader: "js",
                }));
                builder.onResolve({ filter: /^@\/components\/model-logo$/ }, () => ({ path: "model-logo", namespace: "test-icons" }));
                builder.onLoad({ filter: /.*/, namespace: "test-icons" }, () => ({ contents: "export function ModelLogo() { return null; }", loader: "js" }));
                builder.onResolve({ filter: /^@\/lib\/workspace-route-modules$/ }, () => ({ path: "workspace-route-modules", namespace: "test-preload" }));
                builder.onLoad({ filter: /.*/, namespace: "test-preload" }, () => ({ contents: "export function preloadWorkspaceRoute() {}", loader: "js" }));
                builder.onResolve({ filter: /^@\// }, (args) => ({ path: Bun.resolveSync("../src/" + args.path.slice(2), import.meta.dir) }));
            },
        }],
    });
    if (!build.success) throw new Error(build.logs.join("\n"));
    const js = await build.outputs.find((output) => output.path.endsWith(".js"))!.text();
    const css = (await build.outputs.find((output) => output.path.endsWith(".css"))?.text()) || "";
    const ok = (data: unknown) => Response.json({ code: 0, data });
    server = Bun.serve({
        port: 0,
        async fetch(req) {
            const url = new URL(req.url);
            const path = url.pathname;
            if (path === "/harness.js") return new Response(js, { headers: { "Content-Type": "application/javascript" } });
            if (path === "/harness.css") return new Response(css, { headers: { "Content-Type": "text/css" } });
            if (path === "/api/assistant/ui-session") return ok({ token: "fixture-ui-session", expiresAt: new Date(Date.now() + 3600000).toISOString() });
            if (path === "/api/assistant/sessions") return ok({ sessions: [] });
            if (/^\/api\/assistant\/canvases\/[^/]+\/goals$/.test(path)) return ok([]);
            if (path === "/api/assistant/local-creation/providers/codex") {
                return ok({ available: true, connected: true, accountType: "chatgpt", detail: "已检测到本机 Codex 登录", models: ["fixture-codex"] });
            }
            if (path === "/api/assistant/local-creation/providers/antigravity") {
                return ok({ available: true, connected: true, accountType: "google", detail: "本机 Antigravity 已连接", models: ["fixture-antigravity"] });
            }
            if (path.endsWith("/catstv/connection/start")) {
                startCalls += 1;
                return Response.json({ code: 403, msg: "Unexpected login" }, { status: 403 });
            }
            if (path.endsWith("/catstv/connection")) return ok({ state: "disconnected", hasCredential: false });
            if (path.includes("model-config")) {
                return req.method === "GET" ? ok({ config: defaultConfig, revision: 1 }) : ok({ saved: true, revision: 2 });
            }
            if (path === "/api/plugins/market/curated") {
                if (url.searchParams.get("cached") === "1") {
                    return ok({ items: [] });
                }
                if (blockCuratedRemote) {
                    blockCuratedRemote = false;
                    await curatedGate.enter();
                }
                if (failCuratedRemote) {
                    return Response.json({ code: 502, msg: "测试推荐源暂不可用" }, { status: 502 });
                }
                return ok({
                    items: [{ id: "catstv-plugin-eagle-asset-connector", name: "Eagle 资源连接器", description: "用于验证冷启动加载态", version: "0.1.0", recommended: true }],
                });
            }
            if (path === "/api/plugins/market/search") {
                if (failNpmSearch) {
                    return Response.json({ code: 502, msg: "社区搜索暂不可用" }, { status: 502 });
                }
                return ok({ items: [] });
            }
            if (path.startsWith("/api/")) return ok({ items: [], plugins: [], states: {} });
            return new Response('<html><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/harness.css"><div id="root"></div><script type="module" src="/harness.js"></script></html>', {
                headers: { "Content-Type": "text/html" },
            });
        },
    });
    const executablePath = [process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].find((p): p is string => Boolean(p && existsSync(p)));
    browser = await chromium.launch({ executablePath, headless: true });
}, 60000);

afterAll(async () => {
    curatedGate.release();
    server?.stop(true);
    await browser?.close();
}, 30000);

async function newPage(options?: Parameters<Browser["newPage"]>[0]) {
    const page = await browser.newPage(options);
    page.setDefaultTimeout(5000);
    return page;
}

async function openMenu(page: Page) {
    await page.getByRole("button", { name: "Bonjour！主人", exact: true }).click();
    const menu = page.getByRole("region", { name: "工作区菜单" });
    await menu.waitFor();
    return menu;
}

async function openSettings(page: Page) {
    const menu = await openMenu(page);
    await menu.getByRole("button", { name: "设置", exact: true }).click();
}

test("global settings opens problem diagnostics as its own section without leaving the dialog", async () => {
    const page = await newPage({ viewport: { width: 960, height: 760 }, reducedMotion: "reduce" });
    try {
        await page.route("**/api/diagnostics/preview", (route) => route.fulfill({
            json: { code: 0, data: { taskCount: 3, apiCallCount: 5 } },
        }));
        await page.goto(server.url.toString());
        await openSettings(page);
        const modal = page.locator(".account-settings-modal");
        const diagnostics = modal.getByRole("button", { name: "问题诊断", exact: true });
        const url = page.url();
        await diagnostics.click();
        expect(await diagnostics.getAttribute("aria-current")).toBe("page");
        await modal.getByRole("heading", { name: "问题诊断", exact: true }).waitFor();
        await modal.getByText("包含 3 个任务、5 次请求与前端日志。", { exact: true }).waitFor({ timeout: 5000 });
        expect(await modal.getByRole("button", { name: "导出诊断包" }).isVisible()).toBe(true);
        expect(await modal.getByRole("button", { name: "重新检查" }).isVisible()).toBe(true);
        expect(page.url()).toBe(url);
        await modal.getByRole("button", { name: "通用设置", exact: true }).click();
        expect(await modal.getByText("连接诊断", { exact: true }).count()).toBe(0);
    } finally {
        await page.close();
    }
}, 30000);

test("local settings retain diagnostics, task sound and changelog without sign-in or billing", async () => {
    const page = await newPage({ viewport: { width: 960, height: 760 }, reducedMotion: "reduce" });
    try {
        await page.goto(server.url.toString());
        await openSettings(page);
        const modal = page.locator(".account-settings-modal");
        await modal.getByRole("heading", { name: "通用设置" }).waitFor();
        expect(await modal.getByRole("button", { name: /登录|账号(?!与订阅)|余额/ }).count()).toBe(0);
        expect(await modal.getByText(/^(外观|语言|界面语言)$/).count()).toBe(0);
        expect(await modal.getByRole("button", { name: "API 接入" }).count()).toBe(1);
        const soundSwitch = modal.getByRole("switch", { name: "任务完成提示音" });
        expect(await soundSwitch.getAttribute("aria-checked")).toBe("false");
        await soundSwitch.click();
        expect(await soundSwitch.getAttribute("aria-checked")).toBe("true");
        expect(await modal.innerText()).toContain(version === "v1.0.0" ? "v1.0.0beta" : version);
        await modal.getByRole("button", { name: /查看更新日志/ }).click();
        const changelogDialog = page.locator(".app-changelog-modal .ant-modal");
        await changelogDialog.waitFor();
        expect(await changelogDialog.innerText()).toContain(version === "v1.0.0" ? "v1.0.0beta" : version);
        await changelogDialog.locator(".ant-modal-close").click();
        await changelogDialog.waitFor({ state: "hidden" });

        await modal.getByRole("button", { name: "画布功能", exact: true }).click();
        expect(await modal.getByRole("button", { name: "平台连接" }).count()).toBe(0);
        await modal.getByRole("button", { name: "存储设置", exact: true }).click();
        await modal.getByRole("heading", { name: "存储设置", exact: true }).waitFor();
        expect(startCalls).toBe(0);
    } finally {
        await page.close();
    }
}, 30000);

test("the local avatar changes the theme and starts a canvas-first guide", async () => {
    const page = await newPage({ viewport: { width: 960, height: 760 }, reducedMotion: "reduce" });
    try {
        await page.goto(server.url.toString());
        const menu = await openMenu(page);
        expect(await menu.getByRole("button").allTextContents()).toEqual(["简体中文", "外观", "设置", "新手引导"]);
        const appearance = menu.getByRole("button", { name: "外观", exact: true });
        await appearance.hover();
        const options = menu.getByRole("group", { name: "外观模式" });
        await options.waitFor();
        const menuBox = (await menu.boundingBox())!;
        const optionBox = (await options.boundingBox())!;
        expect(optionBox.x).toBeGreaterThan(menuBox.x + menuBox.width);
        await options.getByRole("button", { name: "亮色" }).click();
        await page.waitForFunction(() => document.documentElement.style.colorScheme === "light");
        await page.reload();
        await page.waitForFunction(() => document.documentElement.style.colorScheme === "light");
        await openMenu(page);
        await appearance.press("ArrowRight");
        const active = options.getByRole("button", { pressed: true });
        expect(await active.innerText()).toBe("亮色");
        await active.press("ArrowDown");
        await page.keyboard.press("Enter");
        await page.waitForFunction(() => document.documentElement.style.colorScheme === "dark");
        expect(await active.innerText()).toBe("暗色");
        await page.keyboard.press("Escape");
        await options.waitFor({ state: "hidden" });
        await page.keyboard.press("Escape");
        await menu.waitFor({ state: "hidden" });
        expect(await page.getByRole("button", { name: "Bonjour！主人" }).evaluate(el => el === document.activeElement)).toBe(true);
        await openMenu(page);
        await menu.getByRole("button", { name: "新手引导" }).click();
        await page.getByRole("button", { name: /^开\s*始$/ }).click();
        const guide = page.getByRole("complementary", { name: "新手引导" });
        await guide.getByRole("heading", { name: "新建画布" }).waitFor();
        await guide.getByRole("button", { name: "下一步" }).click();
        await guide.getByRole("button", { name: "下一步" }).click();
        await guide.getByRole("button", { name: "添加 API" }).click();
        await guide.getByRole("button", { name: "返回画布" }).waitFor();
        expect(startCalls).toBe(0);
    } finally {
        await page.close();
    }
}, 30000);

test("desktop menu survives pointer focus cleanup and diagonal travel to another row", async () => {
    const page = await newPage({ viewport: { width: 960, height: 760 }, reducedMotion: "reduce" });
    try {
        await page.goto(new URL("?utility", server.url).toString());
        const menu = await openMenu(page);
        const language = menu.getByRole("button", { name: "简体中文", exact: true }).first();
        await language.click({ position: { x: 22, y: 21 } });
        await language.blur(); // ClientRootInit releases mouse focus after a pointer click.
        const english = menu.getByRole("group", { name: "语言" }).getByRole("button", { name: "English" });
        const { x, y } = (await english.boundingBox())!;
        await page.mouse.move(x + 22, y + 18, { steps: 32 });
        await page.mouse.down();
        await page.mouse.up();
        const appearance = page.getByRole("button", { name: "Appearance", exact: true });
        await appearance.click();
        await appearance.blur();
        await page.getByRole("button", { name: "Light", exact: true }).click();
        await page.waitForFunction(() => document.documentElement.style.colorScheme === "light");
        await page.reload();
        await page.waitForFunction(() => document.documentElement.style.colorScheme === "light");
        await page.getByRole("button", { name: "Bonjour！主人" }).click();
        await page.getByRole("region", { name: "Workspace menu" }).waitFor();
    } finally {
        await page.close();
    }
}, 30000);

test("language and appearance stay in the local avatar on small touch screens", async () => {
    const page = await newPage({ viewport: { width: 375, height: 650 }, hasTouch: true, reducedMotion: "reduce" });
    try {
        await page.goto(server.url.toString());
        const menu = await openMenu(page);
        const language = menu.getByRole("button", { name: "简体中文", exact: true });
        await language.tap();
        const languages = menu.getByRole("group", { name: "语言" });
        const bounds = (await languages.boundingBox())!;
        expect(bounds.x + bounds.width).toBeLessThanOrEqual(375);
        await languages.getByRole("button", { name: "English" }).tap();
        await page.reload();
        await page.getByRole("button", { name: "Bonjour！主人" }).tap();
        const english = page.getByRole("region", { name: "Workspace menu" });
        await english.getByRole("button", { name: "English" }).tap();
        expect(await english.getByRole("button", { pressed: true }).innerText()).toBe("English");
        await english.getByRole("button", { name: "Appearance" }).tap();
        await english.getByRole("button", { name: "Follow system" }).tap();
        expect(await english.getByRole("button", { pressed: true }).innerText()).toBe("Follow system");
        await english.getByRole("button", { name: "Settings" }).tap();
        const nav = page.getByRole("navigation", { name: "Settings categories" });
        await nav.getByRole("button", { name: "General" }).waitFor();
        expect(await nav.getByRole("button", { name: /Language|Appearance/ }).count()).toBe(0);
    } finally {
        await page.close();
    }
}, 30000);

test("the sidebar header closes the narrow-screen overlay", async () => {
    const page = await newPage({ viewport: { width: 820, height: 760 } });
    try {
        await page.goto(new URL("?shell", server.url).toString());
        await page.getByRole("button", { name: "展开侧栏", exact: true }).click();
        const close = page.locator("aside").getByRole("button", { name: "收起侧栏", exact: true });
        await close.click();
        await close.waitFor({ state: "hidden", timeout: 2500 });
    } finally {
        await page.close();
    }
});

test("a project keeps its plus button visible and creates the canvas under that project", async () => {
    const page = await newPage({ viewport: { width: 1280, height: 820 } });
    try {
        await page.route("**/api/canvas-projects/*", (route) => {
            if (route.request().method() !== "PUT") return route.fallback();
            const { project } = route.request().postDataJSON();
            return route.fulfill({ json: { code: 0, data: { project: { ...project, revision: 1 } } } });
        });
        await page.goto(new URL("?tree", server.url).toString());
        const tree = page.getByRole("region", { name: "项目", exact: true });
        const project = tree.getByRole("button", { name: "当前项目", exact: true });
        const longNamePlus = tree.getByRole("button", { name: /在名称非常长.*中新建画布/ });
        await longNamePlus.waitFor();
        const isInsideSidebar = await longNamePlus.evaluate(button =>
            button.getBoundingClientRect().right <= button.closest("aside")!.getBoundingClientRect().right);
        expect(isInsideSidebar).toBe(true);

        await project.click();
        const parentCanvasPath = await tree.getByRole("link", { name: "画布 1", exact: true }).getAttribute("href");
        const existing = tree.getByRole("link", { name: "已有画布", exact: true });
        await existing.click();
        await page.waitForFunction(() => document.querySelector('.workspace-project-tree-canvases a[aria-current="page"]')?.textContent === "已有画布");
        expect(await existing.getAttribute("aria-current")).toBe("page");
        expect(await project.getAttribute("aria-current")).toBeNull();
        await page.mouse.move(500, 500);
        expect(await project.evaluate(button => getComputedStyle(button.parentElement!).backgroundColor)).toBe("rgba(0, 0, 0, 0)");

        const commit = page.waitForRequest(request => request.method() === "PUT" && new URL(request.url()).pathname.startsWith("/api/canvas-projects/"));
        await tree.getByRole("button", { name: "在当前项目中新建画布", exact: true }).click();
        const { project: saved } = (await commit).postDataJSON();
        const newCanvasLink = tree.getByRole("link", { name: "未命名画布", exact: true });
        await newCanvasLink.waitFor();
        await page.waitForFunction(() => document.querySelector('.workspace-project-tree-canvases a[aria-current="page"]')?.textContent === "未命名画布");
        expect(await newCanvasLink.getAttribute("href")).toBe(`/canvas/${saved.id}`);
        expect(await newCanvasLink.evaluate(link => link.closest(".workspace-project-tree-list > li")?.querySelector("button")?.textContent)).toBe("当前项目");
        expect(`/canvas/${saved.workspaceProjectId}`).toBe(parentCanvasPath);
    } finally {
        await page.close();
    }
}, 20000);

test("CLI connections follow API connections, separate from canvas settings and without generation or import forms", async () => {
    const page = await newPage();
    try {
        let signedIn = false;
        await page.route(/\/providers\/pippit(\?refresh=1)?$/, route => route.fulfill({ json: { code: 0, data: signedIn && route.request().url().endsWith("?refresh=1")
            ? { available: true, connected: true, credits: 0, imageModels: ["图片模型 2.5 Pro"], videoModels: ["vid"], modelNames: { vid: "Video Pro" }, catalogReady: true }
            : { available: true, connected: false } } }));
        await page.route("**/providers/pippit/authorize", route => {
            signedIn = route.request().method() === "POST";
            return route.fulfill({ json: { code: 0, data: { connected: signedIn } } });
        });
        await page.goto(server.url.toString());
        await openSettings(page);
        const modal = page.locator(".account-settings-modal");
        await modal.getByRole("button", { name: "画布功能", exact: true }).click();
        const canvasNav = modal.getByRole("navigation", { name: "画布功能分类" });
        expect(await canvasNav.getByRole("button").allTextContents()).toEqual(["连线", "画布", "交互", "节点", "模型渠道", "提示音", "超清", "清理缓存"]);
        const main = modal.getByRole("navigation", { name: "全局设置分类" });
        const labels = await main.getByRole("button").allTextContents();
        expect(labels[labels.indexOf("API 接入") + 1]).toBe("CLI 接入");
        await main.getByRole("button", { name: "CLI 接入", exact: true }).click();
        const nav = modal.getByRole("navigation", { name: "CLI 接入分类" });
        expect(await nav.getByRole("button").allTextContents()).toEqual(["即梦 CLI", "小云雀 CLI", "Lovart", "LibTV", "Codex", "Antigravity", "OpenAI", "Gemini 网页", "Google Flow"]);
        expect(await nav.getByRole("button", { name: "即梦 CLI" }).getAttribute("aria-current")).toBe("page");
        await nav.getByRole("button", { name: "小云雀 CLI", exact: true }).click();
        await modal.getByRole("button", { name: "授权登录", exact: true }).click({ timeout: 3500 });
        await modal.getByText("图片模型 2.5 Pro", { exact: true }).waitFor({ timeout: 3500 });
        expect(await modal.getByText("Video Pro", { exact: true }).isVisible()).toBeTrue();
        expect(await modal.getByText("0 积分", { exact: true }).isVisible()).toBeTrue();
        for (const label of ["Lovart", "LibTV", "OpenAI"]) {
            await nav.getByRole("button", { name: label, exact: true }).click();
            await modal.getByRole("heading", { name: label, exact: true }).waitFor();
        }

        for (const [label, url] of [["Gemini 网页", "https://gemini.google.com/"], ["Google Flow", "https://flow.google.com/"]]) {
            await nav.getByRole("button", { name: label, exact: true }).click();
            expect(await modal.getByRole("link", { name: `打开 ${label}` }).getAttribute("href")).toBe(url);
            await modal.getByRole("button", { name: "一键绑定", exact: true }).waitFor();
            expect(await modal.getByRole("button", { name: "管理 API 接入", exact: true }).isEnabled()).toBe(true);
            expect(await modal.getByRole("heading", { name: /画布工作台|在当前画布使用/ }).count()).toBe(0);
            expect(await modal.getByRole("button", { name: /导入素材|导入文本|复制提示词/ }).count()).toBe(0);
        }

        for (const [label, model, account] of [["Codex", "fixture-codex", "ChatGPT"], ["Antigravity", "fixture-antigravity", "Google"]]) {
            await nav.getByRole("button", { name: label, exact: true }).click();
            await modal.getByText(model, { exact: true }).waitFor();
            expect(await modal.getByText(`${account} · 使用本机登录`, { exact: true }).isVisible()).toBe(true);
            expect(await modal.getByRole("button", { name: "检测连接", exact: true }).isEnabled()).toBe(true);
            expect(await modal.getByRole("textbox", { name: /提示词/ }).count()).toBe(0);
            if (label === "Codex") {
                const deviceLogin = modal.getByRole("button", { name: "使用设备代码", exact: true });
                expect(await deviceLogin.isVisible()).toBe(false);
                await modal.getByText("备用登录方式", { exact: true }).click();
                expect(await deviceLogin.isVisible()).toBe(true);
            }
        }
    } finally {
        await page.close();
    }
}, 30000);

test("collapsing sidebar resets expanded appearance menu without stealing focus from the collapse button", async () => {
    const page = await newPage({ viewport: { width: 960, height: 760 } });
    try {
        await page.emulateMedia({ reducedMotion: "reduce" });
        await page.goto(server.url.toString());
        await openMenu(page);
        await page.getByRole("button", { name: "外观" }).click();
        await page.getByRole("group", { name: "外观模式" }).waitFor();

        const collapseBtn = page.getByRole("button", { name: "切换侧栏收起" });
        await collapseBtn.click();
        expect(await collapseBtn.evaluate((el) => document.activeElement === el)).toBe(true);

        await collapseBtn.click();
        await openMenu(page);
        const appearanceBtn = page.getByRole("button", { name: "外观" });
        expect(await appearanceBtn.getAttribute("aria-expanded")).toBe("false");
    } finally {
        await page.close();
    }
}, 30000);

test("sidebar utility icons show the shared tooltip above the control", async () => {
    const page = await newPage({ viewport: { width: 960, height: 760 } });
    try {
        await page.emulateMedia({ reducedMotion: "reduce" });
        await page.addInitScript(() => {
            if (new URLSearchParams(location.search).has("browser")) return;
            const update = async () => ({ status: "available", currentVersion: "v2.3.1", latestVersion: "v99.0.0" });
            window.go = { main: { DesktopApp: { UpdateStatus: update, CheckForUpdate: update, DownloadUpdate: async () => { throw Error("Unexpected download"); }, InstallUpdate: async () => { throw Error("Unexpected install"); } } } } as typeof window.go;
        });
        await page.goto(new URL("?utility", server.url).toString());
        const update = page.getByRole("button", { name: /下载并安装更新/ });
        expect(await page.getByRole("button", { name: /切换到[浅深]色模式/ }).count()).toBe(0);
        expect(await update.getAttribute("title")).toBeNull();
        await update.hover();
        const tooltip = page.locator(".app-workspace-sidebar-tooltip").getByText("当前有可用更新", { exact: true });
        await tooltip.waitFor({ state: "visible" });
        const hint = (await tooltip.boundingBox())!;
        const control = (await update.boundingBox())!;
        expect(hint.y + hint.height).toBeLessThan(control.y);
        await page.goto(new URL("?utility&browser", server.url).toString());
        const unavailable = page.getByRole("button", { name: "当前环境不支持自动更新" });
        expect(await unavailable.isDisabled()).toBe(true);
        await page.locator(".app-workspace-update-trigger").hover();
        await page.locator(".app-workspace-sidebar-tooltip").getByText("当前环境不支持自动更新", { exact: true }).waitFor({ state: "visible" });
    } finally {
        await page.close();
    }
}, 30000);

test("plugin market keeps loading on empty cache, clears curated error after recovery, and isolates npm search errors", async () => {
    blockCuratedRemote = true;
    const page = await newPage({ viewport: { width: 960, height: 760 } });
    try {
        await page.goto(new URL("/market", server.url).toString());
        await curatedGate.entered;
        await page.getByText("正在读取插件…").waitFor();
        expect(await page.locator(".plugin-market").innerText()).not.toContain("暂无推荐插件");

        curatedGate.release();
        await page.getByText("Eagle 资源连接器", { exact: true }).waitFor();
        expect(await page.getByRole("combobox", { name: "安装下载源" }).count()).toBe(0);
        expect(await page.getByTestId("market-tab-npm").count()).toBe(0);
        await page.getByTestId("market-more").click();

        failCuratedRemote = true;
        await page.getByRole("combobox", { name: "安装下载源" }).click();
        await page.locator(".ant-select-item-option-content").filter({ hasText: /npmjs\.org/ }).click();
        await page.getByRole("alert").filter({ hasText: "测试推荐源暂不可用" }).waitFor();

        failCuratedRemote = false;
        await page.getByRole("combobox", { name: "安装下载源" }).click();
        await page.locator(".ant-select-item-option-content").filter({ hasText: /npmmirror/ }).click();
        await page.waitForFunction(() => !document.querySelector('[role="alert"]'));
        expect(await page.locator(".plugin-market").innerText()).toContain("Eagle 资源连接器");

        failNpmSearch = true;
        await page.getByTestId("market-tab-npm").click();
        await page.getByTestId("market-npm-search-input").fill("Colab");
        await page.getByRole("alert").filter({ hasText: "社区搜索暂不可用" }).waitFor();

        await page.getByTestId("market-tab-curated").click();
        await page.waitForFunction(() => !document.querySelector('[role="alert"]'));
        expect(await page.locator(".plugin-market").innerText()).toContain("Eagle 资源连接器");
    } finally {
        await page.close();
    }
}, 30000);

test("Gemini API management opens from both Google web settings without browser pairing", async () => {
    const page = await newPage({ viewport: { width: 1100, height: 800 }, reducedMotion: "reduce" });
    try {
        await page.goto(server.url.toString());
        await openSettings(page);
        const modal = page.locator(".account-settings-modal");
        for (const name of ["Gemini 网页", "Google Flow"]) {
            await modal.getByRole("button", { name: "CLI 接入", exact: true }).click();
            await modal.getByRole("button", { name, exact: true }).click();
            await modal.getByRole("button", { name: "管理 API 接入", exact: true }).click();
            await modal.getByRole("heading", { name: "API 接入", exact: true }).waitFor({ timeout: 3000 });
            await modal.getByText("Google Gemini", { exact: true }).first().click({ timeout: 3000 });
            const editor = page.locator(".model-service-connection-modal");
            await editor.locator('input[type="password"]').first().waitFor({ timeout: 3000 });
            await editor.locator(".ant-modal-close").click();
            await editor.waitFor({ state: "hidden" });
        }
    } finally {
        await page.close();
    }
}, 30000);

test("desktop pairing waits for extension confirmation and checks all three websites only on request", async () => {
    const page = await newPage();
    let connected = false;
    const checks: string[] = [];
    try {
        await page.route("**/assistant/local-creation/**", async route => {
            const path = new URL(route.request().url()).pathname;
            if (path.includes("/browser/check/")) checks.push(path.split("/").pop()!);
            if (path.endsWith("/browser/disconnect")) connected = false;
            const data = path.endsWith("/browser/begin") ? { code: "a".repeat(64) } : {
                available: true, connected, browserOffline: !connected, detail: "已保存配对，尚未收到扩展连接。",
            };
            await route.fulfill({ json: { code: 0, data } });
        });
        await page.goto(server.url.toString());
        await openSettings(page);
        await page.evaluate(() => {
            Object.assign(window, { go: { main: { DesktopApp: { OpenBrowserPairing: async (code: string) => {
                if (code === "a".repeat(64)) document.body.dataset.opened = "yes";
            } } } } });
        });
        const modal = page.locator(".account-settings-modal");
        await modal.getByRole("button", { name: "CLI 接入", exact: true }).click();
        await modal.getByRole("button", { name: "Gemini 网页", exact: true }).click();
        await modal.getByText(/已保存配对，尚未收到扩展连接/).waitFor();
        await modal.getByRole("button", { name: "一键绑定" }).click();
        await page.locator('body[data-opened="yes"]').waitFor();
        expect(checks).toEqual([]);
        connected = true;
        await modal.getByText("浏览器已绑定。请在本地客户端选择模型。").waitFor({ timeout: 11000 });
        expect(checks).toEqual([]);
        for (const name of ["检查 Gemini", "检查 Flow", "检查 Flow Music"]) {
            await modal.getByRole("button", { name, exact: true }).click();
            await modal.getByText("网页检查通过，可以开始创作。").waitFor();
        }
        expect(checks).toEqual(["gemini-web", "google-flow", "flow-music"]);
        await modal.getByRole("button", { name: "断开共享连接" }).click();
        await modal.getByRole("button", { name: "一键绑定" }).waitFor();
    } finally { await page.close(); }
}, 20000);

test("connection overview routes to one CLI or API management view without inline account controls", async () => {
    const page = await newPage();
    try {
        await page.goto(server.url.toString());
        await openSettings(page);
        await page.evaluate(() => Object.assign(window, { go: { main: { DesktopApp: {
            LocalOllamaModels: async () => document.body.dataset.ollamaReady ? ["local1", "local2"] : ["fixture-local"],
            RevealBrowserExtension: async () => { document.body.dataset.revealed = "yes"; },
        } } } }) && true);
        const modal = page.locator(".account-settings-modal");
        const overview = modal.getByRole("button", { name: "连接总览" });
        await overview.click();
        await modal.getByText(/1 个本地模型/).waitFor({timeout:3000});
        await page.evaluate(() => { document.body.dataset.ollamaReady = "yes"; });
        await modal.getByRole("button", { name: "重新检测 Ollama" }).click();
        await modal.getByText(/2 个本地模型/).waitFor();
        expect(await modal.getByRole("button", { name: "一键绑定" }).count()).toBe(0);
        expect(await modal.locator("button.connection-row").count()).toBe(9);
        for (const name of ["Codex", "Antigravity"]) {
            const row = modal.locator("button.connection-row").filter({ hasText: name });
            await row.filter({ hasText: "已连接" }).click({ timeout: 3500 });
            await modal.getByText(new RegExp("fixture-" + name.toLowerCase())).first().waitFor({timeout:3000});
            expect(await modal.locator(".account-settings-content").getAttribute("data-section")).toBe("cli");
            await overview.click();
        }
        await modal.getByRole("button", { name: /浏览器扩展/ }).click();
        await modal.getByRole("button", { name: "一键绑定" }).waitFor();
        await modal.getByText("还没安装扩展？").click();
        await modal.getByRole("button", { name: "定位扩展" }).click();
        await page.locator('body[data-revealed="yes"]').waitFor({timeout:2000});
        await overview.click();
        await modal.getByRole("button", { name: /开发者 API/ }).click();
        expect(await modal.locator(".account-settings-content").getAttribute("data-section")).toBe("channels");
        await overview.click();
        await modal.locator("button.connection-row").filter({ hasText: "Ollama" }).click();
        await page.locator(".model-service-connection-modal").locator('input[value="http://127.0.0.1:11434/v1"]').first().waitFor({timeout:4000});
    } finally { await page.close(); }
}, 20000);

test("connection overview keeps zero credit balances and fits desktop and narrow windows in both themes", async () => {
    const page = await newPage({ viewport: { width: 1200, height: 840 }, reducedMotion: "reduce" });
    try {
        await page.route("**/local-creation/providers/pippit", route => route.fulfill({ json: { code: 0, data: {
            connected: true, catalogReady: true, credits: 0, imageModels: ["test1", "test2"], videoModels: ["test2"],
        } } }));
        await page.goto(server.url.toString());
        for (const theme of ["dark", "light"]) {
            if (theme === "light") {
                const menu = await openMenu(page);
                await menu.getByRole("button", { name: "外观", exact: true }).hover();
                await menu.getByRole("button", { name: "亮色" }).click();
                await page.reload();
            }
            await page.waitForFunction(value => document.documentElement.style.colorScheme === value, theme);
            await openSettings(page);
            const modal = page.locator(".account-settings-modal");
            await modal.getByRole("button", { name: "连接总览" }).click();
            await modal.getByRole("button", { name: /小云雀 CLI.*2 个模型可用.*0 积分/ }).waitFor();
            for (const width of [1200, 760, 375]) {
                await page.setViewportSize({ width, height: 840 });
                const result = await modal.locator(".account-settings-content").evaluate(content => {
                    const rows = [...content.querySelectorAll(".connection-row")];
                    const frame = content.getBoundingClientRect();
                    return rows.length === 9 && content.scrollWidth <= content.clientWidth + 1 &&
                        rows.every(row => row.scrollWidth <= row.clientWidth + 1 && row.getBoundingClientRect().right <= frame.right);
                });
                expect(result).toBe(true);
            }
            await page.setViewportSize({ width: 1200, height: 840 });
            await modal.getByRole("button", { name: "关闭全局设置" }).click();
            await modal.waitFor({ state: "hidden" });
        }
    } finally { await page.close(); }
}, 20000);
