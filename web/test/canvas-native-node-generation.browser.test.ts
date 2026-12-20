import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Page } from "playwright";
import { startNativeNodeHarness } from "./fixtures/native-node-server";

let fixture: Awaited<ReturnType<typeof startNativeNodeHarness>>;
beforeAll(async () => { fixture = await startNativeNodeHarness(); }, 60_000);
afterAll(async () => { await fixture?.browser.close(); fixture?.server.stop(true); });

async function lovartImageOptions(page: Page) {
    const model = "youchuan/midjourney";
    await page.route("**/providers/lovart", route => route.fulfill({ json: { code: 0, data: {
        available: true, connected: true, catalogReady: true, imageModels: [model, "studio/art"],
        imagePromptRatioModels: [model], modelNames: { [model]: "Midjourney" },
    } } }));
    await page.route("**/providers/lovart/video-options?*", route => route.fulfill({ json: { code: 0, data: {
        ratios: ["16:9", "1:1", "9:16"], defaults: { ratio: "1:1" }, extra: [
            { key: "model", label: "模型版本", values: ["v7", "niji8"], default: "v7" },
            { key: "stylize", label: "风格化强度", values: [], range: { min: 0, max: 1000, step: 1 } },
        ],
    } } }));
}

test("Lovart image: apply --ar to the next submission without changing the previous square result", async () => {
    const page = await fixture.browser.newPage();
    try {
        await lovartImageOptions(page);
        await page.goto(new URL("?square", fixture.server.url).toString());
        const button = page.getByRole("button", { name: "重新生成", exact: true });
        await page.getByText("原图 1:1 · 下次 16:9", { exact: true }).waitFor({ timeout: 4000 });
        const sent = page.waitForRequest(req => req.url().endsWith("/local-creation/jobs") && req.method() === "POST");
        await button.click({ timeout: 3000 });
        expect((await sent).postDataJSON()).toMatchObject({ provider: "lovart", model: "youchuan/midjourney",
            kind: "image", ratio: "16:9", prompt: "云海 --ar 16:9 --niji 8" });
        expect(await page.getByLabel("当前节点结果").textContent()).toBe("resource:previous");
        expect(await page.getByLabel("当前节点尺寸").textContent()).toBe("400 × 300");
        await page.getByRole("button", { name: /确认预计/ }).waitFor({ timeout: 3000 });
        const captured = page.getByRole("button", { name: /高级设置/ });
        expect(await captured.getAttribute("aria-label", { timeout: 3000 })).toContain("16:9");
        expect(await captured.isDisabled()).toBe(true);
    } finally { await page.close(); }
}, 12000);

test("Lovart image: editing the prompt and changing the picker keep one effective aspect ratio", async () => {
    const page = await fixture.browser.newPage();
    try {
        await lovartImageOptions(page);
        await page.goto(fixture.server.url.toString());
        const editor = page.getByRole("textbox", { name: "图片提示词", exact: true });
        await editor.fill("横向场景 --ar 16:9 --niji 8 --s 200 --no text");
        await page.getByRole("combobox", { name: "生成模型" }).click();
        const menu = page.getByRole("dialog", { name: "选择生成模型" });
        await menu.getByRole("button", { name: "Lovart", exact: true }).click();
        await menu.getByRole("option", { name: "Midjourney" }).click();
        const settings = page.getByRole("button", { name: /高级设置/ });
        await settings.click();
        const aspect = page.getByLabel("画幅", { exact: true });
        expect(await aspect.inputValue({ timeout: 3000 })).toBe("16:9");
        expect(await page.getByLabel("模型版本").inputValue({ timeout: 2000 })).toBe("niji8");
        expect(await page.getByLabel("风格化强度", { exact: true }).inputValue({ timeout: 2000 })).toBe("200");
        await aspect.selectOption("9:16");
        await settings.click();
        expect(await editor.innerText()).toBe("横向场景 --ar 9:16 --niji 8 --s 200 --no text");
        await editor.fill("云海 --ar 1:1 --aspect 16:9");
        await page.getByRole("alert").filter({ hasText: "多个不同的画幅" }).waitFor({ timeout: 2000 });
        const submit = page.getByRole("button", { name: "生成", exact: true });
        expect(await submit.isDisabled()).toBeTrue();
        await editor.fill("云海 --ar 16:9 --niji 8 --s 200 --no text");
        const sent = page.waitForRequest(req => req.url().endsWith("/local-creation/jobs") && req.method() === "POST");
        await submit.click();
        expect((await sent).postDataJSON()).toMatchObject({ model: "youchuan/midjourney", ratio: "16:9",
            prompt: "云海 --ar 16:9 --niji 8 --s 200 --no text", modelParams: { model: "niji8", stylize: "200" } });
    } finally { await page.close(); }
}, 15000);

