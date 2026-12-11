import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { chromium, type Browser } from "playwright";

import { createModelChannel, defaultConfig, type AiConfig } from "@/stores/use-config-store";

let browser: Browser;
let server: ReturnType<typeof Bun.serve>;
let revision = 1;
let rejectGeminiToken = false;
let rejectedGeminiToken: string | null = null;
let uiSessions = 0;
let config: AiConfig = {
    ...defaultConfig,
    channels: [createModelChannel({
        id: "studio", name: "工作室渠道", baseUrl: "https://studio.example/v1", apiKey: "studio-old-key", models: ["gemini-flash", "claude-sonnet"],
    }), createModelChannel({
        id: "other", name: "其他渠道", baseUrl: "https://other.example/v1", apiKey: "other-key", models: ["gpt-5"],
    })],
};

beforeAll(async () => {
    const build = await Bun.build({ entrypoints: [import.meta.dir + "/fixtures/settings-model-catalog-harness.tsx"], target: "browser", define: {
        "import.meta.env.DEV": "false", "import.meta.env.PROD": "true", "import.meta.env.MODE": '"production"',
        "import.meta.env.VITE_CANVAS_BACKEND_URL": '"/api"', "process.env.NODE_ENV": '"production"',
    }, plugins: [{ name: "source", setup(builder) {
        builder.onResolve({ filter: /^@\/components\/model-logo$/ }, () => ({ path: "model-logo", namespace: "test-icons" }));
        builder.onLoad({ filter: /.*/, namespace: "test-icons" }, () => ({ contents: "export function ModelLogo() { return null; }", loader: "js" }));
        builder.onResolve({ filter: /^@\// }, args => ({ path: Bun.resolveSync("../src/" + args.path.slice(2), import.meta.dir) }));
    } }] });
    if (!build.success) throw new Error(build.logs.join("\n"));
    const js = await build.outputs.find(item => item.path.endsWith(".js"))!.text();
    const css = await build.outputs.find(item => item.path.endsWith(".css"))!.text();
    server = Bun.serve({ port: 0, async fetch(request) {
        const path = new URL(request.url).pathname;
        if (path === "/harness.js") return new Response(js, { headers: { "Content-Type": "application/javascript" } });
        if (path === "/harness.css") return new Response(css, { headers: { "Content-Type": "text/css" } });
        if (path === "/api/assistant/ui-session") return Response.json({ code: 0, data: { token: `test-${++uiSessions}`, expiresAt: new Date(Date.now() + 60000).toISOString() } });
        if (path.startsWith("/api/assistant/local-creation/providers/")) {
            const provider = path.split("/").at(-1);
            if (provider === "gemini-web" && rejectGeminiToken) {
                const token = request.headers.get("X-Beeftv-Ui-Session");
                rejectedGeminiToken ??= token;
                if (token === rejectedGeminiToken) {
                    return Response.json({ code: 403, reason: "unauthenticated", msg: "会话已失效" }, { status: 403 });
                }
            }
            return Response.json({ code: 0, data: provider === "gemini-web" ? {
                available: true, connected: true, catalogReady: true, models: ["gemini-web-4-hydrogen"],
                modelNames: { "gemini-web-4-hydrogen": "4 Hydrogen" }, imageModels: ["Nano Banana 3"],
            } : { available: false, connected: false } });
        }
        if (path === "/api/workspace/model-config") {
            if (request.method === "GET") return Response.json({ code: 0, data: { config, revision } });
            const body = await request.json() as { config: AiConfig; expectedRevision: number };
            if (body.expectedRevision !== revision) return Response.json({ code: 1 }, { status: 409 });
            config = body.config;
            return Response.json({ code: 0, data: { saved: true, revision: ++revision } });
        }
        return new Response('<html><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/harness.css"><body><div id="root"></div><script type="module" src="/harness.js"></script></body></html>', { headers: { "Content-Type": "text/html" } });
    } });
    const executablePath = [process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].find((item): item is string => Boolean(item && existsSync(item)));
    browser = await chromium.launch({ executablePath, headless: true });
}, 30000);

afterAll(async () => { server?.stop(true); await browser?.close(); }, 30000);

test("model settings filter catalog entries and persist an origin-bound Key preset through reload", async () => {
    const page = await browser.newPage({ viewport: { width: 390, height: 850 } });
    page.setDefaultTimeout(4000);
    try {
        await page.goto(server.url.toString());
        const gemini = page.getByRole("region", { name: "gemini-flash" });
        const claude = page.getByRole("region", { name: "claude-sonnet" });
        await gemini.waitFor();
        await page.getByRole("region", { name: "Gemini 网页" }).getByText("4 Hydrogen", { exact: true }).waitFor();
        await page.getByRole("button", { name: "Gemini", exact: true }).click();
        expect(await claude.count()).toBe(0);
        await gemini.getByRole("button", { name: "标记不常用" }).click();
        await gemini.waitFor({ state: "detached" });
        await page.getByRole("switch", { name: "显示不常用模型" }).click();
        await gemini.getByRole("button", { name: "配置", exact: true }).click();
        expect(await page.getByLabel("选中的配置").textContent()).toBe("studio/gemini-flash");

        const target = page.getByRole("combobox", { name: "应用渠道" });
        await target.click();
        await page.getByText("工作室渠道", { exact: true }).last().click();
        const key = page.getByLabel("全局默认 Key", { exact: true });
        expect(await key.getAttribute("type")).toBe("password");
        await key.fill("studio-backup-key");
        await page.getByLabel("自定义标签").fill("备份");
        await page.getByRole("button", { name: "添加", exact: true }).click();
        await page.getByText("Key 预设已保存", { exact: true }).waitFor();
        expect(config.channels[0]?.apiKey).toBe("studio-old-key");

        await page.reload();
        await target.click();
        await page.getByText("工作室渠道", { exact: true }).last().click();
        await page.getByRole("combobox", { name: "Key 预设" }).click();
        await page.getByText("备份", { exact: true }).last().click();
        await page.getByRole("button", { name: "保存 Key", exact: true }).click();
        await page.getByText("此渠道的默认 Key 已保存", { exact: true }).waitFor();
        expect(config.channels.slice(0, 2).map(channel => channel.apiKey)).toEqual(["studio-backup-key", "other-key"]);

        await page.getByRole("button", { name: "3D", exact: true }).click();
        await page.getByText("此分类暂无已配置模型").waitFor();
        expect(await page.getByLabel("全局地址", { exact: true }).count()).toBe(1);
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    } finally {
        await page.close();
    }
}, 30000);

test("model-channel settings keep empty groups and hide a browser provider from the assistant menu", async () => {
    const page = await browser.newPage();
    page.setDefaultTimeout(4000);
    try {
        await page.goto(new URL("?visibility", server.url).href);
        const gateway = page.getByRole("region", { name: "中转聚合网关", exact: true });
        await gateway.getByText("暂无渠道", { exact: true }).waitFor();
        const platform = page.getByRole("region", { name: "第三方模型平台", exact: true });
        await platform.getByRole("button", { name: /Lovart/ }).waitFor();
        await page.getByRole("region", { name: "自定义渠道", exact: true })
            .getByRole("button", { name: /工作室渠道/ }).waitFor();
        const official = page.getByRole("region", { name: "官方与本地工具", exact: true });
        const gemini = official.getByRole("button", { name: /Gemini 网页/ });
        await gemini.locator("[data-configured=true]").waitFor({ state: "attached" });
        const trigger = page.getByRole("combobox", { name: "助手模型", exact: true });
        const menu = page.getByRole("dialog", { name: "选择助手模型", exact: true });
        await trigger.click();
        const geminiChannel = menu.getByRole("button", { name: "Gemini 网页", exact: true });
        await geminiChannel.waitFor();
        await menu.getByRole("searchbox").press("Escape");
        await gemini.click();
        expect(await gemini.getAttribute("aria-pressed")).toBe("false");
        await trigger.click();
        await menu.waitFor();
        expect(await geminiChannel.count()).toBe(0);
    } finally {
        await page.close();
    }
}, 25000);

test("an open model catalog refreshes a session rejected after the local backend restarts", async () => {
    const page = await browser.newPage();
    const initialSessionCount = uiSessions;
    try {
        rejectGeminiToken = true;
        await page.goto(server.url.toString());
        await page.getByRole("region", { name: "Gemini 网页", exact: true }).getByText("4 Hydrogen", { exact: true }).waitFor({ timeout: 3500 });
        expect(rejectedGeminiToken).not.toBeNull();
        expect(uiSessions - initialSessionCount).toBe(2);
    } finally {
        rejectGeminiToken = false;
        rejectedGeminiToken = null;
        await page.close();
    }
}, 15000);
