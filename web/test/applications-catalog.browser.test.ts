import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { build } from "vite";
import type { BackendPlugin } from "@/services/api/plugins";
import type { MarketItem, PublishPlan, PublicMarketSkill } from "@/services/api/skill-market";
import type { Skill } from "@/services/api/skills";

let browser: Browser;
let server: ReturnType<typeof Bun.serve>;
let outputDir: string;

const publishedSkill = (skillId: string, skillName: string, description: string): Skill => ({
    skillId, skillName, description, instruction: "# 实例说明", versionId: `${skillId}-v1`, version: "1.0.0", contentHash: "example", fileCount: 1, totalBytes: 17,
    sourceType: "builtin", sourceUrl: "", sourceRef: "", sourceSubdir: "", sourceCommit: "", syncStatus: "synced", autoUpdate: false, status: 1, markdownUrl: "",
    createdAt: "2026-11-19", updatedAt: "2026-11-19", source: 3, tag: "drama", sortWeight: 100, isPrivate: false, likeCount: 0, isLike: false,
    ownerUid: "beeftv-official", effectiveUser: { name: "Cat‘s TV 官方", avatarUrl: "", uid: "beeftv-official" }, originalSkillId: null, showcaseMedia: [],
    addedCount: 0, isTest: false, extraInfo: "", isAdded: true, isOwner: false,
});
const builtins = [
    publishedSkill("14811816970252", "剧本资产视频一条龙创作", "从一句创意制作成完整短片"),
    publishedSkill("novel-to-manju-agent", "小说改编漫剧 Agent", "原文对白与分镜"),
    publishedSkill("ai-drama-reference-art", "AI短剧参考图提示词编写", "短剧角色与场景"),
    publishedSkill("seedance-clip-writer", "Seedance 视频提示词编写", "镜头提示词"),
];
const marketEntry: MarketItem = {
    skillId: "market-skill", releaseId: "market-release", name: "市场短剧技能", description: "仅在技能详情显示的市场简介。", versionLabel: "1.0.0", license: "MIT",
    sourceUrl: "", requirements: [], showcase: [], author: "示例作者", compatibility: { status: "supported", reasons: [] }, verification: "unverified",
};
const secondMarketEntry = { ...marketEntry, skillId: "market-skill-next", releaseId: "market-release-next", name: "第二页短剧技能" };
const publicSkill: PublicMarketSkill = { id: "public-skill", source: "example/public", skillId: "short-drama", name: "公共短剧技能", installs: 2, sourceUrl: "https://github.com/example/public" };
const plan: PublishPlan = {
    planId: "local-plan", skillId: "local-skill", versionId: "v1", archiveSha256: "example", instruction: "# 本机草稿", files: [], status: "awaiting_upload_confirmation",
    createdAt: "2026-11-19", metadata: { name: "短剧投稿草稿", description: "仅在投稿详情显示的简介。", versionLabel: "1.0.0", license: "MIT", sourceUrl: "", requirements: [], showcase: [] },
};
const nativeMarket: BackendPlugin = {
    manifest: { id: "beeftv-plugin-market", name: "插件市场", version: "0.1.4", description: "Cat‘s TV 插件市场", client: "client/index.js", permissions: ["external.open"], contributes: {} },
    source: "official", packageSpec: "beeftv-plugin-market", fileName: "", package: "", sha256: "", installedAt: "", updatedAt: "", status: "enabled",
    management: { origin: "official", kind: "application", activationScope: "system", configurationScope: "none" },
};
const packageSource = Bun.file(new URL("../../plugin-packages/beeftv-plugin-market/client/index.js", import.meta.url));

const envelope = (data: unknown) => Response.json({ code: 0, data, msg: "" });
function matchesQuery(q: string | null, value: string) {
    return !q || value.toLowerCase().includes(q.toLowerCase());
}