test("Lovart image: external pane keeps manual ratios for unflagged prompts and other models", async () => {
    const page = await fixture.browser.newPage();
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    try {
        await lovartImageOptions(page);
        await page.goto(new URL("?external&target", fixture.server.url).toString());
        const dialog = page.getByRole("dialog", { name: "外部渠道" });
        await dialog.getByRole("tab", { name: "Lovart", exact: true }).click();
        const model = dialog.getByRole("combobox", { name: "模型", exact: true });
        // A collapsed native select can hide its options from the accessibility tree.
        expect(await model.selectOption({ value: "studio/art" }, { timeout: 4000 })).toEqual(["studio/art"]);
        const prompt = dialog.getByLabel("渠道提示词");
        await prompt.fill("风景 --ar 16:9");
        const aspect = dialog.getByLabel("画幅", { exact: true });
        await aspect.selectOption("1:1");
        expect(await prompt.inputValue()).toBe("风景 --ar 16:9");
        await model.selectOption("youchuan/midjourney");
        expect(await aspect.inputValue()).toBe("16:9");
        await aspect.selectOption("");
        expect(await prompt.inputValue()).toBe("风景");
        await aspect.selectOption("9:16");
        await prompt.fill("风景，墙上有一台 16:9 的电视");
        expect(await aspect.inputValue()).toBe("9:16");
        await prompt.fill("风景 --aspect 16：9");
        const sent = page.waitForRequest(req => req.url().endsWith("/local-creation/jobs") && req.method() === "POST");
        await dialog.getByRole("button", { name: "提交到渠道", exact: true }).click();
        expect((await sent).postDataJSON()).toMatchObject({ model: "youchuan/midjourney", ratio: "16:9" });
        expect(errors).toEqual([]);
    } finally { await page.close(); }
}, 15000);

test("background delivery of audio is independent of a slow video and respects the receipt deadline and approval", async () => {
    const page = await fixture.browser.newPage();
    let release!: () => void;
    const slow = new Promise<void>(resolve => { release = resolve; });
    try {
        await page.addInitScript(() => {
            localStorage.setItem("browser-creation-delivery:native-test:user:guest", JSON.stringify(["slow-video", "new-audio", "quote"]));
        });
        const calls: string[] = [];
        let due = 0, retrieved = 0;
        await page.route("**/api/resources/audio-result", route => route.fulfill({ json: { code: 0, data: {
            resource: { id: "audio-result", kind: "audio", status: "ready", size: 80, mimeType: "audio/mpeg" },
        } } }));
        await page.route("**/local-creation/jobs**", async route => {
            const req = route.request();
            const url = new URL(req.url());
            const id = url.pathname.split("/jobs/")[1].split("/")[0];
            const reply = (data: object) => route.fulfill({ json: { code: 0, data: { id, ...data } } });
            calls.push(req.method() + " " + id + (url.searchParams.has("wait") ? " wait" : ""));
            if (id === "slow-video") {
                await slow;
                return reply({ provider: "dreamina", kind: "video", state: "interrupted" });
            }
            if (id === "quote") return reply({ provider: "lovart", kind: "image", state: "awaiting_confirmation", providerJobId: "quote-1", confirmationCredits: 5 });
            const audio = { provider: "libtv", kind: "audio", providerJobId: "audio-1" };
            if (!due) due = Date.now() + 450;
            if (req.method() === "POST") {
                retrieved = Date.now();
                return reply({ ...audio, state: "running" });
            }
            return reply(retrieved ? { ...audio, state: "completed", resourceId: "audio-result" } : { ...audio, state: "pending", nextQueryAt: due });
        });
        await page.goto(fixture.server.url.toString());
        await page.getByLabel("自动新增结果数").filter({ hasText: "1" }).waitFor({ timeout: 3500 });
        expect(retrieved - due).toBeGreaterThanOrEqual(0);
        expect(retrieved - due).toBeLessThan(900);
        expect(calls).toContain("GET slow-video");
        expect(calls).toContain("GET quote");
        expect(calls.filter(call => call.startsWith("POST"))).toEqual(["POST new-audio"]);
        expect(calls).toContain("GET new-audio wait");
        release();
        await page.waitForFunction(() => localStorage.getItem("browser-creation-delivery:native-test:user:guest") === "[]", undefined, { timeout: 2000 });
    } finally { release(); await page.close(); }
}, 12000);

test("a pending receipt wakes at its deadline and a fast local result fills the canvas before the coarse tick", async () => {
    const page = await fixture.browser.newPage();
    try {
        const job = { id: "saved-receipt", provider: "lovart", kind: "image", providerJobId: "existing" };
        const calls: string[] = [];
        let due = 0, retrieved = 0, completed = 0;
        let observedChange = false;
        await page.route("**/local-creation/jobs**", route => {
            const req = route.request();
            const operation = req.method() + " " + new URL(req.url()).pathname.split("/").at(-1);
            calls.push(operation);
            if (!due) due = Date.now() + 600;
            if (operation === "POST retrieve") {
                retrieved = Date.now();
                return route.fulfill({ json: { code: 0, data: { ...job, state: "running" } } });
            }
            if (retrieved) {
                completed = Date.now();
                observedChange = new URL(req.url()).searchParams.get("wait") === "change";
            }
            return route.fulfill({ json: { code: 0, data: retrieved
                ? { ...job, state: "completed", resourceId: "copied-image" }
                : { ...job, state: "pending", nextQueryAt: due } } });
        });
        await page.goto(new URL("?recover", fixture.server.url).toString());
        await page.getByText("resource:copied-image", { exact: true }).waitFor({ timeout: 6000 });
        expect(calls).toEqual(["GET saved-receipt", "GET saved-receipt", "POST retrieve", "GET saved-receipt"]);
        expect(retrieved).toBeGreaterThanOrEqual(due);
        expect(retrieved - due).toBeLessThan(850);
        expect(completed - retrieved).toBeLessThan(1200);
        expect(observedChange).toBe(true);
    } finally { await page.close(); }
}, 12000);

