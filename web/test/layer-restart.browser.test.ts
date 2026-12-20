import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readPsd } from "ag-psd";
import { chromium, type BrowserContext, type Page } from "playwright";
import type { FixtureAction, FixtureJob } from "./fixtures/artwork-layers-harness";
import { download, mountLayeredTool, setupLayeredBrowser } from "./helpers/layered-tool-browser";

setupLayeredBrowser(true);

function button(page: Page, name: string | RegExp) {
    return page.getByRole("button", { name, exact: typeof name === "string" });
}

// The provider outlives the browser. Every call to submit counts, even with a repeated operation ID.
function channel(stopAt: "submit" | "read", canvas: string | null) {
    const jobs: FixtureJob[] = [];
    const events: FixtureAction[] = [];
    let paused = false;
    let offline = false;
    function handle(event: FixtureAction) {
        events.push(event);
        if (event.projectId !== (canvas ?? undefined)) throw Error("画布归属错误");
        if (event.action === "submit") {
            const job = { id: "job-" + jobs.length, request: event.request };
            jobs.push(job);
            if (jobs.length === 2 && stopAt === "submit") return { ...job, pause: true };
            return job;
        }
        if (event.action === "cancel") return;
        const job = jobs.find(item => item.request.toolId === event.toolId &&
            (event.action === "find" ? !!event.operation && item.request.clientOperationId === event.operation : item.id === event.id));
        if (event.action === "find" && offline) return;
        if (!job) throw Error("找不到原任务");
        if (event.action === "read" && jobs[1] === job && stopAt === "read" && !paused) {
            paused = true;
            return { ...job, pause: true };
        }
        return job;
    }
    return { jobs, events, handle, setOffline(value: boolean) { offline = value; } };
}

async function restartTest(stopAt: "submit" | "read", run: (
    start: (search: string) => Promise<Page>, provider: ReturnType<typeof channel>,
) => Promise<void>, canvas: string | null = "canvas-A") {
    const profile = mkdtempSync(join(tmpdir(), "catstv-layer-restart-"));
    const provider = channel(stopAt, canvas);
    let context: BrowserContext | undefined;
    try {
        await run(async search => {
            await context?.close();
            context = await chromium.launchPersistentContext(profile, {
                executablePath: process.env.CHROME_PATH, viewport: { width: 1080, height: 800 },
            });
            await context.exposeFunction("layerChannel", provider.handle);
            return mountLayeredTool(context.pages()[0] ?? await context.newPage(), search);
        }, provider);
    } finally {
        await context?.close();
        rmSync(profile, { recursive: true, force: true });
    }
}

async function assertSaved(page: Page, reopen: () => Promise<Page>, names: string[], events: FixtureAction[]) {
    const before = events.length;
    const bytes = await download(page, "导出分层 PSD");
    const doc = readPsd(bytes, {
        skipCompositeImageData: true, skipLayerImageData: true, skipThumbnail: true,
    });
    expect(doc.children?.map(layer => layer.name)).toEqual(names);
    const restored = await reopen();
    await button(restored, "导出分层 PSD").waitFor();
    expect(await button(restored, /取回原任务/).count()).toBe(0);
    expect(await download(restored, "导出分层 PSD")).toEqual(bytes);
    expect(events).toHaveLength(before);
}

