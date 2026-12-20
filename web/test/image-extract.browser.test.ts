import { expect, test } from "bun:test";
import { readPsd } from "ag-psd";
import { open, download, setupLayeredBrowser } from "./helpers/layered-tool-browser";

setupLayeredBrowser();

test("3D 拆解确认后才生成，平面与空间视图共用图层，可细拆、合并、撤销和导出", async () => {
    const page = await open("?depth&native");
    try {
        const button = (name: string) => page.getByRole("button", { name, exact: true });
        const calls = page.locator("#calls");
        await page.getByAltText("原图预览").waitFor();
        await button("开始 3D 拆解 · 1 次图像任务").click();
        expect(await calls.textContent()).toBe("");
        await button("确认拆解").click();
        const stage = page.getByRole("group", { name: "图层空间预览" });
        await stage.getByAltText("红色标志").waitFor();
        expect(await calls.textContent()).toBe("canvas-A/image/source");
        const plane = stage.getByAltText("红色标志");
        const x = (await plane.boundingBox())!.x;
        await page.getByRole("slider", { name: "图层间距" }).press("Home");
        await page.waitForFunction(x => document.querySelector('[alt="红色标志"]')!.getBoundingClientRect().x !== x, x);
        await page.getByText("2D 视图", { exact: true }).click();
        await page.getByRole("group", { name: "图层平面预览" }).waitFor();
        await button("锁定红色标志").click();
        expect(await button("再次拆分").isDisabled()).toBe(true);
        await button("锁定红色标志").click();
        await button("再次拆分").click();
        expect(await calls.textContent()).toBe("canvas-A/image/source");
        await button("确认提交").click();
        await button("红色标志 · 剩余").waitFor();
        expect(await calls.textContent()).toBe("canvas-A/image/source,canvas-A/image/uploaded");
        await page.getByRole("checkbox", { name: "多选红色标志 · 剩余" }).check();
        await button("合并所选").click();
        await button("合并 · 红色标志").waitFor();
        const mergedNotice = page.getByText("已合并到所选图层的最上方。", { exact: true });
        expect(await mergedNotice.isVisible()).toBe(true);
        await button("撤销").click();
        await button("红色标志 · 剩余").waitFor();
        expect(await mergedNotice.isVisible()).toBe(false);
        await button("重做").click();
        await button("合并 · 红色标志").waitFor();
        await button("显示背景").click();
        const psdBytes = await download(page, "导出分层 PSD");
        const parsed = readPsd(psdBytes, { skipLayerImageData: true, skipCompositeImageData: true, skipThumbnail: true });
        expect(parsed.children?.map(l => [l.name, !!l.hidden])).toEqual([["背景", true], ["合并 · 红色标志", false]]);
        const imported = await open("?depth&upload");
        try {
            await imported.locator('input[type="file"]').setInputFiles({name: "组合.psd", mimeType: "image/vnd.adobe.photoshop", buffer: Buffer.from(psdBytes)});
            await imported.getByRole("button", { name: "合并 · 红色标志", exact: true }).waitFor();
            expect(await imported.locator("#calls").textContent()).toBe("");
            expect(await imported.getByRole("button", { name: "显示背景" }).getAttribute("aria-pressed")).toBe("false");
            await imported.setViewportSize({ width: 390, height: 780 });
            expect(await imported.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
        } finally { await imported.close(); }
        await button("发送可见层到画布").click();
        await page.waitForFunction(() => document.getElementById("path")!.textContent!.includes("合并"));
        expect(await page.locator("#path").textContent()).not.toContain("背景");
    } finally { await page.close(); }
}, 25_000);

test("识图结果可手改，拆解按前景清单计数，编辑与撤销均保留图层原位", async () => {
    const page = await open("?depth");
    try {
        const button = (name: string) => page.getByRole("button", { name, exact: true });
        await page.getByAltText("原图预览").waitFor();
        await button("识别前景 · 1 次识图").click();
        await button("确认识图").click();
        await button("开始 3D 拆解 · 2 次图像任务").waitFor();
        await page.getByRole("textbox", { name: "前景清单" }).fill("标牌");
        await button("开始 3D 拆解 · 2 次图像任务").click();
        await button("确认拆解").click();
        await button("标牌").waitFor();
        expect(await page.locator("#calls").textContent()).toBe("canvas-A/text/source,canvas-A/image/source,canvas-A/image/source");
        await button("AI 改图").click();
        expect(await button("确认提交").isDisabled()).toBe(true);
        await page.getByRole("textbox", {name:"单层要求"}).fill("改成蓝色");
        await page.getByRole("button", { name: /^取\s*消$/ }).click();
        await button("下移图层").click();
        const psd = readPsd(await download(page, "导出分层 PSD"), { skipCompositeImageData: true, skipLayerImageData: true, skipThumbnail: true });
        expect(psd.children?.map(l => [l.name, l.left, l.top])).toEqual([["标牌", 4, 2], ["背景", 0, 0]]);
        expect(await page.locator("#calls").textContent()).toBe("canvas-A/text/source,canvas-A/image/source,canvas-A/image/source");
    } finally { await page.close(); }
}, 18_000);