for (const manual of [false, true]) {
    test(`Lovart: recover a saved timeout by ID ${manual ? "on click without a catalog" : "after another timeout with the editor closed"}`, async () => {
        const page = await fixture.browser.newPage();
        const requests: string[] = [];
        const id = "saved-receipt";
        try {
            await page.route("**/providers/lovart", route => route.fulfill({ json: { code: 0, data: { available: true, connected: false } } }));
            await page.route("**/local-creation/jobs**", route => {
                const request = route.request();
                requests.push(request.method() + " " + new URL(request.url()).pathname.split("/").at(-1));
                if (requests.length === 1) {
                    if (manual) return route.fulfill({ status: 403, json: { code: 403, msg: "暂时无法查看任务" } });
                    // Hang the first read until the actual XHR timeout fires.
                    return;
                }
                return route.fulfill({ json: { code: 0, data: { id, provider: "lovart", kind: "image",
                    state: "completed", resourceId: "recovered", prompt: "原来的提示词" } } });
            });
            await page.route("**/resources/recovered", route => route.fulfill({ json: { code: 0, data: {
                resource: { id: "recovered", status: "ready", kind: "image", mimeType: "image/png", width: 512, height: 512 },
            } } }));
            await page.goto(new URL(manual ? "?recover&unacknowledged" : "?recover", fixture.server.url).toString());
            if (manual) {
                await page.getByText("暂时无法查看任务").waitFor({ timeout: 4000 });
                const resume = page.getByRole("button", { name: "继续取回原任务" });
                expect(await resume.isEnabled()).toBe(true);
                await resume.click();
            } else {
                await page.getByText("读取进度超时，将自动查询原任务。").waitFor({ timeout: 19000 });
                await page.getByRole("button", { name: "关闭编辑器" }).click();
            }
            await page.getByText("resource:recovered", { exact: true }).waitFor({ timeout: 6000 });
            expect(requests).toEqual(["GET " + id, "GET " + id]);
            expect(await page.getByLabel("当前成品提示词").textContent()).toBe("原来的提示词");
            expect(await page.getByLabel("其他节点结果").textContent()).toBe("resource:existing-image");
        } finally { await page.close(); }
    }, 30000);
}

for (const state of ["failed", "interrupted"]) test(`an older API selection cannot hide a recoverable Lovart receipt (${state})`, async () => {
    const page = await fixture.browser.newPage();
    try {
        const calls: string[] = [];
        await page.route("**/local-creation/jobs**", route => {
            const req = route.request();
            const job = { id: "saved-receipt", provider: "lovart", kind: "image" };
            calls.push(req.method() + " " + new URL(req.url()).pathname.split("/").at(-1));
            return route.fulfill({ json: { code: 0, data: req.method() === "GET"
                ? { ...job, state, providerJobId: "remote" }
                : { ...job, state: "completed", resourceId: "copied-image" } } });
        });
        await page.goto(new URL("?recover", fixture.server.url).toString());
        await page.getByRole("button", { name: "继续取回 Lovart 原任务" }).click({ timeout: 5000 });
        await page.getByText("resource:copied-image", { exact: true }).waitFor({ timeout: 5000 });
        expect(calls).toEqual(["GET saved-receipt", "GET saved-receipt", "POST retrieve"]);
    } finally { await page.close(); }
}, 15000);

test("a lost Lovart approval response recovers a new node without confirming again", async () => {
    const page = await fixture.browser.newPage();
    try {
        let confirmations = 0;
        await page.route("**/local-creation/jobs/*/confirm?**", async route => {
            confirmations++;
            await route.fetch();
            await route.abort("connectionreset");
        });
        await page.goto(new URL("?external", fixture.server.url).toString());
        const dialog = page.getByRole("dialog", { name: "外部渠道" });
        await dialog.getByRole("tab", { name: "Lovart", exact: true }).click();
        await dialog.getByRole("button", { name: "提交到渠道", exact: true }).click();
        await dialog.getByRole("button", { name: "确认预计 3 积分", exact: true }).click({ timeout: 5000 });
        await dialog.getByText("已添加到画布", { exact: true }).waitFor({ timeout: 9000 });
        expect(await page.getByLabel("自动新增结果数").textContent()).toBe("1");
        expect(confirmations).toBe(1);
    } finally { await page.close(); }
}, 20000);

test("Super Agent sends Dreamina video to the selected original node and still delivers after closing the dialog", async () => {
    const page = await fixture.browser.newPage();
    try {
        await page.goto(new URL("?external&target&kind=video", fixture.server.url).toString());
        const dialog = page.getByRole("dialog", { name: "外部渠道" });
        expect(await dialog.getByRole("combobox", { name: "回填到" }).inputValue()).toBe("target");
        await dialog.getByRole("combobox", { name: "模型", exact: true }).selectOption("seedance2.5");
        await dialog.getByRole("combobox", { name: "即梦视频时长" }).selectOption("6");
        const dispatch = page.waitForResponse(response => response.url().endsWith("/local-creation/jobs") && response.request().method() === "POST");
        await dialog.getByRole("button", { name: "提交到渠道", exact: true }).click();
        await dispatch;
        expect(fixture.submitted).toMatchObject({ kind: "video", provider: "dreamina", model: "seedance2.5", durationSeconds: 6, prompt: "树叶被风吹动" });
        await dialog.getByRole("button", { name: "Close", exact: true }).click();
        await page.getByText("resource:copied-image", { exact: true }).waitFor({ timeout: 9000 });
        expect(await page.getByLabel("当前节点结果").textContent()).toBe("resource:copied-image");
        expect(await page.getByLabel("自动新增结果数").textContent()).toBe("0");
    } finally { await page.close(); }
}, 20000);