test("3D 拆解在读取第二层时退出，跨进程恢复只读原任务，确认后仅提交第三层", async () => {
    await restartTest("read", async (start, { jobs, events }) => {
        const first = await start("?depth");
        await first.getByAltText("原图预览").waitFor();
        await first.getByRole("textbox", { name: "前景清单" }).fill("自行车\n长毛犬");
        await first.getByRole("checkbox", { name: "补全「自行车」被遮挡的部分" }).check();
        await first.getByRole("textbox", { name: "自行车的遮挡说明" }).fill("前轮有遮挡");
        await button(first, "开始 3D 拆解 · 3 次图像任务").click();
        await button(first, "确认拆解").click();
        await first.locator("#calls").filter({ hasText: "waiting-read" }).waitFor();
        expect(jobs).toHaveLength(2);
        const before = events.length;
        const restored = await start("?depth");
        const recover = button(restored, /取回原任务/);
        await recover.waitFor();
        expect(events).toHaveLength(before);
        expect(await restored.getByRole("textbox", { name: "自行车的遮挡说明" }).inputValue()).toBe("前轮有遮挡");
        await recover.click();
        await button(restored, "继续拆解 · 1 次图像任务").waitFor();
        // A second shutdown after the receipt is applied must not replay either completed layer.
        const page = await start("?depth");
        expect(await button(page, /取回原任务/).count()).toBe(0);
        await button(page, "继续拆解 · 1 次图像任务").click();
        expect(events.slice(before)).toEqual([{ action: "read", id: jobs[1].id, toolId: "image-extract", projectId: "canvas-A" }]);
        const detail = await page.getByRole("dialog").innerText();
        expect(detail).toContain("提取「长毛犬」");
        expect(detail).not.toContain("补全「自行车」");
        await button(page, "确认拆解").click();
        await button(page, "长毛犬").waitFor();
        await assertSaved(page, () => start("?depth"), ["背景", "自行车", "长毛犬"], events);
        expect(jobs).toHaveLength(3);
        expect(jobs[2].request.prompt).toContain("长毛犬");
        expect(new Set(jobs.map(job => job.request.clientOperationId)).size).toBe(3);
    });
}, 35_000);

test("智能抠补第二层提交回执遗失，重启按原操作找回，隔离其他画布和工具，最后只补背景", async () => {
    await restartTest("submit", async (start, provider) => {
        const { jobs, events } = provider;
        const first = await start("?cutout");
        await first.getByAltText("原图预览").waitFor();
        await button(first, "增加目标框").click();
        await first.getByRole("checkbox", { name: "批量时补全此目标" }).check();
        await button(first, "增加目标框").click();
        await first.getByRole("checkbox", { name: "同时补背景" }).check();
        await button(first, "处理勾选目标 · 3 次").click();
        await button(first, "确认提交").click();
        await first.locator("#calls").filter({ hasText: "waiting-submit" }).waitFor();
        expect(jobs).toHaveLength(2);
        const before = events.length;
        for (const search of ["?cutout&canvas=canvas-B", "?cutout&source=different", "?depth"]) {
            const isolated = await start(search);
            await isolated.getByAltText("原图预览").waitFor();
            expect(await button(isolated, /取回原任务/).count()).toBe(0);
            expect(await isolated.getByRole("textbox", { name: "目标名称" }).count()).toBe(0);
        }
        const page = await start("?cutout");
        const recover = button(page, /取回原任务/);
        await recover.waitFor();
        expect(events).toHaveLength(before);
        expect(jobs[1].request.clientOperationId).toBeTruthy();
        provider.setOffline(true);
        await recover.click();
        await page.getByRole("alert").waitFor();
        expect(jobs).toHaveLength(2);
        provider.setOffline(false);
        await recover.click();
        await button(page, "继续未完成任务 · 1 次").click();
        const lookup = { action: "find", toolId: "cutout-repair", operation: jobs[1].request.clientOperationId, projectId: "canvas-A" };
        expect(events.slice(before)).toEqual([lookup, lookup, {
            action: "read", id: jobs[1].id, toolId: "cutout-repair", projectId: "canvas-A",
        }]);
        expect(await page.getByRole("dialog").innerText()).toContain("补背景");
        await button(page, "确认提交").click();
        await button(page, "重做勾选目标 · 3 次").waitFor();
        await assertSaved(page, () => start("?cutout"), ["修复背景", "目标 1（补全）", "目标 2"], events);
        expect(jobs).toHaveLength(3);
        expect(jobs[2].request.prompt).toContain("仅移除");
    });
}, 45_000);

