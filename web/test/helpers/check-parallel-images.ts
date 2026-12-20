import { expect } from "bun:test";
import type { Browser } from "playwright";

// Keep the first POST and the second download open separately. Launching
// another request after the first result (or simply animating two cats)
// cannot satisfy these barriers.
export async function checkParallelImages(browser: Browser, url: URL, mode: "out-of-order" | "together") {
    const page = await browser.newPage({ viewport: { width: 1120, height: 780 } });
    page.setDefaultTimeout(6000);
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    const first = Promise.withResolvers<void>(), releaseDownloads = Promise.withResolvers<void>();
    const model = "图片美学模型 V8.2";
    const together = mode === "together";
    const prompts = ["草穗微距", "银车远景", "草原晨雾", "车窗倒影"].slice(0, together ? 2 : 4);
    const nodeIds = prompts.map((_, i) => "frame" + (i + 1));
    const sent: { id: string; prompt: string }[] = [];
    const history: object[] = [];
    try {
        await page.route("**/api/**", async route => {
            const request = route.request(), path = new URL(request.url()).pathname;
            const ok = (data: object) => route.fulfill({ json: { code: 0, data } });
            if (path.endsWith("/assistant/history")) return ok({ sessionId: "s1", turns: history, active: null });
            if (path.endsWith("/assistant/chat")) {
                const body = request.postDataJSON();
                const session = { sessionId: "s1", turnId: "approved" };
                const turn = { ...session, userText: body.message, agentMode: "super", selectedNodeIds: [], permissionMode: "canvas",
                    nativeMedia: body.generationPreferences, nativeExecution: { kind: "image", nodeIds, prompts },
                    ...(!together && { creativeReview: { phase: "images", sourceTurnId: "approved-prompts" } }),
                    change: { revisionBefore: 3, revisionAfter: 4, createdNodeIds: nodeIds, createdEdgeIds: [], updatedNodeIds: together ? [] : ["script"] },
                    reply: "正在制作首帧。", proposals: [], toolCalls: [], createdAt: "2026-12-19", cancelled: false, error: null };
                history.push(turn);
                return route.fulfill({ contentType: "application/x-ndjson",
                    body: JSON.stringify({ type: "session", ...session }) + "\n" + JSON.stringify({ type: "turn_end", ...turn }) + "\n" });
            }
            if (path.endsWith("/providers/pippit")) return ok({ connected: true, available: true, catalogReady: true, imageModels: [model] });
            if (path.endsWith("/pippit/credit-estimate")) return ok({});
            if (path.endsWith("/jobs") && request.method() === "POST") {
                const job = request.postDataJSON();
                sent.push(job);
                if (!together && job.prompt === prompts[0]) await first.promise;
                return ok({ id: job.id, provider: "pippit", kind: "image", state: "running" });
            }
            const job = sent.find(s => path.endsWith("/jobs/" + s.id));
            if (job) {
                const index = prompts.indexOf(job.prompt);
                if (index === 2) await releaseDownloads.promise;
                return ok({ id: job.id, provider: "pippit", kind: "image", ...(index === 2
                    ? { state: "failed", detail: "渠道未生成第三张" } : { state: "completed", resourceId: "result" + (index + 1) }) });
            }
            if (path.startsWith("/api/resources/result") && !path.endsWith("/file")) {
                const id = path.split("/").at(-1);
                if (together || id !== "result1") await releaseDownloads.promise;
                return ok({ resource: { id, kind: "image", status: "ready", mimeType: "image/png", width: 1024, height: 576, size: 512 } });
            }
            return route.continue();
        });
        const loaded = page.waitForResponse(r => r.url().includes("/providers/pippit/video-options"));
        await page.goto(new URL("?aesthetic&directImage", url).href);
        await (await loaded).finished();
        const editor = page.getByRole("textbox", { name: "给助手的消息" });
        const downloads = (together ? [1, 2] : [2, 4]).map(id => page.waitForRequest("**/api/resources/result" + id));
        await editor.fill(together ? "并发生成两张图片\n1. 草穗微距\n2. 银车远景" : "四镜提示词已确认，生成四张首帧");
        await editor.press("Enter");
        await Promise.all(downloads);
        expect(sent.map(j => j.prompt).sort()).toEqual([...prompts].sort());
        for (const item of sent) expect(item).toMatchObject({ provider: "pippit", ratio: "16:9", resolution: "1K", model });
        const worker = page.locator(".canvas-crew-rows").filter({ hasText: "美术猫" });
        await worker.filter({ hasText: together ? "2 项进行中 · 完成 0/2" : "4 项进行中 · 完成 0/4" }).waitFor();
        const cats = page.locator('.canvas-crew-anchor[data-role="visual"]:not([hidden])');
        expect(await cats.evaluateAll(items => items.map(el => [el.getAttribute("data-node"), el.getAttribute("data-state")]))).toEqual([
            ["frame1", together ? "waiting" : "working"], ["frame2", "waiting"],
            ...(!together ? [["frame3", "waiting"], ["frame4", "waiting"]] : []),
        ]);
        if (!together) await page.getByText("切换面板").click();
        releaseDownloads.resolve();
        await page.getByTestId("frame2").filter({ hasText: "resource:result2" }).waitFor();
        if (!together) {
            await page.locator('[data-testid=frame3][data-state=failed]').waitFor({ state: "attached" });
            await page.getByTestId("frame4").filter({ hasText: "resource:result4" }).waitFor();
            expect(await page.getByTestId("frame1").textContent()).toBe("");
            await page.getByText("切换面板").click();
            await worker.filter({ hasText: "完成 2/4" }).waitFor();
            first.resolve();
        }
        await page.getByTestId("frame1").filter({ hasText: "resource:result1" }).waitFor();
        expect(await page.getByTestId("frame2").textContent()).toBe("resource:result2");
        await cats.first().waitFor({ state: "detached" });
        if (!together) {
            expect(await page.getByTestId("frame3").textContent()).toBe("");
            expect(await page.getByTestId("frame3").getAttribute("data-state")).toBe("failed");
        }
        expect(sent.map(j => j.prompt).sort()).toEqual([...prompts].sort());
        expect(new Set(sent.map(j => j.id)).size).toBe(prompts.length);
        const verdict = "图 1 草穗清晰。图 2 汽车占比过大。";
        if (together) history.push({ sessionId: "s1", turnId: "inspection", continuationId: "inspection-receipt",
            agentMode: "super", permissionMode: "read-only", nativeImageReview: true, selectedNodeIds: nodeIds,
            userText: "后台图片复核指令", reply: verdict, createdAt: "2026-12-19", toolCalls: [], proposals: [], cancelled: false });
        await page.reload();
        if (together) {
            await page.getByText(verdict).waitFor();
            expect(await page.getByText("后台图片复核指令").count()).toBe(0);
        } else await page.getByRole("button", { name: "生成图片", exact: true }).first().waitFor();
        expect(sent).toHaveLength(prompts.length);
        expect(errors).toEqual([]);
    } finally {
        first.resolve(); releaseDownloads.resolve();
        await page.close();
    }
}