test("Super Agent automatically adds a CLI result when no original node is selected", async () => {
    const page = await fixture.browser.newPage();
    try {
        await page.goto(new URL("?external", fixture.server.url).toString());
        const dialog = page.getByRole("dialog", { name: "外部渠道" });
        const dispatch = page.waitForResponse(response => response.url().endsWith("/local-creation/jobs") && response.request().method() === "POST");
        await dialog.getByRole("button", { name: "提交到渠道", exact: true }).click();
        await dispatch;
        await dialog.getByText("已添加到画布", { exact: true }).waitFor({ timeout: 10000 });
        expect(await page.getByLabel("自动新增结果数").textContent()).toBe("1");
        expect(await page.getByLabel("其他节点结果").textContent()).toBe("resource:existing-image");
        expect(await dialog.getByRole("button", { name: "添加到「测试画布」", exact: true }).count()).toBe(0);
    } finally { await page.close(); }
}, 18000);

test("confirming a Lovart quote in Super Agent still delivers to the original node", async () => {
    const page = await fixture.browser.newPage();
    try {
        await page.goto(new URL("?external&target", fixture.server.url).toString());
        const dialog = page.getByRole("dialog", { name: "外部渠道" });
        await dialog.getByRole("tab", { name: "Lovart", exact: true }).click();
        await dialog.getByRole("button", { name: "提交到渠道", exact: true }).click();
        await Promise.all([
            page.waitForResponse(response => new URL(response.url()).pathname.endsWith("/confirm") && response.ok(), { timeout: 8000 }),
            dialog.getByRole("button", { name: "确认预计 3 积分", exact: true }).click({ timeout: 8000 }),
        ]);
        await dialog.getByRole("button", { name: "Close", exact: true }).click();
        await page.getByText("resource:copied-image", { exact: true }).waitFor({ timeout: 9000 });
        expect(await page.getByLabel("当前成品提示词").textContent()).toBe("树叶被风吹动");
        expect(await page.getByLabel("自动新增结果数").textContent()).toBe("0");
    } finally { await page.close(); }
}, 20000);

test("editing an image, video, or audio prompt keeps a single set of generation controls", async () => {
    const page = await fixture.browser.newPage();
    try {
        for (const [kind, label] of [["image", "图片提示词"], ["video", "视频提示词"], ["audio", "音频提示词"]]) {
            await page.goto(new URL(`?kind=${kind}`, fixture.server.url).toString());
            const editor = page.getByRole("textbox", { name: label, exact: true });
            await editor.waitFor();
            expect(await editor.innerText()).toBe("一片春天的草地");
            for (const prompt of ["阳光下的草地", "一片春天的草地"]) {
                await editor.fill(prompt);
                expect(await editor.innerText()).toBe(prompt);
                expect(await page.getByRole("button", { name: "生成", exact: true }).count()).toBe(1);
                expect(await page.getByRole("combobox", { name: "生成模型", exact: true }).count()).toBe(1);
                expect(await page.getByRole("button", { name: "本机模型", exact: true }).count()).toBe(0);
            }
        }
    } finally {
        await page.close();
    }
}, 30000);

test("the video editor exposes presets and camera controls below the prompt through More tools", async () => {
    const page = await fixture.browser.newPage();
    try {
        await page.goto(new URL("?kind=video", fixture.server.url).toString());
        const prompt = page.getByRole("textbox", { name: "视频提示词", exact: true });
        const moreTools = page.getByRole("button", { name: "更多工具", exact: true });
        const tools = page.getByRole("group", { name: "提示词工具", exact: true });
        await prompt.waitFor();
        expect(await moreTools.getAttribute("aria-expanded")).toBe("false");
        expect(await tools.count()).toBe(0);

        await moreTools.click();
        await tools.getByRole("button", { name: "预设", exact: true }).waitFor();
        await tools.getByRole("button", { name: "运镜", exact: true }).waitFor();
        expect(await moreTools.getAttribute("aria-expanded")).toBe("true");
        expect(await moreTools.getAttribute("aria-controls")).toBe(await tools.getAttribute("id"));
        const promptBounds = (await prompt.boundingBox())!;
        expect((await tools.boundingBox())!.y).toBeGreaterThanOrEqual(promptBounds.y + promptBounds.height);

        await moreTools.click();
        await tools.waitFor({ state: "hidden" });
        expect(await moreTools.getAttribute("aria-expanded")).toBe("false");
    } finally {
        await page.close();
    }
}, 15000);

test("Lovart restores model names on restart but only lets the current live catalog be selected", async () => {
    const page = await fixture.browser.newPage();
    let reads = 0;
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const menu = page.getByRole("dialog", { name: "选择生成模型" });
    const openLovart = async () => {
        await page.goto(fixture.server.url.toString());
        await page.getByRole("combobox", { name: "生成模型", exact: true }).click();
        await menu.getByRole("button", { name: "Lovart", exact: true }).click({ timeout: 3000 });
    };
    try {
        await page.route("**/providers/lovart", async route => {
            const first = ++reads === 1;
            if (!first) await gate;
            const id = first ? "studio/art-v1" : "studio/art-v2";
            await route.fulfill({ json: { code: 0, data: {
                available: true, connected: true, catalogReady: true, imageModels: [id],
                modelNames: { [id]: first ? "Art One" : "Art Two" },
            } } });
        });
        await openLovart();
        const old = menu.getByRole("option", { name: "Art One" });
        await old.waitFor({ timeout: 3000 });
        expect(await old.isEnabled()).toBe(true);
        await openLovart();
        await old.waitFor({ timeout: 2000 });
        expect(await old.isDisabled()).toBe(true);
        expect(await menu.getByRole("status").innerText()).toContain("上次");
        release();
        const fresh = menu.getByRole("option", { name: "Art Two" });
        await fresh.waitFor({ timeout: 3000 });
        expect(await old.count()).toBe(0);
        expect(await fresh.isEnabled()).toBe(true);
        expect(reads).toBe(2);
    } finally {
        release();
        await page.close();
    }
}, 18000);

