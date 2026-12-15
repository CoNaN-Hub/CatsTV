import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { chromium, type Browser } from "playwright";

import type { CanvasWorkflow } from "../src/services/api/canvas-workflows";
import { compileAppStyles } from "./helpers/app-styles";

let browser: Browser;
let server: ReturnType<typeof Bun.serve>;

const savedWorkflows: CanvasWorkflow[] = [
    {
        id: "harbor-look",
        name: "港口取景流程",
        description: "角色参考与环境统一",
        definition: { version: 1, nodes: [{ id: "source", title: "参考图", mediaType: "image", role: "input" }], edges: [], outputNodeIds: ["source"] },
        createdAt: "2026-11-12T08:00:00Z",
        updatedAt: "2026-11-13T08:00:00Z",
        revision: 2,
    },
    {
        id: "teaser-sound",
        name: "预告声音流程",
        description: "Ambient location audio",
        definition: { version: 1, nodes: [{ id: "sound", title: "背景声", mediaType: "audio", role: "input" }], edges: [], outputNodeIds: ["sound"] },
        createdAt: "2026-11-15T08:00:00Z",
        updatedAt: "2026-11-15T08:00:00Z",
        revision: 1,
    },
];

beforeAll(async () => {
    const build = await Bun.build({
        entrypoints: [import.meta.dir + "/fixtures/workspace-assets-harness.tsx"],
        target: "browser",
        define: {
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
                builder.onResolve({ filter: /^@\// }, (args) => ({ path: Bun.resolveSync("../src/" + args.path.slice(2), import.meta.dir) }));
            },
        }],
    });
    if (!build.success) throw new Error(build.logs.join("\n"));
    const script = await build.outputs.find((output) => output.path.endsWith(".js"))!.text();
    const css = await compileAppStyles([await build.outputs.find((output) => output.path.endsWith(".css"))!.text()]);
    server = Bun.serve({
        port: 0,
        fetch(request) {
            const url = new URL(request.url);
            if (url.pathname === "/harness.js") return new Response(script, { headers: { "Content-Type": "application/javascript" } });
            if (url.pathname === "/harness.css") return new Response(css, { headers: { "Content-Type": "text/css" } });
            return new Response('<html><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/harness.css"><body><div id="root"></div><script type="module" src="/harness.js"></script></body></html>', { headers: { "Content-Type": "text/html" } });
        },
    });
    const executablePath = [process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].find((path): path is string => Boolean(path && existsSync(path)));
    browser = await chromium.launch({ executablePath, headless: true });
}, 60_000);

afterAll(async () => {
    server?.stop(true);
    await browser?.close();
}, 20_000);

test("expanded assets reads saved canvas workflows and searches within the templates tab", async () => {
    const page = await browser.newPage();
    try {
        await page.route("**/api/canvas-workflows", (route) => route.fulfill({ json: { code: 0, data: { workflows: savedWorkflows }, msg: "ok" } }));
        await page.goto(new URL("/assets?tab=templates", server.url).href);
        const search = page.getByRole("searchbox", { name: "搜索模板" });
        await page.getByText("港口取景流程", { exact: true }).waitFor({ timeout: 3000 });
        await search.fill("  AMBIENT  ");
        await page.getByText("预告声音流程", { exact: true }).waitFor();
        expect(await page.getByText("港口取景流程", { exact: true }).count()).toBe(0);
        await search.fill("找不到的模板");
        await page.getByText("没有匹配的模板", { exact: true }).waitFor();
        expect(new URL(page.url()).searchParams.get("tab")).toBe("templates");
    } finally {
        await page.close();
    }
}, 12_000);

