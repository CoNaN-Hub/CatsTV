import { expect, test } from "bun:test";
import { readPsd } from "ag-psd";
import type { Page } from "playwright";
import { open, download, setupLayeredBrowser } from "./helpers/layered-tool-browser";

setupLayeredBrowser();

async function drag(page: Page, from: number[], to: number[]) {
    const area = (await page.getByRole("group", { name: "框选区域" }).boundingBox())!;
    const point = ([x, y]: number[]) => [area.x + x * area.width, area.y + y * area.height] as const;
    await page.mouse.move(...point(from));
    await page.mouse.down();
    await page.mouse.move(...point(to), { steps: 4 });
    await page.mouse.up();
}

test("智能抠补允许多次框选、移动和删除，识别当前框保留位置与其他目标", async () => {
    const page = await open("?cutout");
    try {
        const button = (name: string) => page.getByRole("button", { name, exact: true });
        const target = page.getByRole("textbox", { name: "目标名称" });
        const calls = page.locator("#calls");
        await page.getByAltText("原图预览").waitFor();
        await drag(page, [0.05, 0.06], [0.45, 0.7]);
        await target.fill("人物");
        await drag(page, [0.88, 0.8], [0.58, 0.2]);
        const second = button("调整目标框 2 目标 2");
        const before = (await second.boundingBox())!;
        await drag(page, [0.7, 0.5], [0.78, 0.55]);
        const moved = (await second.boundingBox())!;
        expect(moved.x).toBeGreaterThan(before.x);
        await drag(page, [0.96, 0.85], [0.85, 0.8]);
        const adjusted = (await second.boundingBox())!;
        expect(adjusted.width).toBeLessThan(moved.width);
        const relativePosition = (element: HTMLElement) => {
            const box = element.getBoundingClientRect();
            const image = element.parentElement!.getBoundingClientRect();
            return [(box.x - image.x) / image.width, (box.y - image.y) / image.height,
                box.width / image.width, box.height / image.height].map(value => Math.round(value * 1000));
        };
        const beforeAnalysis = await second.evaluate(relativePosition);
        await button("识别当前 · 1 次").click();
        expect(await calls.textContent()).toBe("");
        await button("确认提交").click();
        const result = button("调整目标框 2 红色标志");
        await result.waitFor();
        expect(await result.evaluate(relativePosition)).toEqual(beforeAnalysis);
        expect(await calls.textContent()).toBe("canvas-A/text/source");
        await button("移除目标框").click();
        expect(await target.inputValue()).toBe("人物");
        await page.setViewportSize({ width: 390, height: 720 });
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        await button("提取当前 · 1 次").click();
        await page.getByRole("dialog").getByRole("button", { name: /取\s*消/ }).click();
        expect(await calls.textContent()).toBe("canvas-A/text/source");
    } finally { await page.close(); }
}, 20000);

test("整图识别后分别提取、补全与补背景，导出时保留被隐藏的上一版和原图位置", async () => {
    const page = await open("?cutout");
    try {
        const button = (name: string) => page.getByRole("button", { name, exact: true });
        const calls = page.locator("#calls");
        await page.getByAltText("原图预览").waitFor();
        const log: string[] = [];
        for (const name of ["识别整图", "提取当前", "补全当前", "仅补背景"]) {
            await button(name + " · 1 次").click();
            expect(await calls.textContent()).toBe(log.join(","));
            await button("确认提交").click();
            log.push(name === "识别整图" ? "canvas-A/text/source" : "canvas-A/image/source");
            await page.getByText(name === "识别整图" ? /已识别 1 个目标/ : "已添加 1 个图层。").waitFor();
            expect(await calls.textContent()).toBe(log.join(","));
        }
        const psd = readPsd(await download(page, "导出分层 PSD"), { skipCompositeImageData: true, skipLayerImageData: true, skipThumbnail: true });
        expect(psd.children?.map(layer => [layer.name, !!layer.hidden, layer.left, layer.top])).toEqual([
            ["修复背景", false, 0, 0], ["红色标志", true, 4, 2], ["红色标志（补全）", false, 4, 2],
        ]);
    } finally { await page.close(); }
}, 20000);

test("无效蒙版中止批量抠补，不继续提交下一个目标和背景", async () => {
    const page = await open("?cutout&invalid-mask");
    try {
        const button = (name: string) => page.getByRole("button", { name, exact: true });
        await page.getByAltText("原图预览").waitFor();
        await button("增加目标框").click();
        await button("增加目标框").click();
        await page.getByRole("checkbox", { name: "同时补背景" }).check();
        await button("处理勾选目标 · 3 次").click();
        await button("确认提交").click();
        await page.getByRole("alert").filter({ hasText: "黑白蒙版" }).waitFor();
        expect(await page.locator("#calls").textContent()).toBe("canvas-A/image/source");
    } finally { await page.close(); }
}, 15000);

test("批量抠补遇到无效蒙版后，只续跑未完成的目标与背景，并按来源位置导出", async () => {
    const page = await open("?cutout&fail-once");
    try {
        const button = (name: string) => page.getByRole("button", { name, exact: true });
        await page.getByAltText("原图预览").waitFor();
        await button("增加目标框").click();
        await page.getByRole("checkbox", { name: "批量时补全此目标" }).check();
        await button("增加目标框").click();
        await page.getByRole("checkbox", { name: "同时补背景" }).check();
        await button("处理勾选目标 · 3 次").click();
        await button("确认提交").click();
        await page.getByRole("alert").filter({ hasText: "黑白蒙版" }).waitFor();
        const calls = async () => (await page.locator("#calls").textContent())!.split(",").length;
        expect(await calls()).toBe(2);
        await button("继续未完成任务 · 2 次").click();
        const dialog = page.getByRole("dialog");
        expect(await dialog.innerText()).toContain("保留已完成的 1 个图层");
        expect(await dialog.innerText()).not.toContain("补全「目标 1」");
        await button("确认提交").click();
        await page.getByText("已添加 2 个图层。").waitFor();
        expect(await calls()).toBe(4);
        await button("重做勾选目标 · 3 次").waitFor();
        const psd = readPsd(await download(page, "导出分层 PSD"), { skipCompositeImageData: true, skipLayerImageData: true, skipThumbnail: true });
        expect(psd.children?.map(layer => layer.name)).toEqual(["修复背景", "目标 1（补全）", "目标 2"]);
        await page.getByRole("textbox", { name: "目标名称" }).fill("新目标");
        await button("继续未完成任务 · 2 次").waitFor();
        expect(await calls()).toBe(4);
    } finally { await page.close(); }
}, 20000);

test("重做第二层失败时，上一轮的旧结果不能让本轮重复提交第一层", async () => {
    const page = await open("?cutout&fail-fourth");
    try {
        const button = (name: string) => page.getByRole("button", { name, exact: true });
        await page.getByAltText("原图预览").waitFor();
        await button("增加目标框").click();
        await button("增加目标框").click();
        await button("处理勾选目标 · 2 次").click();
        await button("确认提交").click();
        await button("重做勾选目标 · 2 次").click();
        await button("确认提交").click();
        await page.getByRole("alert").filter({ hasText: "黑白蒙版" }).waitFor();
        await button("继续未完成任务 · 1 次").click();
        const summary = await page.getByRole("dialog").innerText();
        expect(summary).toContain("提取「目标 2」");
        expect(summary).not.toContain("提取「目标 1」");
        await button("确认提交").click();
        await page.getByText("已添加 1 个图层。").waitFor();
        expect((await page.locator("#calls").textContent())!.split(",")).toHaveLength(5);
    } finally { await page.close(); }
}, 20000);