test("an open node picker keeps Lovart visible and recovers a delayed catalog without reopening or submitting", async () => {
    const page = await fixture.browser.newPage();
    let reads = 0;
    try {
        await page.route("**/providers/lovart", route => route.fulfill({ json: { code: 0, data: ++reads === 1
            ? { available: true, connected: true, detail: "Lovart 图片目录暂未返回" }
            : { available: true, connected: true, catalogReady: true, imageModels: ["studio/art-v1"], modelNames: { "studio/art-v1": "Art One" } }
        } }));
        await page.goto(fixture.server.url.toString());
        await page.getByRole("combobox", { name: "生成模型", exact: true }).click();
        const menu = page.getByRole("dialog", { name: "选择生成模型" });
        await menu.getByRole("button", { name: "Lovart", exact: true }).click({ timeout: 3000 });
        await menu.getByRole("searchbox").fill("lovart");
        await menu.getByText("Lovart 图片目录暂未返回").waitFor({ timeout: 2500 });
        await menu.getByRole("option", { name: "Art One" }).waitFor({ timeout: 8500 });
        expect(reads).toBe(2);
    } finally {
        await page.close();
    }
}, 20000);

test("the node prompt sends its native model, saves a submission ID first, and receives the result after closing the editor", async () => {
    fixture.operations.length = 0;
    const page = await fixture.browser.newPage();
    try {
        await page.goto(fixture.server.url.toString());
        await page.getByRole("combobox", { name: "生成模型", exact: true }).click();
        const menu = page.getByRole("dialog", { name: "选择生成模型" });
        await menu.getByRole("group", { name: "自定义渠道" }).getByRole("button", { name: "Fixture API" }).waitFor();
        await menu.getByRole("group", { name: "官方与本地工具" }).getByRole("button", { name: "Codex", exact: true }).waitFor();
        expect(await menu.getByRole("button", { name: "LibTV", exact: true }).count()).toBe(0);
        const height = await menu.evaluate(element => element.clientHeight);
        await menu.getByRole("searchbox", { name: "筛选模型" }).fill("no-model-has-this-name");
        await menu.getByText("没有匹配的模型").waitFor();
        expect(await menu.evaluate(element => element.clientHeight)).toBe(height);
        await menu.getByRole("button", { name: "Codex", exact: true }).click();
        await menu.getByRole("option", { name: "codex-image-fixture", exact: true }).click();
        await page.getByRole("button", { name: /高级设置/ }).click({ timeout: 3000 });
        await page.getByLabel("画幅", { exact: true }).selectOption("16:9");
        await page.getByLabel("分辨率", { exact: true }).selectOption("2K");
        await page.getByRole("button", { name: /高级设置/ }).click();
        const dispatch = page.waitForResponse(response => response.url().endsWith("/local-creation/jobs") && response.request().method() === "POST");
        await page.getByRole("button", { name: "生成", exact: true }).click();
        await dispatch;
        expect(fixture.operations).toEqual(["save", "submit"]);
        expect(fixture.submitted).toMatchObject({ canvasId: "native-test", provider: "codex", kind: "image",
            model: "codex-image-fixture", ratio: "16:9", resolution: "2K", prompt: "一片春天的草地" });
        await page.getByRole("button", { name: "关闭编辑器", exact: true }).click();
        await page.getByText("resource:copied-image", { exact: true }).waitFor({ timeout: 8000 });
        expect(await page.getByLabel("其他节点结果").textContent()).toBe("resource:existing-image");
        await page.goto(new URL("?readonly=1", fixture.server.url).toString());
        await page.getByRole("button", { name: "关闭编辑器", exact: true }).waitFor();
        expect(await page.getByRole("button", { name: "本机模型", exact: true }).count()).toBe(0);
    } finally {
        await page.close();
    }
}, 30000);

test("a node picker follows edits to the shared channel visibility settings", async () => {
    const page = await fixture.browser.newPage();
    try {
        await page.goto(new URL("?visibility", fixture.server.url).toString());
        const settings = page.getByRole("region", { name: "官方与本地工具", exact: true });
        const codex = settings.getByRole("button", { name: /Codex/ });
        await codex.locator("[data-configured=true]").waitFor({ state: "attached", timeout: 5000 });
        await codex.click();
        const picker = page.getByRole("combobox", { name: "生成模型", exact: true });
        const menu = page.getByRole("dialog", { name: "选择生成模型", exact: true });
        await picker.click();
        await menu.getByRole("button", { name: "即梦 CLI", exact: true }).waitFor({ timeout: 5000 });
        expect(await menu.getByRole("button", { name: "Codex", exact: true }).count()).toBe(0);
        await menu.getByRole("searchbox").press("Escape");
        await codex.click();
        await picker.click();
        await menu.getByRole("group", { name: "官方与本地工具" }).getByRole("button", { name: "Codex", exact: true }).waitFor({ timeout: 5000 });
    } finally {
        await page.close();
    }
}, 20000);

test("an API model still uses the same node submit after selecting an external model", async () => {
    const page = await fixture.browser.newPage();
    try {
        await page.goto(fixture.server.url.toString());
        const trigger = page.getByRole("combobox", { name: "生成模型" });
        const menu = page.getByRole("dialog", { name: "选择生成模型" });
        await trigger.click();
        await menu.getByRole("button", { name: "Codex", exact: true }).click();
        await menu.getByRole("option", { name: "codex-image-fixture", exact: true }).click();
        await trigger.click();
        await menu.getByRole("button", { name: "Fixture API", exact: true }).click();
        await menu.getByRole("option", { name: "image-fixture", exact: true }).click();
        await page.getByRole("button", { name: "生成", exact: true }).click();
        expect(await page.getByLabel("API 提交").textContent()).toBe("image|image|fixture-api::image-fixture|一片春天的草地");
    } finally {
        await page.close();
    }
}, 25000);