test("compact assets shows generated history and the real library in the current workspace", async () => {
    const page = await browser.newPage({ viewport: { width: 1000, height: 540 } });
    try {
        await page.goto(new URL("/project?selected=harbor", server.url).href);
        const panel = page.getByRole("region", { name: "素材库" });
        await panel.getByText("我的文件夹", { exact: true }).waitFor();
        await panel.getByRole("button", { name: /^角色/ }).click();
        await panel.getByRole("button", { name: "返回素材目录" }).click();
        const search = panel.getByRole("searchbox", { name: "搜索素材" });
        await search.pressSequentially("港口");
        await panel.getByRole("button", { name: "查看素材：港口参考图" }).waitFor();
        await search.clear();
        await panel.getByRole("tab", { name: "历史" }).click();
        await panel.getByRole("button", { name: "查看生成结果：生成的港口剧照" }).waitFor();
        await panel.getByRole("button", { name: "列表视图" }).click();
        expect(await panel.getByRole("button", { name: "列表视图" }).getAttribute("aria-pressed")).toBe("true");
        await panel.getByRole("combobox", { name: "生成类型" }).selectOption("video");
        await panel.getByText("没有匹配的生成结果", { exact: true }).waitFor();
        await panel.getByRole("combobox", { name: "生成类型" }).selectOption("image");
        await panel.getByRole("searchbox", { name: "搜索生成历史" }).fill("没有的剧照");
        await panel.getByText("没有匹配的生成结果", { exact: true }).waitFor();
        await panel.getByRole("searchbox", { name: "搜索生成历史" }).fill("港口");
        await panel.getByRole("button", { name: "查看生成结果：生成的港口剧照" }).waitFor();

        await panel.getByRole("tab", { name: "资产" }).click();
        await panel.getByText("全部素材").click();
        await panel.getByRole("button", { name: "查看素材：港口参考图" }).waitFor();
        await panel.getByRole("button", { name: "筛选素材" }).click();
        await panel.getByRole("combobox", { name: "项目来源" }).selectOption("港口项目");
        expect(await panel.getByRole("button", { name: "查看素材：森林参考图" }).count()).toBe(0);
        expect(await panel.getByRole("button", { name: "查看生成结果：生成的港口剧照" }).count()).toBe(0);

        const fileChooser = page.waitForEvent("filechooser");
        await panel.getByRole("button", { name: "本地导入" }).click();
        await page.getByRole("menuitem", { name: "上传资产", exact: true }).click();
        expect((await fileChooser).isMultiple()).toBe(true);
        expect(new URL(page.url()).pathname + new URL(page.url()).search).toBe("/project?selected=harbor");
        expect(await page.getByRole("main", { name: "当前画布" }).isVisible()).toBe(true);
        await panel.getByRole("button", { name: "关闭素材库" }).click();
        expect(await panel.count()).toBe(0);
    } finally {
        await page.close();
    }
}, 12_000);

test("templates stays in the compact panel and only the expand command opens the full tab", async () => {
    const page = await browser.newPage({ viewport: { width: 390, height: 680 } });
    try {
        const workspace = new URL("/project?selected=harbor", server.url).href;
        let unsuccessfulRead = true;
        await page.route("**/api/canvas-workflows", (route) => {
            if (unsuccessfulRead) {
                unsuccessfulRead = false;
                return route.fulfill({ status: 503, json: { code: 503, data: null, msg: "暂时不可用" } });
            }
            return route.fulfill({ json: { code: 0, data: { workflows: [] }, msg: "ok" } });
        });
        await page.goto(workspace);
        const panel = page.getByRole("region", { name: "素材库" });
        const templateTab = panel.getByRole("tab", { name: "模板" });
        await templateTab.click();
        await panel.getByText("模板读取失败", { exact: true }).waitFor();
        expect(page.url()).toBe(workspace);
        expect(await panel.getByText("还没有模板", { exact: true }).count()).toBe(0);
        await panel.getByRole("button", { name: /^重\s*试$/u }).click();
        await panel.getByText("还没有模板", { exact: true }).waitFor();
        await panel.getByRole("button", { name: "展开素材库" }).click();
        await page.waitForURL("**/assets?tab=templates");
        await page.getByRole("heading", { name: "模板", exact: true }).waitFor();
        await page.getByRole("button", { name: "收起资产页" }).click();
        await page.waitForURL(workspace);
    } finally {
        await page.close();
    }
}, 12_000);
