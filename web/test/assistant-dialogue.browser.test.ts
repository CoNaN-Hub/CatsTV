import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { chromium, type Browser } from "playwright";
import { buildAssistantBrowserHarness } from "./helpers/build-assistant-browser-harness";

let browser: Browser;
let server: ReturnType<typeof Bun.serve>;
let requests: { message: string; sessionId: string; selectedNodeIds: string[]; attachments?: { resourceId: string; name: string }[] }[];
let turns: Record<string, unknown>[];
let releaseClarification: (() => void) | undefined;
let releaseDispatch: (() => void) | undefined;
let releaseTool: (() => void) | undefined;

const clarification = { questions: [
    { question: "方案形式", options: [{ label: "两个独立创意", desc: "各有开头和结尾" }, { label: "同一故事的两版" }], allowCustom: false },
    { question: "参考设定", options: [{ label: "晴天" }, { label: "雨天" }], allowCustom: true },
    { question: "时长", options: [{ label: "30 秒" }, { label: "60 秒" }], allowCustom: false },
] };
const reasoning = [{ id: "readable", text: "先对齐接下来要交付的内容。", status: "streaming" }];
const redactedReasoning = { id: "redacted", text: "OPAQUE_PRIVATE_VALUE", status: "redacted" };
const referenceImage = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X4ioAAAAASUVORK5CYII=", "base64");

function agentStream(request: typeof requests[number]) {
    const clarify = !request.message.startsWith("【澄清答复】");
    const currentTurns = turns;
    const encoder = new TextEncoder();
    return new Response(new ReadableStream({
        async start(controller) {
            const line = (payload: unknown) => controller.enqueue(encoder.encode(JSON.stringify(payload) + "\n"));
            const turnId = clarify ? "private-clarify-turn" : "dispatch-turn";
            line({ type: "session", sessionId: "live-dialogue", turnId });
            if (!clarify) {
                line({ type: "lifecycle", phase: "model", stage: "started" });
                line({ type: "lifecycle", phase: "model", stage: "reasoning" });
                line({ type: "progress", progress: { updatedAt: Date.now(), note: "我先核对两个创意的设定。", steps: [
                    { phase: "model", stage: "started", elapsedMs: 0 }, { phase: "model", stage: "reasoning", elapsedMs: 1 }] } });
                line({ type: "reasoning_snapshot", segments: [...reasoning, redactedReasoning] });
                await new Promise<void>(resolve => { releaseTool = resolve; });
                line({ type: "lifecycle", phase: "tool", toolName: "canvas_get", args: { private: "OPAQUE_PRIVATE_VALUE" } });
                line({ type: "lifecycle", phase: "tool_end", toolName: "canvas_get", success: true });
                line({ type: "text_snapshot", text: "我先把两份创意分开写，写好后会各放一张卡。" });
                await new Promise<void>(resolve => { releaseDispatch = resolve; });
            }
            const end = {
                type: "turn_end", turnId, sessionId: "live-dialogue", agentMode: "super",
                metrics: { totalMs: clarify ? 400 : 65000, firstTokenMs: null, modelStages: clarify ? [] :
                    [{ stage: "started", elapsedMs: 0 }, { stage: "reasoning", elapsedMs: 1200 }, { stage: "output", elapsedMs: 58200 }] },
                reply: clarify ? "我先确认几个细节。" : "我先把两份创意分开写，写好后会各放一张卡。",
                ...(clarify ? { clarification } : { goalProjectId: "race-goal", dispatchOpening: "我先把工作安排起来。", reasoning: [...reasoning.map(item => ({ ...item, status: "done" })), redactedReasoning] }),
                toolCalls: [], error: null, cancelled: false,
            };
            if (clarify) {
                const observed = new Promise<void>(resolve => { releaseClarification = resolve; });
                line(end);
                await observed;
            } else {
                line(end);
            }
            currentTurns.push({ ...end, userText: request.message, selectedNodeIds: request.selectedNodeIds, createdAt: new Date().toISOString() });
            if (!clarify) currentTurns.push({
                turnId: "delivery-turn", goalSummaryId: "race-summary", agentMode: "super", userText: "", selectedNodeIds: [],
                reply: "夜赛分镜已放在画布上。", toolCalls: [], change: null, proposals: [], scriptProposals: [], error: null, cancelled: false,
                createdAt: new Date().toISOString(), nextStep: "接下来可以为最后的超车镜头补一个声音节拍。",
                deliveredNodes: [
                    { nodeId: "delivered-race-card", title: "夜赛分镜", kind: "text", snippet: "雨幕压低了视野，镜头贴近轮胎。" },
                    { nodeId: "missing-card", title: "已经删除的卡", kind: "text", snippet: "不存在" },
                ],
            });
            controller.close();
        },
    }), { headers: { "content-type": "application/x-ndjson" } });
}