function api(url: URL) {
    const { pathname, searchParams } = url;
    if (pathname === "/api/skills") {
        const skills = searchParams.get("scope") === "created" ? [] : builtins.filter(({ skillName }) => matchesQuery(searchParams.get("search"), skillName));
        return envelope({ skills, totalCount: skills.length, hasMore: false });
    }
    if (pathname === "/api/skills/market/search") {
        const item = searchParams.get("page") === "2" ? secondMarketEntry : marketEntry;
        const items = matchesQuery(searchParams.get("q"), item.name) ? [item] : [];
        return envelope({ items, total: items.length ? 21 : 0 });
    }
    if (pathname === "/api/skills/market/public") return envelope({ items: matchesQuery(searchParams.get("q"), publicSkill.name) ? [publicSkill] : [], total: 1 });
    if (pathname.startsWith("/api/skills/market/releases/")) return envelope({ ...marketEntry, contentHash: "example", archiveSha256: "example", archiveBytes: 17, publishedAt: "2026-11-19", files: [] });
    if (pathname === "/api/skills/market/authorization") return envelope({ connected: false });
    if (pathname === "/api/skills/market/publish-plans") return envelope({ items: [plan] });
    if (/^\/api\/skills\/[^/]+\/files$/.test(pathname)) return envelope({ files: [] });
    if (pathname.startsWith("/api/skills/")) return envelope({ skill: builtins.find(({ skillId }) => pathname.endsWith(`/${skillId}`)) });
    if (pathname === "/api/assistant/settings") return envelope({ skillScriptAutoRun: false });
    if (pathname === "/api/plugins") return envelope({ plugins: [nativeMarket], states: {} });
    if (pathname === "/api/plugins/updates") return envelope({ updates: [], upToDate: [] });
    if (pathname.includes("/beeftv-plugin-market/files/client/index.js")) return new Response(packageSource, { headers: { "Content-Type": "text/javascript" } });
    if (pathname === "/api/plugins/market/readme") return envelope({ readme: "# ComfyUI" });
    if (pathname === "/api/plugins/market/curated") return envelope({ items: [
        { id: "beeftv-plugin-comfyui", name: "ComfyUI", description: "按工作流连接到 ComfyUI。", version: "1.0.0", packageName: "beeftv-plugin-comfyui" },
    ] });
    return new Response("unhandled fixture endpoint", { status: 404 });
}

beforeAll(async () => {
    outputDir = mkdtempSync(join(tmpdir(), "beeftv-applications-"));
    await build({
        configFile: false,
        root: join(import.meta.dir, ".."),
        publicDir: false,
        logLevel: "error",
        resolve: { alias: { "@": join(import.meta.dir, "../src") } },
        define: { __APP_VERSION__: '"0.0.0-test"', __BEEFTV_HEAVY_MEDIA_ENABLED__: "false" },
        build: { outDir: outputDir, rolldownOptions: { input: join(import.meta.dir, "fixtures/applications-catalog-harness.html") } },
    });
    server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
        const url = new URL(request.url);
        if (url.pathname.startsWith("/api/")) return api(url);
        const asset = url.pathname === "/tools" ? "test/fixtures/applications-catalog-harness.html" : url.pathname;
        const file = Bun.file(join(outputDir, asset));
        return existsSync(file.name!) ? new Response(file) : new Response("Not found", { status: 404 });
    } });
    const executablePath = [process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].find((path): path is string => Boolean(path && existsSync(path)));
    browser = await chromium.launch({ executablePath, headless: true });
}, 60_000);

afterAll(async () => {
    await browser?.close();
    server?.stop(true);
    if (outputDir) rmSync(outputDir, { recursive: true, force: true });
});

async function open(page: Page, search = "") {
    page.setDefaultTimeout(8000);
    await page.goto(new URL(`/tools${search}`, server.url).href);
    await page.getByRole("navigation", { name: "工作台导航" }).waitFor({ timeout: 8_000 });
}

test("toolbox navigation keeps the inspiration cover and opens the real skill detail", async () => {
    const page = await browser.newPage({ viewport: { width: 1240, height: 820 } });
    try {
        await open(page);
        const navigation = page.getByRole("navigation", { name: "工作台导航" });
        expect(await navigation.getByRole("link").allTextContents()).toEqual(["工具", "插件", "Skill", "灵感"]);
        await navigation.getByRole("link", { name: "灵感" }).click();
        const hero = page.getByRole("region", { name: "剧本资产视频一条龙创作" });
        await hero.waitFor();
        const cover = hero.locator("img");
        await cover.evaluate(async (element: HTMLImageElement) => { await element.decode(); });
        expect(await cover.evaluate((element: HTMLImageElement) => element.naturalWidth)).toBeGreaterThan(0);
        const search = page.getByRole("searchbox", { name: "搜索灵感" });
        await search.fill("不存在的精选项");
        await hero.waitFor({ state: "hidden" });
        await search.fill("剧本资产视频一条龙创作");
        await hero.waitFor();
        await hero.getByRole("link", { name: "查看技能" }).click();
        await page.getByRole("dialog").getByRole("heading", { name: "剧本资产视频一条龙创作" }).waitFor();
        expect(new URL(page.url()).searchParams.get("tab")).toBe("skills");
    } finally { await page.close(); }
}, 20_000);