test("a connected Flow Music channel can submit from an audio node before discovering Lyria models", async () => {
    const page = await fixture.browser.newPage();
    try {
        await page.goto(new URL("?kind=audio&music-catalog-pending", fixture.server.url).toString());
        await page.getByRole("combobox", { name: "生成模型", exact: true }).click();
        const menu = page.getByRole("dialog", { name: "选择生成模型", exact: true });
        await menu.getByRole("button", { name: "Flow Music", exact: true }).click();
        await menu.getByRole("option", { name: "网页当前模型", exact: true }).click({ timeout: 5000 });
        const dispatch = page.waitForResponse(response => response.url().endsWith("/local-creation/jobs") && response.request().method() === "POST");
        await page.getByRole("button", { name: "生成", exact: true }).click();
        await dispatch;
        expect(fixture.submitted).toMatchObject({ provider: "google-flow", kind: "audio", prompt: "一片春天的草地" });
        expect(fixture.submitted?.model).toBeUndefined();
        await page.getByText("resource:copied-image", { exact: true }).waitFor({ timeout: 9000 });
        expect(await page.getByLabel("当前节点结果").textContent()).toBe("resource:copied-image");
        expect(await page.getByLabel("自动新增结果数").textContent()).toBe("0");
    } finally { await page.close(); }
}, 20000);

test("the node picker exposes only the official models for its image, video, or audio output", async () => {
    const page = await fixture.browser.newPage();
    try {
        const cases = [
            { kind: "image", channel: "Google Flow", flowModel: "Nano Banana 2.1", geminiModel: "Nano Banana 3" },
            { kind: "video", channel: "Google Flow", flowModel: "Omni 1.2 Flash", geminiModel: "Gemini Omni 1.2 Flash" },
            { kind: "audio", channel: "Flow Music", flowModel: "Lyria 3.5" },
        ];
        for (const { kind, channel, flowModel, geminiModel } of cases) {
            await page.goto(new URL(`?kind=${kind}`, fixture.server.url).toString());
            const picker = page.getByRole("combobox", { name: "生成模型", exact: true });
            const menu = page.getByRole("dialog", { name: "选择生成模型", exact: true });
            await picker.click();
            await menu.getByRole("button", { name: channel, exact: true }).click();
            const flow = menu.getByRole("option", { name: flowModel, exact: true });
            await flow.waitFor();
            expect(await menu.getByRole("option").count()).toBe(1);
            await flow.click();
            await page.getByRole("button", { name: /高级设置/ }).waitFor();
            await picker.click();
            if (geminiModel) {
                await menu.getByRole("button", { name: "Gemini 网页", exact: true }).click();
                await menu.getByRole("option", { name: geminiModel, exact: true }).waitFor();
                expect(await menu.getByRole("option").count()).toBe(1);
            } else {
                expect(await menu.getByRole("button", { name: "Gemini 网页", exact: true }).count()).toBe(0);
            }
        }
    } finally {
        await page.close();
    }
}, 30000);

test("editing a Flow result uses its original model and settings and updates the same node", async () => {
    const page = await fixture.browser.newPage();
    try {
        await page.goto(new URL("?kind=video&regenerate&legacy", fixture.server.url).toString());
        const prompt = page.getByRole("textbox", { name: "视频提示词", exact: true });
        expect(await prompt.innerText()).toBe("一片春天的草地");
        await page.getByRole("region", { name: "原生成设置" }).getByText("Omni 1.2 Flash", { exact: true }).waitFor({ timeout: 4000 });
        await prompt.fill("一片春天的草地，风吹动草叶");
        const receive = page.waitForResponse(response => response.url().endsWith("/local-creation/jobs") && response.request().method() === "POST");
        await page.getByRole("button", { name: "重新生成", exact: true }).click();
        await receive;
        expect(fixture.submitted).toMatchObject({ provider: "google-flow", kind: "video", model: "Omni 1.2 Flash", ratio: "16:9",
            resolution: "360p", durationSeconds: 3, prompt: "一片春天的草地，风吹动草叶" });
        expect(await page.getByLabel("当前节点结果").textContent()).toBe("resource:previous");
        await page.getByText("resource:copied-image", { exact: true }).waitFor({ timeout: 8000 });
        expect(await page.getByLabel("当前成品提示词").textContent()).toBe("一片春天的草地，风吹动草叶");
        expect(await page.getByLabel("其他节点结果").textContent()).toBe("resource:existing-image");
    } finally { await page.close(); }
}, 20000);

test("cold model discovery distinguishes checking a channel from an unavailable estimate", async () => {
    const page = await fixture.browser.newPage();
    let resume!: () => void;
    const hold = new Promise<void>(resolve => { resume = resolve; });
    try {
        await page.route("**/providers/gemini-web", async route => { await hold; await route.continue(); });
        const reading = page.waitForRequest("**/providers/gemini-web", { timeout: 4000 });
        await page.goto(new URL("?kind=image&regenerate", fixture.server.url).toString());
        await reading;
        const cost = page.getByRole("region", { name: "原生成设置" }).locator("[data-native-cost]");
        expect(await cost.innerText({ timeout: 4000 })).toContain("正在检测渠道");
        expect(await cost.innerText()).not.toContain("无法估算");
        resume();
        await cost.getByText("积分无法估算", { exact: true }).waitFor({ timeout: 4000 });
    } finally { resume(); await page.close(); }
}, 12000);

