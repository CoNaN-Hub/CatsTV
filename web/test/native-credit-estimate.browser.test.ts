import { afterAll, beforeAll, expect, test } from "bun:test";
import { startNativeNodeHarness } from "./fixtures/native-node-server";

let fixture: Awaited<ReturnType<typeof startNativeNodeHarness>>;
beforeAll(async () => { fixture = await startNativeNodeHarness(); }, 60_000);
afterAll(async () => { await fixture?.browser.close(); fixture?.server.stop(true); });

test("Flow 预估随最终参数变化，失效请求、报价错误和切换渠道均不沿用上个数字", async () => {
    const page = await fixture.browser.newPage();
    try {
        page.setDefaultTimeout(4500);
        const seen: URL[] = [];
        let release!: () => void;
        const paused = new Promise<void>(resolve => release = resolve);
        await page.route("**/providers/*/credit-estimate?*", async route => {
            const url = new URL(route.request().url());
            seen.push(url);
            const seconds = url.searchParams.get("durationSeconds");
            if (!url.pathname.includes("/google-flow/") || seconds === "6") return route.fulfill({ status: 503 });
            if (seconds === "4") await paused;
            const n = Number(seconds);
            await route.fulfill({ json: { code: 0, data: {
                credits: { low: n, high: n }, checkedOn: "2026-12-18", sourceUrl: "https://support.google.com/flow/answer/16526234?hl=en",
                detail: "单条生成，按时长计算。",
            } } }).catch(() => undefined);
        });
        await page.goto(new URL("?kind=video&regenerate&legacy", fixture.server.url).toString());
        const cost = page.locator("[data-native-cost]");
        await cost.getByText("预计消耗 3 积分", { exact: true }).waitFor();
        expect(seen.at(-1)?.searchParams.get("resolution")).toBe("360p");
        expect(seen.at(-1)?.searchParams.get("model")).toBe("Omni 1.2 Flash");
        expect(seen.every(url => !url.searchParams.has("prompt") && !decodeURIComponent(url.search).includes("草地"))).toBe(true);
        const settings = page.getByRole("button", { name: /高级设置/ });
        await settings.click();
        const duration = page.getByLabel("时长（秒）", { exact: true });
        const pending = page.waitForRequest(request => request.url().includes("credit-estimate") && request.url().includes("durationSeconds=4"));
        await duration.selectOption("4");
        await pending;
        expect(await cost.innerText()).not.toContain("3 积分");
        await duration.selectOption("5");
        await cost.getByText("预计消耗 5 积分", { exact: true }).waitFor();
        release();
        await duration.selectOption("6");
        await cost.getByText(/无法估算/).waitFor();
        expect(await cost.innerText()).not.toMatch(/\d+ 积分/);
        await settings.click();
        await page.getByRole("combobox", { name: "生成模型" }).click();
        const menu = page.getByRole("dialog", { name: "选择生成模型" });
        await menu.getByRole("button", { name: "Gemini 网页", exact: true }).click();
        await menu.getByRole("option", { name: "Gemini Omni 1.2 Flash" }).click();
        await cost.getByText(/无法估算/).waitFor();
        expect(await cost.innerText()).not.toMatch(/\d+ 积分/);
    } finally { await page.close(); }
}, 20000);