test("each inspiration template saves a separate connected canvas without starting a generation", async () => {
    const page = await browser.newPage();
    try {
        const writes: string[] = [];
        const saved: string[] = [];
        page.on("request", req => { if (req.method() !== "GET") writes.push(req.url()); });
        await page.route("**/api/canvas-projects/*", async route => {
            const { project } = route.request().postDataJSON();
            const ids = new Set(project.nodes.map((node: { id: string }) => node.id));
            expect(ids.size).toBe(3);
            expect(project.connections).toHaveLength(2);
            for (const edge of project.connections) {
                expect(ids.has(edge.fromNodeId) && ids.has(edge.toNodeId)).toBe(true);
            }
            saved.push(project.id);
            await route.fulfill({ json: { code: 0, msg: "", data: { project: { id: project.id, revision: 1 } } } });
        });
        for (const title of ["水塔下的重逢", "角色三视图", "光影特写"]) {
            await open(page, "?tab=inspiration");
            const card = page.getByRole("article").filter({ hasText: title });
            await card.getByRole("button", { name: "用模板新建画布" }).click();
            await page.waitForURL("**/canvas/*");
            expect(new URL(page.url()).pathname).toBe(`/canvas/${saved.at(-1)}`);
        }
        expect(new Set(saved).size).toBe(3);
        expect(writes).toHaveLength(3);
    } finally { await page.close(); }
}, 30_000);

test("skills open on the installed list, fetch public sources only on demand and isolate plugin search", async () => {
    const page = await browser.newPage({ viewport: { width: 390, height: 700 } });
    try {
        let publicRequests = 0;
        let updateRequests = 0;
        page.on("request", request => {
            const { pathname } = new URL(request.url());
            if (pathname === "/api/skills/market/public") publicRequests++;
            if (pathname === "/api/plugins/updates") updateRequests++;
        });
        await open(page, "?tab=builtin&theme=light");
        await page.getByRole("heading", { name: "还没有安装插件" }).waitFor();
        expect(await page.getByText("画布 Agent").count()).toBe(0);
        const tabs = page.getByRole("navigation", { name: "工作台导航" });
        await tabs.getByRole("link", { name: "Skill", exact: true }).click();
        await page.getByRole("switch", { name: "启用小说改编漫剧 Agent" }).waitFor();
        await page.getByRole("button", { name: "Skill 市场" }).click();
        const search = page.getByRole("searchbox", { name: "搜索 Skill" });
        await search.fill("短剧");
        await page.getByRole("button", { name: "市场短剧技能", exact: true }).waitFor();
        expect(publicRequests).toBe(0);
        const marketEntryRow = page.getByRole("article").filter({ has: page.getByRole("button", { name: "市场短剧技能", exact: true }) });
        expect(await marketEntryRow.innerText()).not.toContain(marketEntry.description);
        await page.getByRole("button", { name: "下一页" }).click();
        await page.getByRole("button", { name: "第二页短剧技能", exact: true }).waitFor();
        await page.getByRole("button", { name: "更多来源" }).click();
        await page.getByRole("menuitem", { name: "公共技能目录" }).click();
        await page.getByRole("button", { name: "公共短剧技能", exact: true }).waitFor();
        expect(publicRequests).toBe(1);
        await page.getByRole("button", { name: "更多技能操作" }).click();
        await page.getByRole("menuitem", { name: "我的投稿" }).click();
        await page.getByRole("button", { name: "短剧投稿草稿", exact: true }).waitFor();
        await page.getByRole("button", { name: "我的 Skill" }).click();
        await page.getByRole("switch", { name: "启用AI短剧参考图提示词编写" }).waitFor();
        await tabs.getByRole("link", { name: "插件", exact: true }).click();
        await page.getByRole("link", { name: "插件市场", exact: true }).click();
        const pluginSearch = page.getByRole("searchbox", { name: "搜索插件" });
        expect(await pluginSearch.inputValue()).toBe("");
        await pluginSearch.fill("ComfyUI");
        await page.getByRole("button", { name: "查看ComfyUI详情" }).waitFor();
        expect(new URL(page.url()).searchParams.get("tab")).toBe("plugins");
        expect(await page.getByRole("searchbox").count()).toBe(1);
        expect(updateRequests).toBe(0);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    } finally { await page.close(); }
}, 25_000);

test("old connector links lead straight to plugin details through the market", async () => {
    const page = await browser.newPage();
    try {
        await open(page, "?tab=connectors");
        expect(await page.getByRole("link", { name: "插件市场", exact: true }).getAttribute("aria-current")).toBe("page");
        await page.getByRole("button", { name: "查看ComfyUI详情" }).click();
        await page.getByRole("dialog").getByText(/ComfyUI/).first().waitFor();
    } finally { await page.close(); }
}, 20_000);

test("a disabled plugin center blocks its deep links while skills remain available", async () => {
    const page = await browser.newPage();
    try {
        await open(page, "?tab=plugins&noPlugins=1");
        await page.getByRole("heading", { name: "插件暂不可用" }).waitFor();
        const navigation = page.getByRole("navigation", { name: "工作台导航" });
        expect(await page.getByRole("link", { name: "插件市场" }).count()).toBe(0);
        await navigation.getByRole("link", { name: "Skill", exact: true }).click();
        await page.getByRole("button", { name: "我的 Skill" }).waitFor();
    } finally { await page.close(); }
}, 20_000);