test("无画布来源的本地上传原图在重启后自动恢复，不需要再次上传或发起任何新任务", async () => {
    await restartTest("read", async (start, { jobs, events }) => {
        const first = await start("?depth&upload");
        await first.locator('input[type="file"]').evaluate(async (input: HTMLInputElement) => {
            const canvas = document.createElement("canvas");
            canvas.width = 24;
            canvas.height = 16;
            const ctx = canvas.getContext("2d")!;
            ctx.fillStyle = "red";
            ctx.fillRect(0, 0, 24, 16);
            const blob = await new Promise<Blob>(resolve => canvas.toBlob(blob => resolve(blob!)));
            const data = new DataTransfer();
            data.items.add(new File([blob], "用户原图.png", { type: "image/png" }));
            input.files = data.files;
            input.dispatchEvent(new Event("change", { bubbles: true }));
        });
        await first.getByAltText("原图预览").waitFor();
        await first.getByRole("textbox", { name: "前景清单" }).fill("红色标志");
        await button(first, "开始 3D 拆解 · 2 次图像任务").click();
        await button(first, "确认拆解").click();
        await first.locator("#calls").filter({ hasText: "waiting-read" }).waitFor();
        const before = events.length;
        const restored = await start("?depth&upload");
        await restored.getByAltText("原图预览").waitFor();
        expect(await restored.getByRole("textbox", { name: "前景清单" }).inputValue()).toBe("红色标志");
        expect(events).toHaveLength(before);
        await button(restored, "取回原任务").click();
        await button(restored, "红色标志").waitFor();
        expect(events.slice(before).map(event => event.action)).toEqual(["read"]);
        expect(jobs).toHaveLength(2);
        expect(jobs.map(job => job.request.images?.[0].name)).toEqual(["用户原图.png", "用户原图.png"]);
        await assertSaved(restored, () => start("?depth&upload"), ["背景", "红色标志"], events);
    }, null);
}, 35_000);

test("3D 再次拆分过程中关闭客户端，重启只取回原任务并保留底图和剩余层", async () => {
    await restartTest("read", async (start, { jobs, events }) => {
        const first = await start("?depth&native");
        await first.getByAltText("原图预览").waitFor();
        await button(first, "开始 3D 拆解 · 1 次图像任务").click();
        await button(first, "确认拆解").click();
        await button(first, "红色标志").waitFor();
        await button(first, "再次拆分").click();
        await button(first, "确认提交").click();
        await first.locator("#calls").filter({ hasText: "waiting-read" }).waitFor();
        expect(jobs.map(job => job.request.images?.[0].resourceId)).toEqual(["source", "uploaded"]);
        const before = events.length;
        const restored = await start("?depth&native");
        const recover = button(restored, /取回原任务/);
        await recover.waitFor();
        expect(events).toHaveLength(before);
        await recover.click();
        await button(restored, "红色标志 · 剩余").waitFor();
        expect(events.slice(before)).toEqual([{ action: "read", id: jobs[1].id, toolId: "image-extract", projectId: "canvas-A" }]);
        expect(jobs).toHaveLength(2);
        await assertSaved(restored, () => start("?depth&native"), ["背景", "红色标志 · 剩余", "红色标志"], events);
    });
}, 35_000);

test("本地草稿写入事务失败时禁止发出新的付费请求", async () => {
    await restartTest("read", async (start, { events }) => {
        const page = await start("?depth&native");
        await page.getByAltText("原图预览").waitFor();
        await button(page, "开始 3D 拆解 · 1 次图像任务").click();
        await page.evaluate(() => {
            const put = IDBObjectStore.prototype.put;
            IDBObjectStore.prototype.put = function (...args) {
                const request = put.apply(this, args);
                this.transaction.abort();
                return request;
            };
        });
        await button(page, "确认拆解").click();
        await page.getByRole("alert").filter({ hasText: /未能保存|保存失败/ }).waitFor();
        expect(events).toHaveLength(0);
        const restored = await start("?depth&native");
        await restored.getByAltText("原图预览").waitFor();
        expect(await button(restored, "取回原任务").count()).toBe(0);
        expect(events).toHaveLength(0);
    });
}, 25_000);