for (const kind of ["image", "video"] as const) {
    test(`Pippit CLI ${kind} uses the chosen model parameters and fills the original node`, async () => {
        const page = await fixture.browser.newPage();
        try {
            page.setDefaultTimeout(5000);
            const image = kind === "image";
            const model = image ? "图片模型 2.5 Pro" : "Seedance_2.5";
            const cost = page.locator("[data-native-cost]");
            const quoted = image ? "预计消耗 3 积分" : "预计消耗 200–260 积分";
            await page.route("**/providers/pippit/credit-estimate?*", route => {
                const params = new URL(route.request().url()).searchParams;
                const matches = params.get("kind") === kind && params.get("model") === model && params.get("ratio") === "16:9" &&
                    params.get("hasReference") === "false" && params.get("otherOptions") === "false" &&
                    (image ? params.get("resolution") === "2K" && params.get("effort") === "low"
                        : params.get("resolution") === "720p" && params.get("durationSeconds") === "10");
                return route.fulfill({ json: { code: 0, data: matches ? {
                    checkedOn: "2026-12-18", sourceUrl: "https://www.xiaoyunque.com/home",
                    detail: image ? "轻度推理，无参考。" : "优惠 20、原价 26 积分/秒 × 10 秒。",
                    credits: image ? { low: 3, high: 3 } : { low: 200, high: 260 },
                } : { detail: "尚未核实用量。" } } });
            });
            let ready = false;
            await page.route("**/local-creation/jobs/*", route => ready ? route.continue() : route.fulfill({ json: { code: 0, data: {
                id: fixture.submitted?.id, kind, provider: "pippit", state: "pending",
            } } }));
            await page.route("**/providers/pippit", route => route.fulfill({ json: { code: 0, data: {
                available: true, connected: true, catalogReady: true, imageModels: ["图片模型 2.5 Pro"],
                videoModels: ["Seedance_2.5"], modelNames: { "Seedance_2.5": "Video Pro" }, credits: ready ? 20 : 32,
            } } }));
            await page.route("**/local-creation/jobs/*/credits?*", route => {
                const url = new URL(route.request().url());
                if (url.searchParams.get("canvasId") !== "native-test" || !url.pathname.endsWith("/" + fixture.submitted?.id + "/credits")) return route.abort();
                return route.fulfill({ json: { code: 0, data: { deducted: 12 } } });
            });
            await page.route("**/providers/pippit/video-options?*", route => {
                const params = new URL(route.request().url()).searchParams;
                if (params.get("model") !== model || params.get("kind") !== kind) return route.abort();
                return route.fulfill({ json: { code: 0, data: {
                    ratios: ["1:1", "16:9"], defaults: { ratio: "1:1" },
                    resolutions: image ? ["1K", "2K"] : ["720p", "1080p"], durations: image ? [] : [5, 8, 10],
                    extra: image ? [{ key: "effort", label: "推理强度", default: "low", values: ["low", "high"] }]
                        : [{ key: "seed", label: "随机种子", range: { min: -1, max: 1000, step: 1 }, values: [] }],
                } } });
            });
            await page.goto(new URL("?kind=" + kind, fixture.server.url).toString());
            await page.getByRole("combobox", { name: "生成模型" }).click();
            const menu = page.getByRole("dialog", { name: "选择生成模型" });
            await menu.getByRole("button", { name: "小云雀 CLI", exact: true }).click();
            await menu.getByRole("option", { name: image ? model : "Video Pro" }).click();
            const settings = page.getByRole("button", { name: /高级设置/ });
            await settings.click();
            await page.getByLabel("画幅", { exact: true }).selectOption("16:9");
            await page.getByLabel("分辨率", { exact: true }).selectOption(image ? "2K" : "720p");
            if (!image) await page.getByLabel("时长（秒）").selectOption("10");
            await settings.click();
            const amount = cost.getByText(quoted, { exact: true });
            await amount.waitFor();
            expect(await cost.innerText()).toContain("余额 32 积分");
            await amount.hover();
            await page.getByRole("tooltip").filter({ hasText: /官网核对日期 2026-12-18/ }).waitFor();
            await settings.click();
            if (image) await page.getByLabel("推理强度").selectOption("high");
            else {
                await page.getByLabel("分辨率", { exact: true }).selectOption("1080p");
                await page.getByLabel("时长（秒）").selectOption("8");
                await page.getByLabel("随机种子").fill("0");
            }
            await settings.click();
            await cost.filter({ hasText: /无法估算.*余额 32 积分/ }).waitFor();
            const request = page.waitForRequest(req => req.url().endsWith("/local-creation/jobs") && req.method() === "POST");
            await page.getByRole("button", { name: "生成", exact: true }).click();
            expect((await request).postDataJSON()).toMatchObject({
                kind, model, provider: "pippit", ratio: "16:9", resolution: image ? "2K" : "1080p",
                ...(image ? { modelParams: { effort: "high" } } : { durationSeconds: 8, modelParams: { seed: "0" } }),
            });
            await page.locator('p[role="status"]').filter({ hasText: /生成中.*已用 [1-9]/ }).waitFor();
            expect(await page.getByLabel("当前节点尺寸").textContent()).toBe("720 × 405");
            expect(fixture.submitted).not.toHaveProperty("modelLabel");
            ready = true;
            await page.getByLabel("当前节点结果").filter({ hasText: "resource:copied-image" }).waitFor();
            expect(await page.getByLabel("当前节点尺寸").textContent()).toBe("720 × 405");
            expect(await page.getByLabel("自动新增结果数").textContent()).toBe("0");
            await cost.filter({ hasText: "上次实扣 12 积分" }).waitFor();
            await cost.filter({ hasText: "余额 20 积分" }).waitFor();
        } finally { await page.close(); }
    }, 20000);
}
