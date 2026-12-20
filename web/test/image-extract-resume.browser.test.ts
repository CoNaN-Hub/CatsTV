import { expect, test } from "bun:test";
import { readPsd } from "ag-psd";
import { open, download, setupLayeredBrowser } from "./helpers/layered-tool-browser";

setupLayeredBrowser();

test("3D 识别遮挡并生成完整前景，蒙版失败后只补缺失层，取消不重提", async () => {
    const page = await open("?depth&occlusion&fail-once");
    try {
        const button = (name: string) => page.getByRole("button", { name, exact: true });
        const calls = page.locator("#calls");
        await page.getByAltText("原图预览").waitFor();
        await button("识别前景 · 1 次识图").click();
        await button("确认识图").click();
        const complete = page.getByRole("checkbox", { name: "补全「自行车」被遮挡的部分" });
        await complete.waitFor();
        expect(await complete.isChecked()).toBe(true);
        expect(await page.getByRole("checkbox", { name: "补全「花坛」被遮挡的部分" }).isChecked()).toBe(false);
        const note = page.getByRole("textbox", { name: "自行车的遮挡说明" });
        expect(await note.inputValue()).toContain("前轮");
        await note.fill("前轮被花挡住，请补齐车轮");
        await button("开始 3D 拆解 · 3 次图像任务").click();
        const dialog = page.getByRole("dialog");
        expect(await dialog.textContent()).toContain("补绘背景、补全「自行车」、提取「花坛」");
        await button("确认拆解").click();
        await page.getByRole("alert").filter({ hasText: "黑白蒙版" }).waitFor();
        const firstLog = "canvas-A/text/source" + ",canvas-A/image/source".repeat(3);
        expect(await calls.textContent()).toBe(firstLog);
        await button("返回图层").click();
        await button("自行车").waitFor();
        await button("显示自行车").click();
        await button("拆解设置").click();
        const resume = button("继续拆解 · 1 次图像任务");
        await resume.click();
        expect(await dialog.textContent()).toContain("本次将提取「花坛」");
        await dialog.getByRole("button", { name: /取\s*消/ }).click();
        expect(await calls.textContent()).toBe(firstLog);
        await resume.click();
        await button("确认拆解").click();
        await button("花坛").waitFor();
        expect(await calls.textContent()).toBe(firstLog + ",canvas-A/image/source");
        const doc = readPsd(await download(page, "导出分层 PSD"), { skipCompositeImageData: true, skipLayerImageData: true, skipThumbnail: true });
        expect(doc.children?.map(layer => [layer.name, !!layer.hidden])).toEqual([["背景", false], ["自行车", true], ["花坛", false]]);
    } finally { await page.close(); }
}, 25000);

test("一旦修改过清单或拆解要求，回到旧值也要重新确认完整次数", async () => {
    const page = await open("?depth&invalid-mask");
    try {
        const button = (name: string) => page.getByRole("button", { name, exact: true });
        await page.getByAltText("原图预览").waitFor();
        await page.getByRole("textbox", { name: "前景清单" }).fill("花坛");
        await button("开始 3D 拆解 · 2 次图像任务").click();
        await button("确认拆解").click();
        await button("继续拆解 · 1 次图像任务").waitFor();
        const instructions = page.getByRole("textbox", { name: "拆解要求" });
        await instructions.fill("从后往前");
        await instructions.fill("");
        await button("开始 3D 拆解 · 2 次图像任务").waitFor();
        expect(await page.locator("#calls").textContent()).toBe("canvas-A/image/source,canvas-A/image/source");
    } finally { await page.close(); }
}, 15000);

test("中断后删除已完成的前景会明确取消续跑资格，不会复活旧层", async () => {
    const page = await open("?depth&occlusion&fail-once");
    try {
        const button = (name: string) => page.getByRole("button", { name, exact: true });
        await page.getByAltText("原图预览").waitFor();
        await button("识别前景 · 1 次识图").click();
        await button("确认识图").click();
        await button("开始 3D 拆解 · 3 次图像任务").click();
        await button("确认拆解").click();
        await button("继续拆解 · 1 次图像任务").waitFor();
        await button("返回图层").click();
        await button("自行车").click();
        await button("删除图层").click();
        await page.getByRole("alert").filter({ hasText: "无法继续之前的拆解" }).waitFor();
        expect(await button("自行车").count()).toBe(0);
        await button("拆解设置").click();
        await button("开始 3D 拆解 · 3 次图像任务").waitFor();
        expect(await button("继续拆解 · 1 次图像任务").count()).toBe(0);
        expect(await page.locator("#calls").textContent()).toBe("canvas-A/text/source" + ",canvas-A/image/source".repeat(3));
    } finally { await page.close(); }
}, 20000);
