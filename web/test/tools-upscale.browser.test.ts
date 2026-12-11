import { expect, test } from "bun:test";
import { chromium } from "playwright";

test("standalone video upscale confirms the quote and recovers an uncertain submission after refresh", async () => {
    const build = await Bun.build({
        entrypoints: [import.meta.dir + "/fixtures/tools-upscale-harness.tsx"],
        target: "browser",
        define: { "import.meta.env": "{}", "process.env.NODE_ENV": '"production"' },
        plugins: [{ name: "source-alias", setup(builder) {
            builder.onResolve({ filter: /^@\// }, args => ({ path: Bun.resolveSync("../src/" + args.path.slice(2), import.meta.dir) }));
        } }],
    });
    const script = await build.outputs[0].text();
    const creates: Array<Record<string, unknown>> = [];
    const originalTask = {
        id: "original-task", type: "canvas_video", operation: "media.upscale.topaz", status: "succeeded",
        prompt: "AI 超分", attempts: 1, createdAt: "2026-12-10T00:00:00Z", updatedAt: "2026-12-10T00:00:00Z",
        outputs: [{ mediaType: "video", resourceId: "upscaled-output", outputIndex: 0 }],
        outcome: { phase: "ready", regenerate: "allowed", reason: "result_ready" },
    };
    let allowReceipt = false;
    const lookupQueries: string[] = [];
    const server = Bun.serve({ port: 0, async fetch(request) {
        const url = new URL(request.url);
        if (url.pathname === "/harness.js") return new Response(script, { headers: { "Content-Type": "text/javascript" } });
        if (url.pathname === "/api/media-upscale/capabilities") return Response.json({ code: 0, data: { modes: [{ mediaType: "video", mode: "precision", modelOptions: [{ id: "video-upscale", label: "视频增强" }], scales: [2, 4], outputFormats: [] }], cloudProcessing: true } });
        if (url.pathname === "/api/media-upscale/estimate") return Response.json({ code: 0, data: { mediaType: "video", output: { width: 200, height: 200 }, currency: "CNY", reservation: 1.25, generationSubmitted: false, cloudProcessing: true } });
        if (url.pathname === "/api/media-upscale/tasks") {
            creates.push(await request.json() as Record<string, unknown>);
            return Response.json({ code: 503, msg: "连接中断" }, { status: 503 });
        }
        if (url.pathname.startsWith("/api/tasks/by-operation/")) {
            lookupQueries.push(url.search);
            if (allowReceipt && url.pathname.endsWith(encodeURIComponent(String(creates[0]?.clientOperationId)))) return Response.json({ code: 0, data: originalTask });
            return Response.json({ code: 404, msg: "原任务暂不可见" }, { status: 404 });
        }
        if (url.pathname === "/api/tasks/original-task") return Response.json({ code: 0, data: originalTask });
        if (url.pathname === "/api/resources/upscaled-output/file") return new Response("video", { headers: { "Content-Type": "video/mp4" } });
        if (url.pathname.startsWith("/api/")) return Response.json({ code: 0, data: [] });
        return new Response('<div id="root"></div><script type="module" src="/harness.js"></script>', { headers: { "Content-Type": "text/html" } });
    } });
    try {
        const browser = await chromium.launch({ headless: true });
        try {
            const page = await browser.newPage();
            page.setDefaultTimeout(5_000);
            await page.goto(server.url.toString());
            await page.getByRole("button", { name: "获取费用", exact: true }).click();
            await page.getByText("先扣 ¥1.25", { exact: true }).waitFor();
            expect(creates).toHaveLength(0);
            await page.getByRole("button", { name: "确认超分", exact: true }).click();
            await page.getByText("原任务回执暂未查到，请稍后查询。", { exact: true }).waitFor();
            expect(creates).toHaveLength(1);
            expect(creates[0]).toMatchObject({ resourceId: "owned-source", model: "video-upscale", scale: 2 });
            expect(creates[0]).not.toHaveProperty("nodeId");
            expect(creates[0]).not.toHaveProperty("projectId");

            allowReceipt = true;
            await page.reload();
            await page.getByRole("button", { name: "取回原任务", exact: true }).click();
            await page.getByText("upscaled-output", { exact: true }).waitFor();
            expect(lookupQueries).toEqual(["?projectId=", "?projectId="]);
            expect(creates).toHaveLength(1);
        } finally { await browser.close(); }
    } finally { server.stop(true); }
}, 25_000);