beforeAll(async () => {
    const build = await buildAssistantBrowserHarness(`${import.meta.dir}/fixtures/assistant-dialogue-harness.tsx`);
    if (!build.success) throw new Error(build.logs.join("\n"));
    const files = new Map(build.outputs.map(file => [file.path.split("/").at(-1), file]));
    const ok = (data: unknown) => Response.json({ code: 0, data });
    server = Bun.serve({
        port: 0,
        async fetch(req) {
            const pathname = new URL(req.url).pathname;
            const file = files.get(pathname.slice(1));
            if (file) return new Response(file, { headers: { "content-type": file.type } });
            if (pathname.endsWith("/assistant/ui-session")) return ok({ token: "synthetic-only", expiresAt: new Date(Date.now() + 1_800_000).toISOString() });
            if (pathname.endsWith("/assistant/status")) return ok({ available: true });
            if (pathname.endsWith("/assistant/sessions")) return ok({ currentSessionId: "live-dialogue", sessions: [] });
            if (pathname.endsWith("/assistant/history")) return ok({ sessionId: "live-dialogue", turns, active: null });
            if (pathname.endsWith("/assistant/chat")) {
                const request = await req.json() as typeof requests[number];
                requests.push(request);
                return agentStream(request);
            }
            if (pathname === "/api/resources" && req.method === "POST") {
                const file = (await req.formData()).get("file") as File;
                return ok({ resource: { id: "ref-image", kind: "image", status: "ready", mimeType: file.type, size: file.size } });
            }
            if (pathname === "/api/resources/ref-image/file") return new Response(referenceImage, { headers: { "content-type": "image/png" } });
            if (pathname.startsWith("/api/assets/") && req.method === "PUT") {
                const { asset } = await req.json() as { asset: { id: string } };
                return ok({ asset });
            }
            if (pathname.startsWith("/api/")) return ok({});
            const js = [...files.keys()].find(name => name?.endsWith(".js"));
            const css = [...files.keys()].find(name => name?.endsWith(".css"));
            return new Response(`<html><link rel="stylesheet" href="/${css}"><div id="root"></div><script type="module" src="/${js}"></script></html>`, { headers: { "content-type": "text/html" } });
        },
    });
    const executablePath = [process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"]
        .find((candidate): candidate is string => Boolean(candidate && existsSync(candidate)));
    browser = await chromium.launch({ executablePath, headless: true });
}, 30_000);

beforeEach(() => { requests = []; turns = []; });

test("长任务优先回看真实回执和异常，能切换逐步记录并保留准确的计时", async () => {
    const page = await browser.newPage({ viewport: { width: 362, height: 700 } });
    page.setDefaultTimeout(4000);
    const activitySteps = [
        { phase: "model", stage: "started", elapsedMs: 0 },
        { phase: "model", stage: "reasoning", elapsedMs: 4000 },
        { phase: "model", stage: "output", elapsedMs: 8000 },
        { phase: "tool", toolName: "plan_update", elapsedMs: 9000 },
        { phase: "tool_end", toolName: "plan_update", success: true, elapsedMs: 10500 },
        { phase: "model", stage: "started", elapsedMs: 12100 },
        { phase: "model", stage: "reasoning", elapsedMs: 17000 },
        { phase: "tool", toolName: "canvas_get", elapsedMs: 18000 },
        { phase: "tool_end", toolName: "canvas_get", success: false, elapsedMs: 19000 },
        { phase: "model", stage: "retrying", elapsedMs: 20000 },
        { phase: "tool", toolName: "canvas_get", elapsedMs: 37000 },
        { phase: "tool_end", toolName: "canvas_get", success: true, elapsedMs: 38500 },
        { phase: "model", stage: "started", elapsedMs: 39000 },
        { phase: "model", stage: "output", elapsedMs: 51000 },
    ];
    turns.push({ turnId: "record", sessionId: "live-dialogue", agentMode: "super", createdAt: new Date().toISOString(),
        userText: "读回脚本", reply: "三个镜头，合计 30 秒。", toolCalls: [], proposals: [], error: null, cancelled: false,
        selectedNodeIds: [], metrics: { totalMs: 53000, firstTokenMs: null, activitySteps } });
    try {
        await page.goto(server.url.toString());
        await page.getByRole("button", { name: /本轮处理结束/ }).click();
        const log = page.getByRole("list", { name: "处理记录" });
        const summary = await log.innerText();
        expect(summary).toContain("已更新制作计划");
        expect(summary).toContain("操作未成功");
        expect(summary).toContain("重试");
        expect(summary).toContain("已读取画布");
        expect(summary).not.toContain("模型已开始处理");
        expect(summary).toContain("0:38");
        await page.getByRole("button", { name: /查看逐步记录/ }).click();
        expect(await log.getByRole("listitem").count()).toBe(activitySteps.length);
        expect(await log.innerText()).toContain("模型已开始处理");
        expect(await log.innerText()).toContain("12 秒");
        await page.getByRole("button", { name: "只看关键操作" }).click();
        expect(await log.innerText()).toBe(summary);
        expect(await log.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
        expect(requests).toHaveLength(0);
    } finally {
        await page.close();
    }
}, 18000);

test("重开后持续静默会探测连接，恢复新进展后关闭提示，失败回执停下动效且不重发", async () => {
    const page = await browser.newPage({ viewport: { width: 362, height: 700 } });
    page.setDefaultTimeout(6500);
    const created = Date.now() - 42000;
    const turn = { turnId: "observe", agentMode: "super", sessionId: "live-dialogue", userText: "核对分镜时长",
        selectedNodeIds: [], createdAt: new Date(created).toISOString() };
    let stage = "quiet";
    let statusReads = 0;
    await page.route("**/assistant/status*", route => {
        statusReads++;
        return route.fulfill({ json: { code: 0, data: { available: true } } });
    });
    await page.route("**/assistant/history*", route => {
        const quiet = stage === "quiet";
        const progress = { updatedAt: quiet ? created + 3000 : Date.now(), steps: [
            { phase: "model", stage: "reasoning", elapsedMs: 500 },
            ...(quiet ? [] : [{ phase: "tool", toolName: "canvas_get", elapsedMs: 42000 }])] };
        const data = stage === "failed" ? { active: null, turns: [
            { ...turn, metrics: { totalMs: 49000, firstTokenMs: null, activitySteps: progress.steps },
                reply: "", error: "upstream", errorReason: "turn_timeout", cancelled: false, toolCalls: [], proposals: [] }] } :
            { active: { ...turn, status: "running", progress }, turns: [] };
        return route.fulfill({ json: { code: 0, data: { sessionId: "live-dialogue", ...data } } });
    });
    try {
        await page.goto(server.url.toString());
        const status = page.getByTestId("assistant-activity");
        await status.getByText(/未收到新进展.*助手服务可连接/).waitFor();
        expect(statusReads).toBeGreaterThan(0);
        expect(await status.getAttribute("data-state")).toBe("waiting");
        await status.getByRole("button", { name: "继续等待" }).click();
        expect(requests).toHaveLength(0);
        stage = "tool";
        await status.getByText("正在读取画布", { exact: true }).waitFor();
        expect(await status.getAttribute("data-state")).toBe("working");
        expect(await status.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
        expect(await status.innerText()).not.toContain("未收到新进展");
        stage = "failed";
        await status.getByText("本轮未完成", { exact: true }).waitFor();
        expect(await status.locator(".assistant-dot-matrix").count()).toBe(0);
        expect(await status.getAttribute("data-state")).toBe("attention");
        expect(requests).toHaveLength(0);
    } finally {
        await page.close();
    }
}, 24000);

afterAll(async () => {
    releaseClarification?.();
    releaseDispatch?.();
    try {
        await browser?.close();
    } finally {
        server?.stop(true);
    }
}, 20_000);

test("澄清从实时回执进入对话并按同一会话发送，交付只定位真实节点", async () => {
    const page = await browser.newPage();
    page.setDefaultTimeout(4000);
    try {
        await page.goto(server.url.toString());
        await page.getByRole("button", { name: "发送测试需求" }).click();
        const question = page.getByRole("heading", { name: "方案形式" });
        await question.waitFor({ timeout: 4000 });
        expect(turns).toHaveLength(0);
        releaseClarification?.();
        releaseClarification = undefined;
        const option = page.getByRole("button", { name: /两个独立创意/ });
        await page.waitForFunction(() => [...document.querySelectorAll("button")].some(button => button.textContent?.includes("两个独立创意") && !button.disabled));
        await question.focus();
        await question.press("1");
        expect(await option.getAttribute("aria-pressed")).toBe("true");
        await page.getByRole("button", { name: "下一题" }).click();
        await page.getByRole("button", { name: "上一题" }).click();
        expect(await option.getAttribute("aria-pressed")).toBe("true");
        await page.getByRole("button", { name: "下一题" }).click();
        await page.getByRole("button", { name: /其他/ }).click();
        const custom = page.getByRole("textbox", { name: "自定义答复" });
        expect(await custom.evaluate(element => element === document.activeElement)).toBe(true);
        await page.keyboard.type("3 @");
        await page.getByText("夜赛设定", { exact: true }).first().waitFor();
        await page.keyboard.press("ArrowDown");
        await page.keyboard.press("Enter");
        await custom.evaluate((element, bytes) => {
            const transfer = new DataTransfer();
            transfer.items.add(new File([new Uint8Array(bytes)], "night-race.png", { type: "image/png" }));
            element.dispatchEvent(new DragEvent("drop", { bubbles: true, dataTransfer: transfer }));
        }, [...referenceImage]);
        await page.getByRole("button", { name: "移除 night-race.png" }).waitFor();
        await page.getByRole("button", { name: "下一题" }).click();
        await page.getByRole("button", { name: "跳过" }).click();
        const submit = page.getByRole("button", { name: "提交", exact: true });
        await submit.evaluate((element: HTMLButtonElement) => { element.click(); element.click(); });

        await page.getByTestId("assistant-reasoning").waitFor();
        expect(requests).toHaveLength(2);
        expect(requests[1].sessionId).toBe("live-dialogue");
        expect(requests[1].selectedNodeIds).toEqual(["private-node-ref"]);
        expect(requests[1].attachments).toEqual([expect.objectContaining({ resourceId: "ref-image", name: "night-race.png" })]);
        expect(requests[1].message.startsWith("【澄清答复】")).toBe(true);
        expect(JSON.parse(requests[1].message.slice("【澄清答复】".length))).toEqual({
            sourceTurnId: "private-clarify-turn",
            answers: [
                { question: "方案形式", answer: "两个独立创意" },
                { question: "参考设定", answer: "3 @[node:private-node-ref]", nodeIds: ["private-node-ref"] },
                { question: "时长", skipped: true },
            ],
        });
        const echo = page.locator(".canvas-assistant-user").last();
        expect(await echo.innerText()).toContain("3 @夜赛设定");
        expect(await echo.innerText()).not.toMatch(/private-node-ref|private-clarify-turn|【澄清答复】/);
        expect(await submit.count()).toBe(0);

        const disclosure = page.getByTestId("assistant-reasoning").getByRole("button");
        await page.getByText("我先核对两个创意的设定。", { exact: true }).waitFor({ timeout: 2500 });
        const dots = page.locator(".assistant-dot-matrix i");
        expect(await dots.count()).toBe(25);
        expect(await dots.first().evaluate(node => getComputedStyle(node).animationName)).not.toBe("none");
        await page.emulateMedia({ reducedMotion: "reduce" });
        expect(await dots.first().evaluate(node => getComputedStyle(node).animationName)).toBe("none");
        await page.emulateMedia({ reducedMotion: "no-preference" });
        expect(await disclosure.getAttribute("aria-expanded")).toBe("false");
        await disclosure.click();
        await page.getByText("先对齐接下来要交付的内容。", { exact: true }).waitFor();
        expect(await page.getByText("OPAQUE_PRIVATE_VALUE").count()).toBe(0);
        const progress = page.getByRole("status", { name: "助手工作进度" });
        await progress.getByText("正在思考", { exact: true }).waitFor();
        await progress.getByText(/^[1-9]\d* 秒$/).waitFor();
        releaseTool?.();
        releaseTool = undefined;
        await progress.getByText("正在组织回复", { exact: true }).waitFor();
        expect(await page.getByText("我先核对两个创意的设定。").count()).toBe(0);
        await page.getByText("我先把两份创意分开写，写好后会各放一张卡。", { exact: true }).waitFor();
        const steps = await page.getByRole("list", { name: "处理记录" }).innerText();
        expect(steps).toContain("正在读取画布");
        expect(steps).toContain("已读取画布");
        expect(steps).not.toMatch(/canvas_get|OPAQUE_PRIVATE_VALUE/);
        // Move away from the reasoning control before the delivery arrives in the same spot.
        await page.mouse.move(2, 2);
        releaseDispatch?.();
        releaseDispatch = undefined;

        const chip = page.getByRole("button", { name: "夜赛分镜" });
        await chip.hover();
        await page.getByText("雨幕压低了视野，镜头贴近轮胎。", { exact: true }).waitFor();
        await chip.click();
        expect(await page.getByLabel("已定位节点").innerText()).toBe("delivered-race-card");
        expect(await page.getByLabel("已定位节点").getAttribute("data-highlight-ms")).toBe("600");
        expect(await page.getByRole("button", { name: "已经删除的卡" }).count()).toBe(0);
        await page.getByText("接下来可以为最后的超车镜头补一个声音节拍。", { exact: true }).waitFor();
        await page.getByText("用时 1 分 5 秒", { exact: true }).waitFor();
        await page.reload();
        await page.getByText("用时 1 分 5 秒", { exact: true }).waitFor();
        await page.getByTestId("assistant-reasoning").getByRole("button").click();
        await page.getByRole("list", { name: "处理记录" }).getByText("57 秒", { exact: true }).waitFor();
        await page.getByRole("list", { name: "处理记录" }).getByText("6 秒", { exact: true }).waitFor();
        await page.getByText("夜赛分镜已放在画布上。", { exact: true }).waitFor();
        expect(await submit.count()).toBe(0);
        expect(await page.getByText(/@夜赛设定/).count()).toBe(1);
    } finally {
        releaseTool?.();
        releaseTool = undefined;
        releaseClarification?.();
        releaseClarification = undefined;
        releaseDispatch?.();
        releaseDispatch = undefined;
        await page.close();
    }
}, 25_000);

test("历史澄清不可提交，旧版 user_action 仍显示可读提示", async () => {
    const base = { agentMode: "super", selectedNodeIds: [], toolCalls: [], change: null, proposals: [], scriptProposals: [], error: null, cancelled: false, createdAt: new Date().toISOString() };
    turns = [
        { ...base, turnId: "old", userText: "原先的问题", reply: "先确认一下。", clarification },
        { ...base, turnId: "new", userText: "换个方向", reply: "<user_action>请选择一张参考图。</user_action>" },
    ];
    const page = await browser.newPage();
    page.setDefaultTimeout(4000);
    try {
        await page.goto(server.url.toString());
        await page.getByText("请选择一张参考图。", { exact: true }).waitFor({ timeout: 4000 });
        await page.getByText("方案形式 · 参考设定 · 时长", { exact: true }).waitFor();
        expect(await page.getByRole("button", { name: "下一题" }).count()).toBe(0);
        expect(requests).toHaveLength(0);
    } finally { await page.close(); }
}, 8000);