test("Gemini images and Flow Music regenerate through their original browser channels", async () => {
    const page = await fixture.browser.newPage();
    try {
        for (const [kind, label, provider, channel] of [["image", "图片提示词", "gemini-web", "Gemini 网页"], ["audio", "音频提示词", "google-flow", "Flow Music"]]) {
            await page.goto(new URL(`?kind=${kind}&regenerate`, fixture.server.url).toString());
            const original = page.getByRole("region", { name: "原生成设置" });
            await original.getByText(channel, { exact: true }).waitFor();
            await page.getByRole("textbox", { name: label, exact: true }).fill("重新生成一片春天的草地");
            const receive = page.waitForResponse(response => response.url().endsWith("/local-creation/jobs") && response.request().method() === "POST");
            const observe = page.waitForRequest(req => req.method() === "GET" && req.url().includes("/local-creation/jobs/"));
            await page.getByRole("button", { name: "重新生成", exact: true }).click();
            await receive;
            expect(new URL((await observe).url()).searchParams.get("wait")).toBe("change");
            expect(fixture.submitted).toMatchObject({ kind, provider, prompt: "重新生成一片春天的草地" });
            await page.getByText("resource:copied-image", { exact: true }).waitFor({ timeout: 8000 });
            expect(await page.getByLabel("当前成品提示词").textContent()).toBe("重新生成一片春天的草地");
            expect(await page.getByLabel("其他节点结果").textContent()).toBe("resource:existing-image");
        }
    } finally { await page.close(); }
}, 25000);

test("selected Lovart video model reads its own options and sends settings", async () => {
    const page = await fixture.browser.newPage();
    try {
        let videoModels = ["demo-v1","demo-v2"];
        await page.route("**/providers/lovart", route => route.fulfill({ json: {code:0, data:{available:true,connected:true, catalogReady:true,videoModels}} }));
        await page.route("**/providers/lovart/video-options?*", route => route.fulfill({ json: {code:0, data:{
            extra:[{key:"fps",label:"帧率",values:["24","30"]}], ratios:["9:16"], resolutions:["720p"], durations: new URL(route.request().url()).searchParams.get("model") === "demo-v1" ? [5,7] : [10,12],
        }} }));
        await page.goto(new URL("?external&target&kind=video", fixture.server.url).toString());
        const dialog = page.getByRole("dialog", { name: "外部渠道" });
        await dialog.getByRole("tab", { name: "Lovart", exact: true }).click();
        const model = dialog.getByRole("combobox", {name:"模型",exact:true});
        await model.selectOption("demo-v1");
        const duration = dialog.getByRole("combobox", {name:"时长（秒）"});
        await duration.selectOption("7");
        await model.selectOption("demo-v2");
        await duration.selectOption("12");
        await dialog.getByLabel("帧率").selectOption("24");
        expect(await duration.locator("option:enabled").evaluateAll(items => items.map(item => (item as HTMLOptionElement).value).filter(Boolean))).toEqual(["10", "12"]);
        await dialog.getByLabel("画幅").selectOption("9:16");
        await dialog.getByLabel("分辨率").selectOption("720p");
        videoModels = ["demo-v1"];
        await dialog.getByRole("button", {name:"检测连接"}).click();
        await model.locator("option").filter({hasText: "当前目录未返回"}).waitFor({state: "attached", timeout: 3000});
        expect(await model.inputValue()).toBe("demo-v2");
        const sent = page.waitForRequest(req => req.url().endsWith("/local-creation/jobs") && req.method() === "POST");
        await dialog.getByRole("button", {name:"提交到渠道",exact:true}).click();
        expect((await sent).postDataJSON()).toMatchObject({model:"demo-v2",modelParams:{fps:"24"},durationSeconds:12,ratio:"9:16",resolution:"720p"});
    } finally { await page.close(); }
}, 15000);

test("model settings keep supported choices and clear incompatible formats before submitting", async () => {
    const page = await fixture.browser.newPage();
    try {
        await page.route("**/providers/lovart", route => route.fulfill({ json: { code: 0, data: {
            available: true, connected: true, imageModels: ["photo", "illustration"], catalogReady: true,
        } } }));
        await page.route("**/providers/lovart/video-options?*", route => {
            const first = new URL(route.request().url()).searchParams.get("model") === "photo";
            return route.fulfill({ json: { code: 0, data: {
                ratios: ["1:1", "16:9"], resolutions: first ? ["1K","4K","8K"] : ["2K","4K"],
                defaults: { ratio: "1:1", resolution: first ? "1K" : "2K" },
                limits: { resolution: { output_format: { svg: ["1K","4K"] } } },
                extra: [
                    { key: "output_format", label: "输出格式", values: ["auto", "svg"], default: "auto" },
                    { key: "enable_grounding", label: "搜索增强", values: ["true", "false"], default: "false", hiddenWhen: { output_format: ["svg"] } },
                ],
            } } });
        });
        await page.goto(new URL("?external&target", fixture.server.url).toString());
        const dialog = page.getByRole("dialog", { name: "外部渠道" });
        await dialog.getByRole("tab", { name: "Lovart", exact: true }).click();
        const model = dialog.getByRole("combobox", { name: "模型", exact: true });
        await model.selectOption("photo");
        const ratio = dialog.getByLabel("画幅", { exact: true });
        const resolution = dialog.getByLabel("分辨率", { exact: true });
        expect(await ratio.inputValue({ timeout: 2000 })).toBe("1:1");
        expect(await resolution.inputValue()).toBe("1K");
        await ratio.selectOption("16:9");
        await resolution.selectOption("8K");
        await dialog.getByLabel("搜索增强").selectOption("true");
        await dialog.getByLabel("输出格式").selectOption("svg");
        expect(await dialog.getByLabel("搜索增强").count()).toBe(0);
        expect(await resolution.locator('option[value="8K"]:enabled').count()).toBe(0);
        expect(await resolution.inputValue()).toBe("1K");
        await resolution.selectOption("4K");
        await model.selectOption("illustration");
        await resolution.locator('option[value="2K"]').waitFor({state: "attached", timeout: 2000});
        expect(await ratio.inputValue()).toBe("16:9");
        expect(await resolution.inputValue()).toBe("4K");
        await dialog.getByLabel("渠道提示词").fill("海湾日落");
        const sent = page.waitForRequest(req => req.url().endsWith("/local-creation/jobs") && req.method() === "POST");
        await dialog.getByRole("button",{name:"提交到渠道",exact:true}).click();
        const body = (await sent).postDataJSON();
        expect(body).toMatchObject({model: "illustration",ratio: "16:9",resolution: "4K"});
        expect(body.modelParams?.enable_grounding).toBeUndefined();
    } finally {await page.close();}
},15000);

