// With the full local preview running, use node scripts/tools-browser-e2e.mjs.
// Exercise each actual route, including variants grouped on a single card. No jobs are submitted.
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { atelierGroups } from "../src/pages/tools/atelier/catalog.ts";

const expected = [
    ...atelierGroups.flatMap(group => group.tools.map(tool => tool.title)),
    "图片裁切", "调整尺寸", "宫格切分", "商品合图", "视频截帧", "音视频分离", "指令改图", "局部重绘", "AI 超分", "转写字幕",
];
const merged = ["高清放大", "改图", "抠图", "角色分层", "像素角色", "角色动作", "视频抽帧"];

async function checkDirectory(page, host) {
    await page.goto(`http://${host}:18862/tools`, { waitUntil: "domcontentloaded" });
    await page.locator(".tools-directory .tools-card-open").first().waitFor();
    assert.deepEqual(await page.locator(".toolbox-header a").allTextContents(), ["工具", "插件", "连接器", "灵感"]);
    await page.getByRole("link", { name: "应用", exact: true }).waitFor();
    assert.deepEqual(await page.locator(".tools-categories button").allTextContents(), ["全部48", "基础工具14", "图像创作13", "游戏21"]);
    assert.deepEqual(await page.locator(".tools-group-header").allTextContents(), ["基础工具", "图像创作", "游戏"]);
    const basic = await page.getByRole("region", { name: "基础工具" }).locator(".tools-card-heading strong").allTextContents();
    for (const title of ["图片平铺", "抠图", "智能抠补", "媒体下载", "文件转换", "PSD 图层工坊", "贴图笔刷"]) {
        assert.ok(basic.includes(title), title);
    }
    const titles = await page.locator(".tools-card-heading strong").allTextContents();
    assert.equal(new Set(titles).size, titles.length, "工具目录出现重复项");
    assert.deepEqual(await page.locator('.tools-card-open[aria-haspopup="menu"] strong').allTextContents().then(list => list.sort()), [...merged].sort());
    assert.equal(titles.length, 48);
    const positions = await page.locator(".tools-card-open").evaluateAll(cards => cards.map(card =>
        [".tools-card-heading", ".tools-card-description"].map(selector =>
            card.querySelector(selector).getBoundingClientRect().top - card.getBoundingClientRect().top)));
    for (const position of positions) assert.deepEqual(position, positions[0], "工具卡片文字未对齐");
    const search = page.getByRole("textbox", { name: "搜索工具" });
    await search.fill("局部重绘");
    assert.deepEqual(await page.locator(".tools-card-heading strong").allTextContents(), ["改图"]);
    await search.clear();
    await page.locator('.tools-categories [data-tool-group="games"]').click();
    assert.deepEqual(await page.locator(".tools-group-header h2").allTextContents(), ["游戏"]);
    await page.locator('.tools-categories [data-tool-group="all"]').click();
    return titles;
}

async function checkTool(page, title) {
    await page.locator(".tools-atelier-frame, .atelier-native, .tools-workbench").first().waitFor();
    const frame = page.locator(".tools-atelier-frame");
    if (await frame.count()) {
        await page.locator(".tools-atelier-status[role=status]").waitFor({ state: "hidden", timeout: 30_000 });
        assert.equal(await page.locator(".tools-atelier-status[role=alert]").count(), 0, `${title} 工作台启动失败`);
        const content = frame.contentFrame();
        await content.locator("#host > *, #mount > *, .sw-backdrop").first().waitFor({ state: "attached" });
        assert.equal(await content.locator("html").getAttribute("data-theme"), await page.locator("html").evaluate(el => el.classList.contains("dark") ? "dark" : "light"));
        assert.ok(await content.locator("body").evaluate(body => [...body.querySelectorAll("button, input, textarea, h1, h2")].some(el => {
            const rect = el.getBoundingClientRect();
            return rect.width > 0 && rect.height > 0 && rect.top < innerHeight && rect.bottom > 0;
        })), `${title} 首屏没有可见控件`);
    }
    const workbench = await frame.count() ? frame.contentFrame() : page.locator(".tools-detail");
    const back = workbench.getByRole("button", { name: "返回工具列表", exact: true });
    await back.waitFor();
    const header = workbench.locator("h1:visible");
    assert.deepEqual(await header.allTextContents(), [title]);
    assert.equal(await workbench.getByRole("heading", { name: title, exact: true }).count(), 1, title);
    assert.deepEqual(await header.evaluate(node => {
        const { fontSize, fontWeight, lineHeight } = getComputedStyle(node);
        return [fontSize, fontWeight, lineHeight];
    }), ["17px", "600", "24px"], title);
    assert.equal(await page.getByRole("navigation", { name: "当前工具" }).count(), 0);
    await back.click();
    await page.locator(".tools-directory").waitFor();
}

async function openCard(page, title) {
    const card = page.getByRole("button", { name: title, exact: true });
    await card.click();
    if (!merged.includes(title)) {
        await checkTool(page, title);
        return [title];
    }
    const options = page.locator(".tools-mode-option strong");
    await options.first().waitFor();
    const names = await options.allTextContents();
    for (const [index, name] of names.entries()) {
        if (index) await card.click();
        await options.nth(index).click();
        await checkTool(page, name);
    }
    return names;
}

const browser = await chromium.launch({ headless: true });
try {
    const page = await browser.newPage({ viewport: { width: 1720, height: 1140 }, colorScheme: "dark" });
    for (const host of ["localhost", "127.0.0.1"]) {
        if (host === "127.0.0.1") await page.addInitScript(() => {
            localStorage.setItem("infinite-canvas:theme_store", JSON.stringify({ state: { theme: "light", preference: "light" }, version: 0 }));
        });
        const titles = await checkDirectory(page, host);
        if (host === "localhost" && process.env.CATSTV_TOOLS_SCREENSHOT) {
            await page.screenshot({ path: process.env.CATSTV_TOOLS_SCREENSHOT, animations: "disabled" });
        }
        const opened = [];
        for (const title of titles) {
            try { opened.push(...await openCard(page, title)); }
            catch (error) { throw new Error(`${host} 无法打开工具「${title}」`, { cause: error }); }
        }
        assert.deepEqual(opened.sort(), [...expected].sort(), "完整目录的处理方式与实际可用入口不一致");
        console.log(`${host} 已打开 ${titles.length} 张卡片、${opened.length} 种处理方式。`);
    }
} finally {
    await browser.close();
}
