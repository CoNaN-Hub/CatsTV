// Real React/Chrome interactions against mock local APIs; no paid model calls.
import { createServer } from "vite";
import { chromium } from "playwright";
import assert from "node:assert/strict";

const server = await createServer({ server: { host: "127.0.0.1", port: 0 }, plugins: [{
    name: "transcription-test-page",
    configureServer(server) {
        server.middlewares.use("/__transcription_test", async (_req, res) => {
            const html = await server.transformIndexHtml("/__transcription_test", '<html><body><div id="root"></div><script type="module" src="/test/fixtures/canvas-transcription-runtime.tsx"></script></body></html>');
            res.setHeader("Content-Type", "text/html"); res.end(html);
        });
    },
}] });
let browser;
try {
    await server.listen();
    const address = server.httpServer.address();
    browser = await chromium.launch({ channel: "chrome", headless: true });
    const page = await browser.newPage();
    const errors = [];
    page.on("pageerror", error => { errors.push(error.message); console.error("Browser error:", error.message); });
    page.on("requestfailed", request => console.error("Failed request:", request.url(), request.failure()?.errorText));
    const submissions = [];
    let configured = [];
    let holdResult = false;
    const result = { segments: [{ startMs: 250, endMs: 1750, text: "你好，自动字幕" }], language: "zh" };
    await page.route("**/api/**", async route => {
        const path = new URL(route.request().url()).pathname;
        if (!path.startsWith("/api/")) return route.continue();
        const envelope = data => route.fulfill({ json: { code: 0, data, msg: "ok" } });
        if (path === "/api/assistant/ui-session") return envelope({ token: "fixture", expiresAt: new Date(Date.now() + 60_000).toISOString() });
        if (path === "/api/assistant/local-creation/transcription-tools") return envelope({ configured });
        if (path === "/api/catstv/connection/models") { await new Promise(resolve => setTimeout(resolve, 4500)); return envelope({ models: [
            { id: "hy-asr-3.0-preview", supportedEndpointTypes: ["audio.transcriptions"] },
            { id: "minimax-speech-2.8-hd", supportedEndpointTypes: ["audio.speech"] },
        ] }); }
        if (path === "/api/timeline/transcriptions") {
            await new Promise(resolve => setTimeout(resolve, 4500));
            submissions.push(route.request().postDataJSON());
            return envelope({ id: "transcription-fixture", status: "succeeded", resultJson: JSON.stringify(result) });
        }
        if (path === "/api/tasks/transcription-fixture") return envelope({ id: "transcription-fixture", status: holdResult ? "running" : "succeeded", stage: "正在转写", resultJson: JSON.stringify(result) });
        return route.fulfill({ status: 500, json: { code: 500, msg: `Unexpected test route ${path}` } });
    });
    await page.goto(`http://127.0.0.1:${address.port}/__transcription_test`);
    const openSubtitles = async () => {
        await page.getByRole("toolbar", { name: "节点快捷工具" }).getByRole("button", { name: "更多操作" }).click();
        await page.getByRole("menuitem", { name: "字幕", exact: true }).click();
    };
    await openSubtitles();
    assert.equal(await page.getByTestId("selected-node").textContent(), "video-fixture");
    await page.getByTestId("toolbar-container").evaluate(element => { element.style.width = "380px"; });
    await openSubtitles();
    const start = page.getByRole("button", { name: "自动转写字幕" });
    const picker = page.getByRole("button", { name: "转写模型", exact: true });
    await page.getByText(/未配置本地 Whisper/).waitFor();
    assert.equal(await start.isEnabled(), false);
    assert.equal(await picker.isEnabled(), false);
    await page.getByRole("button", { name: "刷新转写模型" }).click();
    await page.getByText(/请选择云端转写模型/).waitFor();
    assert.equal(await start.isEnabled(), false);
    assert.equal(submissions.length, 0);
    await picker.click();
    await page.getByRole("option", { name: "hy-asr-3.0-preview" }).click();
    assert.equal(await page.getByText("minimax-speech-2.8-hd", { exact: true }).count(), 0);
    await page.getByRole("button", { name: "自动转写字幕" }).click();
    try { await page.getByText("已识别 1 条字幕，可编辑后保存或导出 SRT", { exact: true }).waitFor(); }
    catch (error) { console.error("Rendered state:", await page.locator("body").innerText(), "Submissions:", submissions); throw error; }
    const entries = JSON.parse(await page.getByTestId("subtitles").textContent());
    assert.deepEqual(entries, [{ startMs: 250, endMs: 1750, text: "你好，自动字幕", index: 1 }]);
    assert.equal(submissions.length, 1);
    assert.equal(submissions[0].model, "hy-asr-3.0-preview");
    assert.equal(submissions[0].resourceId, "resource-fixture");
    assert.equal(submissions[0].projectId, "project-fixture");
    assert.ok(submissions[0].clientOperationId);
    holdResult = true;
    await page.getByRole("button", { name: "自动转写字幕" }).click();
    await page.getByRole("status").filter({ hasText: "正在转写" }).waitFor();
    await page.getByText("关闭窗口后，转写任务仍会继续，可在任务中心查看。", { exact: true }).waitFor();
    await page.getByRole("button", { name: "关闭测试窗口" }).click();
    await page.waitForFunction(() => document.querySelector('[data-testid="running"]')?.textContent === "false");
    result.segments[0].text = "关闭后不能写入";
    holdResult = false;
    configured = ["small"];
    await page.getByRole("button", { name: "重新打开" }).click();
    assert.equal(await start.isEnabled(), false);
    await page.getByRole("button", { name: "刷新转写模型" }).click();
    await picker.filter({ hasText: "Whisper small" }).waitFor();
    await page.waitForFunction(() => !document.querySelector('[aria-label="转写模型"]')?.disabled);
    assert.equal(await page.getByRole("button", { name: "自动转写字幕" }).isEnabled(), true);
    assert.deepEqual(JSON.parse(await page.getByTestId("subtitles").textContent()), entries);
    await page.getByRole("button", { name: "关闭测试窗口" }).click();
    await page.getByRole("button", { name: "切换音视频素材" }).click();
    await openSubtitles();
    assert.equal(await page.getByTestId("selected-node").textContent(), "audio-fixture");
    await picker.filter({ hasText: "Whisper small" }).waitFor();
    await start.click();
    await page.getByText("已识别 1 条字幕，可编辑后保存或导出 SRT", { exact: true }).waitFor();
    assert.equal(submissions.at(-1).localModel, "small");
    assert.equal(submissions.at(-1).model, undefined);
    assert.equal(await page.getByRole("button", { name: "自动转写字幕" }).isVisible(), true);
    assert.deepEqual(errors, []);
    console.log("PASS: real video/audio CanvasNodeToolbar subtitle button clicks, cloud catalog selection, task submission, timed subtitle attachment, close/reopen; no paid requests");
} finally {
    await browser?.close();
    await server.close();
}