test("Lovart image separates exact dimensions from aspect ratio and never posts both", async () => {
    const page = await fixture.browser.newPage();
    try {
        await page.route("**/local-creation/providers/lovart**", route => {
            const data = route.request().url().includes("video-options")
                ? { ratios: ["16:9", "1:1"], extra: [{ key: "size", label: "尺寸", values: ["2048*2048", "2560*1440"] }] }
                : { available: true, connected: true, imageModels: ["illustration"] };
            return route.fulfill({ json: { code: 0, data } });
        });
        await page.goto(new URL("?external&target", fixture.server.url).toString());
        const dialog = page.getByRole("dialog", { name: "外部渠道" });
        await dialog.getByRole("tab", { name: "Lovart", exact: true }).click();
        await dialog.getByRole("combobox", { name: "模型", exact: true }).selectOption("illustration");
        const ratio = dialog.getByLabel("画幅", { exact: true });
        const size = dialog.getByLabel("尺寸", { exact: true });
        await ratio.selectOption("16:9");
        await size.selectOption("2048*2048");
        expect(await ratio.inputValue()).toBe("");
        expect(await ratio.locator("option:checked").innerText()).toContain("1:1");
        await ratio.selectOption("16:9");
        expect(await size.inputValue()).toBe("");
        await size.selectOption("2560*1440");
        await dialog.getByLabel("渠道提示词").fill("横向风景");
        const sent = page.waitForRequest(req => req.url().endsWith("/local-creation/jobs") && req.method() === "POST");
        await dialog.getByRole("button", { name: "提交到渠道", exact: true }).click();
        const body = (await sent).postDataJSON();
        expect(body.modelParams).toEqual({ size: "2560*1440" });
        expect(body.ratio).toBeUndefined();
    } finally { await page.close(); }
}, 15000);

test("LibTV audio submit validates speech ranges and sends real model keys without forcing an unsupported voice", async () => {
    const page = await fixture.browser.newPage();
    try {
        let connected = false;
        await page.route("**/local-creation/providers/libtv**", route => {
            const data = route.request().url().includes("video-options") ? {
                voiceInput: false, extra: [
                    { key: "speed", label: "语速", default: "1", values: [], range: { min: 0.5, max: 2, step: 0.1 } },
                    { key: "expression", label: "情感", values: ["calm", "happy"] },
                ],
            } : { available: true, connected, audioConnected: connected, audioModels: ["speaker"], audioTools: { speaker: ["speech"] } };
            return route.fulfill({ json: { code: 0, data } });
        });
        await page.goto(new URL("?external", fixture.server.url).toString());
        const dialog = page.getByRole("dialog", { name: "外部渠道" });
        await dialog.getByRole("tab", { name: "LibTV", exact: true }).click();
        await dialog.getByRole("combobox", { name: "结果类型" }).selectOption("audio");
        const modelMenu = dialog.getByRole("combobox", { name: "模型", exact: true });
        await modelMenu.waitFor({ timeout: 3000 });
        expect(await modelMenu.isDisabled()).toBe(true);
        connected = true;
        await dialog.getByRole("button", { name: /检测连接/ }).click();
        await modelMenu.and(dialog.locator(":enabled")).waitFor({ timeout: 3000 });
        await dialog.getByText(/无法估算/).waitFor({ timeout: 3000 });
        expect(await modelMenu.isEnabled()).toBe(true);
        await dialog.getByLabel("渠道提示词").fill("一路顺风");
        const speed = dialog.getByLabel("语速", { exact: true });
        expect(await speed.inputValue({ timeout: 3000 })).toBe("1");
        expect(await dialog.getByLabel("LibTV 音色 ID").count()).toBe(0);
        await speed.fill("2.1");
        const submit = dialog.getByRole("button", { name: "提交到渠道", exact: true });
        expect(await submit.isDisabled()).toBe(true);
        await speed.fill(".5");
        await dialog.getByLabel("情感").selectOption("happy");
        const sent = page.waitForRequest(req => req.url().endsWith("/local-creation/jobs") && req.method() === "POST");
        await submit.click();
        expect((await sent).postDataJSON()).toMatchObject({ kind: "audio", model: "speaker", modelParams: { speed: "0.5", expression: "happy" } });
    } finally { await page.close(); }
}, 15000);
