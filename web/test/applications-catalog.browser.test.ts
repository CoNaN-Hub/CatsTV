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
    ownerUid: "catstv-official", effectiveUser: { name: "Cat’s TV 官方", avatarUrl: "", uid: "catstv-official" }, originalSkillId: null, showcaseMedia: [],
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
    manifest: { id: "catstv-plugin-market", name: "插件市场", version: "0.1.4", description: "Cat’s TV 插件市场", client: "client/index.js", permissions: ["external.open"], contributes: {} },
    source: "official", packageSpec: "catstv-plugin-market", fileName: "", package: "", sha256: "", installedAt: "", updatedAt: "", status: "enabled",
    management: { origin: "official", kind: "application", activationScope: "system", configurationScope: "none" },
};
const packageSource = Bun.file(new URL("../../plugin-packages/catstv-plugin-market/client/index.js", import.meta.url));

const envelope = (data: unknown) => Response.json({ code: 0, data, msg: "" });
function matchesQuery(q: string | null, value: string) {
    return !q || value.toLowerCase().includes(q.toLowerCase());
}

function api(url: URL) {
    const { pathname, searchParams } = url;
    if (pathname === "/api/skills/added") return envelope({ skills: builtins });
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
    if (pathname.includes("/catstv-plugin-market/files/client/index.js")) return new Response(packageSource, { headers: { "Content-Type": "text/javascript" } });
    if (pathname === "/api/plugins/market/readme") return envelope({ readme: "# Eagle" });
    if (pathname === "/api/plugins/market/curated") return envelope({ items: [
        { id: "catstv-plugin-eagle-asset-connector", name: "Eagle", description: "连接到 Eagle 素材库。", version: "1.0.0", packageName: "catstv-plugin-eagle-asset-connector" },
    ] });
    return new Response("unhandled fixture endpoint", { status: 404 });
}

beforeAll(async () => {
    outputDir = mkdtempSync(join(tmpdir(), "catstv-applications-"));
    await build({
        configFile: false,
        root: join(import.meta.dir, ".."),
        publicDir: false,
        logLevel: "error",
        resolve: { alias: { "@/pages/inspiration/rebuild-runtime": join(import.meta.dir, "fixtures/rebuild-runtime.ts"), "@": join(import.meta.dir, "../src") } },
        define: { __APP_VERSION__: '"0.0.0-test"', __CATSTV_HEAVY_MEDIA_ENABLED__: "false" },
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

test("inspiration filters examples and keeps favorites after reload without installing", async () => {
    const page = await browser.newPage({ viewport: { width: 1240, height: 820 } });
    try {
        const writes: string[] = [];
        page.on("request", req => { if (req.method() !== "GET") writes.push(req.url()); });
        await open(page);
        const navigation = page.getByRole("navigation", { name: "工作台导航" });
        expect(await navigation.getByRole("link").allTextContents()).toEqual(["工具", "插件", "Skill", "灵感"]);
        await navigation.getByRole("link", { name: "灵感" }).click();
        const search = page.getByRole("searchbox", { name: "搜索灵感" });
        const firstRowCount = () => page.getByRole("article").evaluateAll(cards =>
            cards.filter(card => card.getBoundingClientRect().top === cards[0].getBoundingClientRect().top).length);
        await page.getByRole("button", { name: "查看 雨夜追踪分镜" }).waitFor();
        await page.setViewportSize({ width: 1800, height: 820 });
        expect(await firstRowCount()).toBe(3);
        await page.setViewportSize({ width: 750, height: 820 });
        expect(await firstRowCount()).toBe(2);
        await page.setViewportSize({ width: 390, height: 820 });
        expect(await firstRowCount()).toBe(1);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        await page.setViewportSize({ width: 1240, height: 820 });
        expect(await firstRowCount()).toBe(3);
        await page.getByRole("button", { name: "外部", exact: true }).click();
        await page.getByRole("button", { name: "查看 音乐 MV 分镜" }).click();
        await page.getByText("同步并安装", { exact: true }).waitFor();
        await page.getByText("使用 Skill", { exact: true }).waitFor();
        await page.keyboard.press("Escape");
        await search.fill("TapNow");
        await page.getByRole("button", { name: "内置", exact: true }).click();
        await page.getByRole("button", { name: "查看 雨夜追踪分镜" }).waitFor();
        expect(await search.inputValue()).toBe("");
        expect(await page.getByRole("article").count()).toBe(8);
        await search.fill("zenstory 水洼");
        const card = page.getByRole("article");
        expect(await card.innerText()).not.toContain("@zenstory-ai");
        await card.getByText("已内置", { exact: true }).waitFor();
        await card.getByRole("button", { name: "收藏 雨夜追踪分镜" }).click();
        await card.getByRole("button", { name: "取消收藏 雨夜追踪分镜" }).waitFor();
        await search.fill("");
        await page.reload();
        await page.getByRole("button", { name: "我的收藏" }).click();
        await card.getByRole("button", { name: "查看 雨夜追踪分镜" }).click();
        const dialog = page.getByRole("dialog");
        await dialog.getByText("已内置", { exact: true }).waitFor();
        await dialog.getByText("@zenstory-ai", { exact: true }).waitFor();
        expect(await dialog.getByText("安装 Skill", { exact: true }).count()).toBe(0);
        await page.getByRole("heading", { name: "短剧分镜与首尾帧提示词" }).waitFor();
        await page.getByRole("button", { name: /blocking-playbooks/ }).click();
        await page.getByRole("heading", { name: /场面调度手册/ }).first().waitFor();
        await page.getByRole("button", { name: "放大阅读区" }).click();
        await page.getByRole("button", { name: "还原阅读区" }).click();
        await page.getByRole("button", { name: "创作示例" }).click();
        expect(await page.getByRole("textbox", { name: "创作示例" }).inputValue()).toContain("水洼");
        expect(writes).toHaveLength(0);
    } finally { await page.close(); }
}, 20_000);

test("website preview excludes navigation, reads relative references and never installs without confirmation", async () => {
    const page = await browser.newPage();
    try {
        const calls: string[] = [];
        await page.route("**/api/skills/discover/page", route => {
            const { url } = route.request().postDataJSON();
            calls.push(url);
            const html = url.endsWith("/story/");
            const content = html ? "<nav>菜单</nav><article><h1>分镜指南</h1><div>Skill</div><div>skill.md</div><p>参考 references/guide.md</p><script>ignore</script></article>" : "参考正文";
            return route.fulfill({ json: { code: 0, data: { html, content } } });
        });
        await open(page, "?tab=inspiration");
        await page.getByText("导入网页", { exact: true }).click();
        await page.getByLabel("技能网页或内容").fill("https://example.org/story/");
        await page.getByText("提取并预览", { exact: true }).click();
        expect(await page.getByLabel("技能名称").inputValue()).toBe("分镜指南");
        expect(await page.getByLabel("技能正文").inputValue()).toBe("参考 references/guide.md");
        await page.getByRole("button", { name: "guide.md" }).click();
        expect(await page.getByLabel("参考文件正文").inputValue()).toBe("参考正文");
        expect(calls).toEqual(["https://example.org/story/", "https://example.org/story/references/guide.md"]);
        await page.getByRole("dialog").getByRole("button", { name: /返\s*回/ }).click();
        await page.getByLabel("技能网页或内容").fill("导演手册\nSkill skill.md\nReference file a.md\nReference file b.md\nskill.md\n完整正文\nReference file a.md\n第一份内容");
        await page.getByText("提取并预览", { exact: true }).click();
        expect(await page.getByLabel("技能正文").inputValue()).toBe("完整正文");
        expect(await page.getByRole("button", { name: "安装到我的 Skill" }).isDisabled()).toBe(true);
        expect(calls.length).toBe(2);
    } finally { await page.close(); }
}, 25_000);

test("website instructions and pasted reference files install privately together", async () => {
    const page = await browser.newPage();
    try {
        let form = "";
        const imported = { ...builtins[0], isOwner: true, isInstalled: true, skillId: "local-story", sourceType: "zip", skillName: "镜头检查" };
        await page.route("**/api/skills?*", route => route.fulfill({ json: { code: 0, data: { skills: form ? [imported] : [] } } }));
        const writes: string[] = [];
        await page.route("**/api/skills/local-story**", route => {
            const request = route.request();
            const path = new URL(request.url()).pathname;
            if (request.method() === "GET") return route.fulfill({ json: { code: 0, data: { skill: imported, files: [] } } });
            writes.push(request.method() + " " + path);
            imported.isAdded = imported.isInstalled = request.method() === "POST";
            return route.fulfill({ json: { code: 0, data: { skill: imported } } });
        });
        await page.route("**/api/skills/install", route => {
            form = route.request().postData() || "";
            return route.fulfill({ json: { code: 0, data: { skill: imported } } });
        });
        await open(page, "?tab=inspiration");
        await page.getByText("管理来源").click();
        await page.getByText("粘贴正文", { exact: true }).click();
        await page.getByLabel("技能名称").fill("镜头检查");
        const body = page.getByLabel("技能正文");
        const submit = page.getByRole("button", { name: "安装到我的 Skill" });
        await body.fill("请阅读 references/guide.md");
        expect(await submit.isDisabled()).toBe(true);
        await page.getByRole("button", { name: "references/guide.md" }).click();
        expect(await page.getByLabel("参考文件路径").inputValue()).toBe("references/guide.md");
        expect(await submit.isDisabled()).toBe(true);
        await page.getByLabel("参考文件正文").fill("请逐镜检查连续性。");
        await submit.click();
        await page.getByRole("button", { name: "查看 镜头检查" }).waitFor();
        await page.reload();
        await page.getByRole("button", { name: "已安装", exact: true }).click();
        const installed = page.getByRole("button", { name: "查看 镜头检查" });
        await installed.getByText("已安装", { exact: true }).waitFor();
        await installed.click();
        await page.getByText("查看已安装版本").waitFor();
        expect(form).toContain('filename="skill.zip"');
        expect(form).toContain('name="isPrivate"\r\n\r\ntrue');
        const button = (name: string) => page.getByRole("button", { name, exact: true });
        await button("取消安装").click();
        await button("确认取消安装").click();
        await installed.waitFor({ state: "hidden" });
        await button("全部").first().click();
        await page.getByRole("searchbox", { name: "搜索灵感" }).fill("镜头检查");
        await installed.getByText("已取消安装").waitFor();
        await installed.click();
        await button("重新安装").click();
        await button("删除").click();
        await page.getByRole("dialog").filter({ hasText: "确认删除" }).getByRole("button", { name: /返\s*回/ }).click();
        expect(writes).toEqual(["DELETE /api/skills/local-story/installation", "POST /api/skills/local-story/add"]);
        await button("删除").click();
        await button("确认删除").click();
        await installed.waitFor({ state: "hidden" });
        expect(writes.at(-1)).toBe("DELETE /api/skills/local-story");
    } finally { await page.close(); }
}, 20_000);

test("first use installs an external Skill before opening a draft and lets users retry a failed install", async () => {
    const page = await browser.newPage();
    try {
        let attempts = 0;
        let drafts = 0;
        await page.route("**/api/canvas-projects/*", route => {
            drafts++;
            const { project } = route.request().postDataJSON();
            return route.fulfill({ json: { code: 0, data: { project: { ...project, revision: 1 } } } });
        });
        await page.route("**/api/skills/install/github", route => {
            attempts++;
            if (attempts === 1) return route.fulfill({ json: { code: 400, msg: "同步失败" } });
            const { url, subdir, ref } = route.request().postDataJSON();
            return route.fulfill({ json: { code: 0, data: { skill: { ...builtins[0], sourceType: "github",
                sourceUrl: url, sourceSubdir: subdir, sourceCommit: ref } } } });
        });
        await open(page, "?tab=inspiration");
        await page.getByRole("button", { name: "外部", exact: true }).click();
        await page.getByRole("button", { name: "查看 音乐 MV 分镜" }).click();
        const use = page.getByRole("button", { name: "使用 Skill", exact: true });
        expect(attempts).toBe(0);
        await use.click();
        await page.locator(".idea-summary [role=status]").waitFor();
        expect(drafts).toBe(0);
        await use.click();
        await page.waitForURL("**/chat/*");
        expect(attempts).toBe(2);
        expect(drafts).toBe(1);
    } finally { await page.close(); }
}, 20_000);

test("GitHub previews remain read-only until explicit install and install exactly the selected revision", async () => {
    const page = await browser.newPage({ viewport: { width: 760, height: 810 } });
    try {
        const commit = "a".repeat(40);
        const writes: unknown[] = [];
        await page.route("https://raw.githubusercontent.com/**", route => route.fulfill({
            path: join(import.meta.dir, "../src/pages/inspiration/film-stills.jpg"), contentType: "image/jpeg",
        }));
        await page.route("**/api/skills/discover/github", route => route.fulfill({ json: { code: 0, data: {
            repo: "test/skills", commit, items: ["first", "second"].map(title => ({ title, path: "skills/" + title, description: "sample", files: 3, coverPath: "assets/my cover.jpg" })),
        } } }));
        await page.route("**/api/skills/install/github", route => {
            writes.push(route.request().postDataJSON());
            return route.fulfill({ json: { code: 0, data: { skill: { ...builtins[0], sourceType: "github",
                sourceUrl: "https://github.com/test/skills", sourceSubdir: "skills/second", sourceCommit: commit } } } });
        });
        await open(page, "?tab=inspiration&theme=light");
        await page.getByText("管理来源").click();
        await page.getByLabel("GitHub 仓库地址").fill("test/skills");
        await page.getByText("预览来源").click();
        await page.getByText("添加到灵感库").click();
        await page.getByRole("button", { name: "查看 second" }).waitFor();
        expect(writes).toHaveLength(0);
        await page.reload();
        await page.getByRole("searchbox", { name: "搜索灵感" }).fill("test/skills");
        await page.getByRole("button", { name: "查看 second" }).click();
        const cover = page.getByRole("dialog").locator(".idea-cover img");
        await cover.evaluate((img: HTMLImageElement) => img.decode());
        expect(await cover.getAttribute("src")).toBe("https://raw.githubusercontent.com/test/skills/" + commit + "/skills/second/assets/my%20cover.jpg");
        await page.getByText("使用 Skill", { exact: true }).waitFor();
        await page.getByText("同步并安装", { exact: true }).click();
        await page.getByText("使用 Skill", { exact: true }).waitFor();
        await page.getByText("查看已安装版本").waitFor();
        expect(writes).toEqual([{ url: "https://github.com/test/skills", subdir: "skills/second", ref: commit,
            tag: "creative", isPrivate: true, autoUpdate: false }]);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    } finally { await page.close(); }
}, 25_000);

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
        await pluginSearch.fill("Eagle");
        await page.getByRole("button", { name: "查看Eagle详情" }).waitFor();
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
        await page.getByRole("button", { name: "查看Eagle详情" }).click();
        await page.getByRole("dialog").getByText(/Eagle/).first().waitFor();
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

test("Flova asks before copying then populates the attachment without manual input", async () => {
    const page = await browser.newPage();
    try {
        const calls: boolean[] = [];
        await page.route("https://cdn.flova.tv/**", r => r.abort());
        await page.route("**/api/skills/discover/page", route => {
            const copy = !!route.request().postDataJSON().copyFlova;
            calls.push(copy);
            return route.fulfill({ json: { code: 0, data: {
                source: "flova", title: "Story", content: "# Main", flova: { needsCopy: !copy, author: "Artist", poster: "https://cdn.flova.tv/old.jpg", video: "https://cdn.flova.tv/old.mp4" },
                references: [{ path: "references/camera.md", body: copy ? "# Camera guide" : "" }],
            } } });
        });
        await open(page, "?tab=inspiration");
        await page.getByText("导入网页", { exact: true }).click();
        await page.getByLabel("技能网页或内容").fill("https://flova.tv/en/skill/?id=12345678901234567890123456789012");
        await page.getByText("提取并预览", { exact: true }).click();
        const copy = page.getByText("复制到 Flova 并自动读取");
        await copy.waitFor();
        expect(calls).toEqual([false]);
        await copy.click();
        await page.getByText("参考文件 1 / 1").waitFor();
        await page.getByText("camera.md", { exact: true }).click();
        expect(await page.getByLabel("参考文件正文").inputValue()).toBe("# Camera guide");
        expect(await page.getByText("安装到我的 Skill").isEnabled()).toBe(true);
        expect(calls).toEqual([false, true]);
        const imported = { ...builtins[0], skillId: "mv", skillName: "Story", sourceType: "zip", isInstalled: true, isOwner: true };
        await page.route("**/api/skills?*", r => r.fulfill({ json: { code: 0, data: { skills: [imported] } } }));
        await page.route("**/api/skills/install", r => r.fulfill({ json: { code: 0, data: { skill: imported } } }));
        const refreshes: string[] = [];
        await page.route("**/api/skills/discover/flova-preview", r => {
            const { id } = r.request().postDataJSON();
            refreshes.push(id);
            return r.fulfill({ json: { code: 0, data: { id, poster: "https://cdn.flova.tv/new.jpg", video: "https://cdn.flova.tv/new.mp4" } } });
        });
        await page.route("https://cdn.flova.tv/**", r => r.fulfill({ contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="9"/>' }));
        await page.getByText("安装到我的 Skill").click();
        const card = page.getByRole("button", { name: "查看 Story", exact: true });
        await card.waitFor();
        await page.reload();
        await page.getByRole("button", { name: "已安装", exact: true }).click();
        expect(await card.locator("img").getAttribute("src")).toBe("https://cdn.flova.tv/old.jpg");
        await card.locator("img").dispatchEvent("error");
        await card.locator('img[src$="new.jpg"]').waitFor();
        // Hold the media request while checking the player, without a live CDN.
        const video = page.waitForRequest("https://cdn.flova.tv/new.mp4");
        await page.route("https://cdn.flova.tv/new.mp4", () => {});
        await card.click();
        await video;
        await page.locator('.idea-hero video[controls][src$="new.mp4"]').waitFor({ state: "attached" });
        expect(refreshes).toEqual(["12345678901234567890123456789012"]);
        expect(calls).toEqual([false, true]);
    } finally { await page.close(); }
});

test("TapNow bridge preserves visible article, pairs 13 guides and never installs on receipt", async () => {
    const { readTapNowArticle, deliverTapNowArticle } = await import("../../tools/catstv-browser-bridge/tapnow.mjs");
    const { tapNowUrl, tapNowPreview } = await import("../src/pages/inspiration/tapnow-seedance");
    const page = await browser.newPage();
    const source = await browser.newPage();
    try {
        const local = tapNowPreview(tapNowUrl, new URL(tapNowUrl))!;
        expect(local.refs).toHaveLength(13);
        const rows = local.refs.map(r => "<tr><td>Guide</td><td><code>" + r.path + "</code></td></tr>").join("");
        await source.route("**/*", route => route.fulfill({ contentType: "text/html", body:
            '<div role="dialog"><p>Excluded UI</p><div><h1>Seedance 2.5 Prompt Copilot</h1><h2>Reference Router</h2>' +
            '<table><tr><th>Need</th><th>Read</th></tr>' + rows + '</table><h2>Quality Bar</h2><p>Test ending</p></div></div>' }));
        await source.goto("https://app.tapnow.ai/home");
        const markdown = await source.evaluate(readTapNowArticle) as string;
        expect(markdown).not.toContain("Excluded UI");
        expect(markdown).toContain("| Need | Read |");
        expect(() => tapNowPreview(markdown + "\nreferences/new.md")).toThrow();
        expect(() => tapNowPreview(markdown.replace(local.refs[0].path, ""))).toThrow();
        const writes: string[] = [];
        page.on("request", request => { if (request.method() !== "GET") writes.push(request.url()); });
        await open(page, "?tab=inspiration");
        await page.getByText("导入网页", { exact: true }).click();
        await page.getByLabel("技能网页或内容").waitFor();
        const deliver = (text: string) => page.evaluate(deliverTapNowArticle, { origin: new URL(page.url()).origin, markdown: text });
        expect(await deliver(markdown)).toBe(true);
        expect(await page.getByLabel("技能正文").inputValue()).toContain("Test ending");
        expect(await page.getByRole("button", { name: "安装到我的 Skill" }).isEnabled()).toBe(true);
        await page.getByRole("button", { name: "99-eval-cases.md" }).click();
        expect(await page.getByLabel("参考文件正文").inputValue()).toContain("非 TapNow 原文");
        await page.getByRole("dialog").getByRole("button", { name: /返\s*回/ }).click();
        expect(await deliver(markdown)).toBe(false);
        await page.getByText("TapNow · Seedance 2.5 本地适配版").click();
        expect(await page.getByLabel("技能正文").inputValue()).toContain("本地适配正文");
        await page.getByLabel("技能名称").fill(builtins[0].skillName);
        await page.getByText("查看已安装列表", { exact: true }).waitFor();
        await page.getByLabel("技能名称").fill(local.name);
        expect(await page.getByRole("button", { name: "安装到我的 Skill" }).isEnabled()).toBe(true);
        expect(writes).toEqual([]);
    } finally { await source.close(); await page.close(); }
}, 25_000);

test("custom cover survives reload, shares the card image and restores the original", async () => {
    const page = await browser.newPage();
    try {
        await open(page, "?tab=inspiration");
        const card = page.getByRole("button", { name: "查看 雨夜追踪分镜" });
        const buffer = await card.screenshot();
        await card.click();
        const chooser = page.waitForEvent("filechooser");
        await page.getByRole("button", { name: /添加封面|更换封面/ }).click();
        await (await chooser).setFiles({ name: "cover.png", mimeType: "image/png", buffer });
        const preview = page.locator(".idea-hero img");
        await preview.waitFor();
        const url = await preview.getAttribute("src");
        expect(url?.startsWith("data:image/webp")).toBe(true);
        await page.reload();
        expect(await card.locator("img").getAttribute("src")).toBe(url);
        await card.click();
        await page.getByRole("button", { name: "恢复默认" }).click();
        await page.locator(".idea-hero .idea-cover svg").waitFor();
    } finally { await page.close(); }
});

test("TapNow article bridge imports nested Markdown paths once and flags missing scripts", async () => {
    const { readTapNowArticle } = await import("../../tools/catstv-browser-bridge/tapnow.mjs");
    const { parseTapNow } = await import("../src/pages/inspiration/tapnow-library");
    const page = await browser.newPage();
    try {
        await page.route("**/*", r => r.fulfill({ contentType: "text/html", body:
            '<div role="dialog"><h2>animation-studio</h2><p>TapNow</p><p>Animation</p><div><h1>Animation</h1><p>' +
            "Example ".repeat(50) + 'scripts/render_frames.py</p><p><span title="Blocked URL: references/playbooks/logo-sting.md">Logo</span></p></div></div>' }));
        await page.goto("https://app.tapnow.ai/home");
        const data = await page.evaluate(readTapNowArticle) as string;
        const [entry] = parseTapNow(data);
        expect(entry.refs.map(r => r.path)).toEqual(["references/playbooks/logo-sting.md"]);
        expect(entry.omitted).toEqual(["scripts/render_frames.py"]);
        expect(() => parseTapNow(data.replace("playbooks/", "../"))).toThrow();
    } finally { await page.close(); }
});

test("single skill browser import reads only the displayed files and requires confirmation", async () => {
    const { readVisibleSkill } = await import("../../tools/catstv-browser-bridge/skill-page.mjs");
    const { deliverTapNowArticle } = await import("../../tools/catstv-browser-bridge/tapnow.mjs");
    const page = await browser.newPage();
    const source = await browser.newPage();
    try {
        await source.route("**/*", route => route.fulfill({ contentType: "text/html", body:
            '<main><h1>模板</h1><p>只有简介</p><button>开始制作</button></main>' }));
        await source.goto("https://www.lovart.ai/zh/skills");
        expect((await source.evaluate(readVisibleSkill)).error).toContain("正文");
        await source.setContent('<aside>不导入</aside><div class="my-skill-detail__body"><div class="my-skill-detail__name">海报拆分</div>' +
            '<div class="skill-files-pane"><div class="skill-files-pane__file-select">SKILL.md<br>1 个文件</div>' +
            '<div class="skill-files-pane__content"><div class="cm-content"><div class="cm-line"># 分层</div><div class="cm-line">保存透明图层</div></div></div></div></div>');
        const entry = await source.evaluate(readVisibleSkill);
        expect(entry.files).toEqual([{ path: "SKILL.md", body: "# 分层\n保存透明图层" }]);
        const { sitePreview } = await import("../src/pages/inspiration/site-import");
        const main = { path: "SKILL.md", body: "# 教程\n读取 references/a.md" };
        expect(sitePreview({ provider: "即梦", files: [main] }).refs).toEqual([{path: "references/a.md", body: ""}]);
        expect(sitePreview({ provider: "即梦", files: [main, { path: "references/a.md", body: "步骤" }] }).refs).toHaveLength(1);
        await open(page, "?tab=inspiration&import=web");
        await page.getByLabel("技能网页或内容").waitFor();
        expect(await page.evaluate(deliverTapNowArticle, { origin: new URL(page.url()).origin, markdown: "CATSTV-SKILL/1\n" + JSON.stringify(entry) })).toBe(true);
        expect(await page.getByLabel("技能名称").inputValue()).toBe("海报拆分");
        expect(await page.getByLabel("技能正文").inputValue()).toBe(entry.files[0].body);
        expect(await page.getByRole("button", { name: "安装到我的 Skill" }).isEnabled()).toBe(true);
    } finally { await source.close(); await page.close(); }
});

test("summary and incomplete imports require opt-in and keep originals before separate installation", async () => {
    const { readVisibleSkill } = await import("../../tools/catstv-browser-bridge/skill-page.mjs");
    const { deliverTapNowArticle } = await import("../../tools/catstv-browser-bridge/tapnow.mjs");
    const page = await browser.newPage();
    const source = await browser.newPage();
    const calls: string[] = [];
    let installs = 0;
    try {
        await source.route("**/*", route => route.fulfill({ contentType: "text/html", body:
            '<meta charset="utf-8"><aside>其他作品</aside><div class="bg-lo-special-modal-backdrop"><h2>视频编辑软件的UI编程设计</h2><span>JACKRICHS</span>' +
            '<p>视频编辑软件UI编程技能</p><h3>开始制作</h3><p>上传文件</p><textarea>用户输入</textarea></div>' }));
        await source.goto("https://www.lovart.ai/zh/skills");
        const entry = await source.evaluate(readVisibleSkill);
        expect(entry.author).toBe("JACKRICHS");
        expect(entry.fields).toEqual(["上传文件"]);
        await page.route("**/mock-rebuild", route => {
            calls.push(route.request().postData() || "");
            return route.fulfill({ json: { body: "# 新版\n参考 references/a.md", refs: [{ path: "references/a.md", body: "参考步骤" }] } });
        });
        page.on("request", r => { if (r.method() === "POST" && r.url().includes("/api/skills")) installs++; });
        await open(page, "?tab=inspiration");
        await page.getByText("导入网页", { exact: true }).click();
        const deliver = async (item: unknown) => {
            await page.getByLabel("技能网页或内容").waitFor();
            expect(await page.evaluate(deliverTapNowArticle, { origin: new URL(page.url()).origin, markdown: "CATSTV-SKILL/1\n" + JSON.stringify(item) })).toBe(true);
        };
        await deliver(entry);
        const button = (name: string | RegExp) => page.getByRole("dialog").getByRole("button", { name });
        await button("暂不重建").click();
        await deliver(entry);
        await button("重建 Skill").waitFor();
        expect(await button("安装到我的 Skill").count()).toBe(0);
        expect(calls).toHaveLength(0);
        await button("重建 Skill").click();
        expect(await page.getByLabel("技能正文").inputValue()).toContain("# 新版");
        await page.getByText(/ZIP 回读一致/).waitFor();
        const draft = await page.getByLabel("技能正文").inputValue();
        await page.getByLabel("技能正文").fill(draft + "\n参考 references/missing.md");
        expect(await button("安装到我的 Skill").isDisabled()).toBe(true);
        await page.getByText(/未通过检查/).waitFor();
        await page.getByLabel("技能正文").fill(draft);
        await page.getByText(/ZIP 回读一致/).waitFor();
        expect(await button("安装到我的 Skill").isEnabled()).toBe(true);
        expect(calls[0]).not.toMatch(/用户输入|其他作品/);
        expect(calls[0]).toContain("视频编辑软件UI编程技能");
        await button(/返\s*回/).click();
        const body = "# 原版\n参考 references/a.md";
        await deliver({ provider: "Lovart", name: "原版", files: [{ path: "SKILL.md", body }] });
        await button("重建缺失文件").waitFor();
        expect(calls).toHaveLength(1);
        expect(await button("安装到我的 Skill").isDisabled()).toBe(true);
        await button("重建缺失文件").click();
        await page.getByText("AI", { exact: true }).first().waitFor();
        expect(await page.getByLabel("技能正文").inputValue()).toBe(body);
        await page.getByText(/ZIP 回读一致/).waitFor();
        expect(await button("安装到我的 Skill").isEnabled()).toBe(true);
        expect(calls).toHaveLength(2);
        expect(installs).toBe(0);
    } finally { await source.close(); await page.close(); }
}, 30000);

test("Lovart gallery opens selection, accepts a chosen detail and avoids fetching the index", async () => {
    const { readVisibleSkill, chooseLovartSkill } = await import("../../tools/catstv-browser-bridge/skill-page.mjs");
    const { deliverTapNowArticle } = await import("../../tools/catstv-browser-bridge/tapnow.mjs");
    const page = await browser.newPage();
    try {
        const gallery = "https://www.lovart.ai/zh/skills";
        await page.context().route("https://www.lovart.ai/**", route => route.fulfill({
            contentType: "text/html; charset=utf-8", body: "<main><h1>技能广场</h1><p>其他作品</p></main>",
        }));
        await open(page, "?tab=inspiration");
        await page.getByText("导入网页", { exact: true }).click();
        const field = page.getByLabel("技能网页或内容");
        await field.fill(gallery + "?showcaseId=2n7nxqwim0w0");
        await page.getByRole("button", { name: "打开 Lovart 作品" }).waitFor();
        const posts: string[] = [];
        page.on("request", req => { if (req.method() === "POST") posts.push(req.url()); });
        await field.evaluate((el, url) => {
            const clipboardData = new DataTransfer();
            clipboardData.setData("text/plain", url);
            el.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData }));
        }, gallery);
        const opened = page.context().waitForEvent("page", { timeout: 4000 });
        await page.getByRole("button", { name: "打开 Lovart 选择技能" }).click();
        const source = await opened;
        await source.waitForLoadState();
        expect(source.url()).toBe(gallery);
        expect((await source.evaluate(readVisibleSkill)).choose).toBe(true);
        await source.evaluate(chooseLovartSkill);
        await source.evaluate(() => {
            document.body.insertAdjacentHTML("beforeend", '<div class="bg-lo-special-modal-backdrop"><h2>排版示范</h2><img src="https://a.lovart.ai/avatar.jpg"><p>按图片布局</p><h3>效果示例</h3><img style="width:320px;height:180px" src="https://cdn.lovart.ai/example.webp"><h3>开始制作</h3></div>');
            Object.assign(window.chrome, { runtime: { sendMessage: async (msg: {type: string}) => ({ ok: msg.type === "lovart-preview" }) } });
        });
        await source.getByRole("button", { name: "提取当前技能" }).click();
        await source.locator("#cats-tv-skill-picker").waitFor({ state: "detached", timeout: 2000 });
        const entry = await source.evaluate(readVisibleSkill);
        expect(await page.evaluate(deliverTapNowArticle, { origin: new URL(page.url()).origin, markdown: "CATSTV-SKILL/1\n" + JSON.stringify(entry) })).toBe(true);
        expect(await page.getByAltText("效果示例").getAttribute("src")).toBe("https://cdn.lovart.ai/example.webp");
        expect(await page.getByLabel("技能名称").inputValue()).toBe("排版示范");
        await page.getByRole("button", { name: "暂不重建" }).waitFor();
        expect(posts).toEqual([]);
    } finally { await page.context().close(); }
}, 18000);

test("Jimeng opens the selected detail, preserves structured text and flags unlinked files", async () => {
    const { readVisibleSkill } = await import("../../tools/catstv-browser-bridge/skill-page.mjs");
    const { deliverTapNowArticle } = await import("../../tools/catstv-browser-bridge/tapnow.mjs");
    const { sitePreview } = await import("../src/pages/inspiration/site-import");
    const page = await browser.newPage();
    const source = await browser.newPage();
    try {
        const url = "https://jimeng.jianying.com/ai-tool/explore";
        await source.route("**/*", route => route.fulfill({ contentType: "text/html", body: "<main>Gallery</main>" }));
        await source.goto(url);
        expect((await source.evaluate(readVisibleSkill)).choose).toBe(true);
        await source.setContent(`<div role="dialog"><div class="lv-modal-content"><h2>镜头测试</h2>
            <button aria-label="详情"></button><button aria-label="添加技能"></button></div></div>
            <template><h2>镜头测试</h2><span class="author-name-X">作者</span><main>
            <div class="showcase-X"><video src="https://v26-artist.vlabvod.com/example" preload="none"></video></div>
            <div class="section-label-X">技能描述</div><p>镜头构图</p>
            <div class="section-label-X">技能内容</div><div><div class="tiptap ProseMirror" contenteditable="false">
            <h1>镜头</h1><ol><li><p>构图</p></li></ol><table><tr><th>文件</th></tr><tr><td><p>one.md、two.md</p></td></tr></table>
            </div></div></main></template>
            <script>document.querySelector('button').onclick=()=>document.querySelector('.lv-modal-content').replaceChildren(document.querySelector('template').content.cloneNode(true))</script>`);
        const entry = await source.evaluate(readVisibleSkill);
        const preview = sitePreview(entry);
        expect(preview.site.video).toBe("https://v26-artist.vlabvod.com/example");
        expect(preview.site.author).toBe("作者");
        expect(preview.body).toContain("# 镜头");
        expect(preview.body).toContain("1. 构图");
        expect(preview.body).toContain("| one.md、two.md |");
        expect(preview.refs.map(f => f.path)).toEqual(["one.md", "two.md"]);
        await open(page, "?tab=inspiration&import=web");
        await page.getByLabel("技能网页或内容").fill(url);
        await page.getByRole("button", { name: "打开即梦选择技能" }).waitFor();
        const posts: string[] = [];
        page.on("request", req => { if (req.method() === "POST") posts.push(req.url()); });
        expect(await page.evaluate(deliverTapNowArticle, { origin: new URL(page.url()).origin, markdown: "CATSTV-SKILL/1\n" + JSON.stringify(entry) })).toBe(true);
        expect(await page.getByLabel("技能名称").inputValue()).toBe("镜头测试");
        expect(await page.getByLabel("技能正文").inputValue()).toBe(preview.body);
        expect(posts).toEqual([]);
        await source.setContent('<div role="dialog"><h2>技能测试</h2><button role="tab" aria-selected="true" onclick="document.querySelector(\'pre\').innerText=\'读取 references/a.md\'">SKILL.md</button><button role="tab" onclick="document.querySelector(\'pre\').innerText=\'步骤\'">references/a.md</button><div role="tabpanel"><pre>读取 references/a.md</pre></div></div>');
        expect(sitePreview(await source.evaluate(readVisibleSkill)).refs).toEqual([{path:"references/a.md",body:"步骤"}]);
        expect(await source.locator("pre").innerText()).toBe("读取 references/a.md");
    } finally { await page.close(); await source.close(); }
}, 20000);

test("Jimeng official card without details previews only the public summary and video", async () => {
    const { readVisibleSkill } = await import("../../tools/catstv-browser-bridge/skill-page.mjs");
    const { deliverTapNowArticle } = await import("../../tools/catstv-browser-bridge/tapnow.mjs");
    const source = await browser.newPage();
    const page = await browser.newPage();
    try {
        await source.route("**/*", route => route.fulfill({ contentType: "text/html; charset=utf-8", body: `
            <div role="dialog"><div class="lv-modal-content">
            <div class="hero-region-a"><video preload="none" src="https://v3-artist.vlabvod.com/demo"></video></div>
            <h2>科普视频制作</h2><div class="intro-scroll-b"><p class="description-c">按受众制作科普视频</p></div>
            <div class="meta-content-d">即梦官方</div><button aria-label="去使用" onclick="this.remove()">去使用</button>
            </div></div>` }));
        await source.goto("https://jimeng.jianying.com/ai-tool/explore");
        const entry = await source.evaluate(readVisibleSkill);
        expect(entry).toMatchObject({ provider: "即梦", author: "即梦官方", name: "科普视频制作",
            description: "按受众制作科普视频", video: "https://v3-artist.vlabvod.com/demo", files: [] });
        expect(await source.getByRole("button", {name: "去使用"}).count()).toBe(1);
        await open(page, "?tab=inspiration&import=web");
        await page.getByLabel("技能网页或内容").waitFor();
        const posts: string[] = [];
        page.on("request", req => { if (req.method() === "POST") posts.push(req.url()); });
        expect(await page.evaluate(deliverTapNowArticle, {origin: new URL(page.url()).origin, markdown: "CATSTV-SKILL/1\n" + JSON.stringify(entry)})).toBe(true);
        await page.getByRole("button", {name: "暂不重建"}).waitFor({timeout: 3000});
        expect(await page.getByLabel("示例视频").getAttribute("src")).toBe(entry.video);
        expect(await page.getByLabel("技能正文").count()).toBe(0);
        expect(posts).toEqual([]);
    } finally { await source.close(); await page.close(); }
}, 15000);

test("desktop skill delivery previews successive imports without pasting", async () => {
    const page = await browser.newPage();
    try {
        await open(page, "?tab=inspiration");
        for (const name of ["海报拆分", "画面设计"]) {
            await page.evaluate(name => {
                let value = "CATSTV-SKILL/1\n" + JSON.stringify({ provider: "Lovart", name, files: [{ path: "SKILL.md", body: "# 示例\n拆分画面" }] });
                Object.assign(window, { go: { main: { DesktopApp: { ConsumeBrowserSkill: async () => {
                    const result = value;
                    value = "";
                    return result;
                } } } } });
                history.pushState(null, "", "?tab=inspiration&import=web&delivery=" + encodeURIComponent(name));
                dispatchEvent(new PopStateEvent("popstate"));
            }, name);
            await page.waitForFunction(n => [...document.querySelectorAll("input")].some(el => el.value === n), name, { timeout: 6000 });
            expect(await page.getByLabel("技能名称").inputValue()).toBe(name);
        }
    } finally { await page.close(); }
}, 25000);
