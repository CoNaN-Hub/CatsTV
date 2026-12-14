import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { chromium, type Browser, type Locator } from "playwright";
import type { GoalTask } from "@/services/api/assistant-goal-team";

const when = "2026-11-20T00:00:00Z";
const task = (patch: Partial<GoalTask>): GoalTask => ({
    id: "review", role: "director", title: "定向审稿", instruction: "核对现稿的交付要求", dependsOn: [], status: "completed", version: 1, ...patch,
});
const running = task({ id: "running", title: "港口生成", status: "running", taskId: "job", media: { kind: "image", nodeId: "in-flight" } });
const blocked = task({ id: "waiting", title: "依赖前项", status: "blocked", deliveryRef: { nodeId: "waiting", kind: "text", revision: 1 } });
const unchecked = task({ output: "原稿", deliveryRef: { nodeId: "script", kind: "text", revision: 1 },
    reviewHistory: [{ version: 1, approved: true, verification: "unchecked", feedback: "人设关系需要人工核实" }] });
const team = (tasks: GoalTask[]) => ({ goal: "交付开场", status: "running", tasks });
const settlement = (turnId: string, tasks: GoalTask[]) => ({
    turnId, agentMode: "super", userText: "检查第一场", selectedNodeIds: [], reply: "", toolCalls: [], proposals: [],
    change: null, error: null, cancelled: false, createdAt: when, goalTeam: team(tasks),
});
const mainHistory = [settlement("prior-turn", [task({ id: "waiting" })]), settlement("main-turn", [running, blocked])];
const mediaHistory = [settlement("media-turn", [true, false].map(approved => {
    const id = approved ? "passed" : "failed";
    return task({ id, title: `样片 ${id}`, role: "visual", status: approved ? "completed" : "failed", taskId: `job-${id}`,
        media: { kind: "video", nodeId: id }, reviewHistory: [{ source: "rules", version: 1, approved,
            verification: approved ? "verified" : "failed", feedback: approved ? "画幅和时长符合要求" : "实测时长 5167 毫秒" }] });
}))];
let server: Bun.Server<undefined>;
let browser: Browser;
let selectedSession = "main-session";
const activations: string[] = [];
let emitGoalProgress: ((tool: string, tasks: GoalTask[]) => void) | undefined;
const dispatchRequests: Array<{ canvasId: string; sessionId: string; message: string; selectedNodeIds: string[]; goalRevision: { sourceTurnId: string; taskIds: string[]; scope?: "task" } }> = [];
const archivedTask = settlement("archive-turn", [unchecked, task({ id: "sibling", title: "色彩方案", role: "visual", output: "只有色彩专员可见的稿件" })]);
let followupReceipt: Record<string, unknown> | undefined;
let otherCanvasReads = 0;
let finishGoalProgress: ((tasks?: GoalTask[]) => void) | undefined;

const projectTask = (id: string, title: string, fields: Record<string, unknown> = {}) => ({
    id, title, instruction: `请交付${title}`, kind: "text", revision: 1, status: "queued", spawnDepth: 0, canRetry: false, canCancel: false, ...fields,
});
const makeEngineProject = () => ({
    id: "goal", canvasId: "engine", sessionId: "stream-session", sourceTurnId: "goal-source", latestTurnId: "goal-source",
    goal: "交付短片方案", paused: false, status: "running", summaryStatus: "", summaryTurnId: "",
    planVersion: 1, mutationCount: 0, mutations: [] as { id: string; planVersion: number; actor: string; actorTitle?: string; reason: string;
        createdAt: string; turnId?: string; addedTaskIds: string[]; addedTasks: { id: string; title: string }[] }[],
    tasks: [
        projectTask("script", "开场分镜", { kind: "script", canCancel: true }),
        projectTask("voice", "口播文案", { status: "running" }),
        projectTask("edit", "合成分镜与文案", { dependsOn: ["script", "voice"] }),
        projectTask("look", "色彩核对", { status: "failed", canRetry: true, failure: "需要重新取回参考图" }),
    ],
});
let engineProject = makeEngineProject();
let engineHistoryReads = 0;
let engineListHidden = false;
let engineActiveSummary: Record<string, unknown> | undefined;
let engineHistoryPlan: Record<string, unknown> | undefined;
let omitSummaryFromNextHistory = false;
let engineHistory: Record<string, unknown>[] = [];
let engineMutations: string[] = [];
const steering: Array<{ canvasId: string; revision: number; instruction: string; requestId: string }> = [];
let engineAdjustment: Record<string, unknown> | undefined;
let mediaOrder: Record<string, unknown> | undefined;
let laterMediaOrder: Record<string, unknown> | undefined;
let mediaApprovals = 0;
let finishEngineStream: (() => void) | undefined;
let releasedRetry: (() => void) | undefined;

beforeAll(async () => {
    const build = await Bun.build({
        entrypoints: [import.meta.dir + "/fixtures/canvas-goal-progress-harness.tsx"], target: "browser",
        define: { "import.meta.env": JSON.stringify({ DEV: false, PROD: true, MODE: "production",
            VITE_CANVAS_LOCAL_MODE: "true", VITE_CANVAS_BACKEND_URL: "/api" }), "process.env.NODE_ENV": '"production"' },
        plugins: [{ name: "test-model-logo", setup(builder) {
            builder.onResolve({ filter: /^@\/lib\/workspace-route-modules$/ }, () => ({ path: "preload", namespace: "preload" }));
            builder.onLoad({ filter: /.*/, namespace: "preload" }, () => ({ contents: "export function preloadWorkspaceRoute() {}", loader: "js" }));
            builder.onResolve({ filter: /^@\/components\/model-logo$/ }, () => ({ path: "model-logo", namespace: "stub" }));
            builder.onLoad({ filter: /.*/, namespace: "stub" }, () => ({ contents: "export function ModelLogo() { return null; }", loader: "js" }));
        } }],
    });
    if (!build.success) throw new Error(build.logs.join("\n"));
    const images = new Map(build.outputs.filter(o => o.path.endsWith(".png")).map(o => [o.path.split("/").pop(), o]));
    const script = await build.outputs.find(output => output.path.endsWith(".js"))!.text();
    const css = await build.outputs.find(output => output.path.endsWith(".css"))!.text();
    const ok = (data: unknown) => Response.json({ code: 0, data });
    const sessions = ["main-session", "archive-session"].map(sessionId => ({ sessionId, title: sessionId, turnCount: 1, updatedAt: when }));
    server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
        const url = new URL(request.url);
        const engine = url.searchParams.get("canvasId") === "engine";
        if (/^\/api\/assistant\/canvases\/[^/]+\/goals$/.test(url.pathname)) {
            return ok(url.pathname.includes("/engine/") && !engineListHidden ? [engineProject] : []);
        }
        if (/^\/api\/assistant\/goals\/goal\/(pause|resume|cancel)$/.test(url.pathname) && request.method === "POST") {
            engineProject = { ...engineProject, paused: url.pathname.endsWith("/pause"),
                status: url.pathname.endsWith("/cancel") ? "failed" : "running" };
            return ok(engineProject);
        }
        if (url.pathname === "/api/assistant/goals/goal") return ok(engineProject);
        if (url.pathname === "/api/assistant/generation-orders" && engine) return ok({orders: [mediaOrder, laterMediaOrder].filter(Boolean)});
        if (url.pathname === "/api/assistant/generation-orders/goal-media-test/approve" && request.method === "POST") {
            mediaApprovals++;
            mediaOrder = { ...mediaOrder, status: "submitted", taskIds: ["local-media"] };
            engineProject = { ...engineProject, tasks: engineProject.tasks.map(item => item.id === "media" ? { ...item, mediaStatus: "submitted" } : item) };
            return ok({ order: mediaOrder, taskIds: ["local-media"] });
        }
        if (url.pathname === "/api/assistant/goals/goal/tasks/voice/steer" && request.method === "POST") {
            const input = await request.json() as typeof steering[number];
            steering.push(input);
            if (steering.length === 1) return Response.json({ code: 409, msg: "暂时无法修改" }, { status: 409 });
            engineProject = { ...engineProject, planVersion: 2, tasks: engineProject.tasks.map(t => t.id === "voice"
                ? { ...t, status: "queued", instruction: input.instruction, revision: 2 } : t) };
            return ok(engineProject);
        }
        const action = url.pathname.match(/^\/api\/assistant\/goals\/goal\/tasks\/([^/]+)\/(retry|cancel)$/);
        if (action && request.method === "POST") {
            const [, id, operation] = action;
            engineMutations.push(`${id}/${operation}`);
            if (engineMutations.length === 1) {
                await new Promise<void>(resolve => { releasedRetry = resolve; });
                return Response.json({ code: 409, reason: "goal_task_busy", msg: "上一稿仍在收尾" }, { status: 409 });
            }
            engineProject = { ...engineProject, tasks: engineProject.tasks.map(item => item.id === id
                ? { ...item, status: operation === "retry" ? "queued" : "failed", canRetry: operation === "cancel", canCancel: operation === "retry",
                    failure: operation === "cancel" ? "任务已取消" : undefined }
                : item.id === "script" ? { ...item, status: "completed", canCancel: false, output: {
                    rows: [{ durationSeconds: 5, plotDescription: "灯光穿过雨幕", dialogue: "准备开机。", camera: "固定机位" }], nodeId: "script", canvasRevision: 2,
                } } : item) };
            return ok(engineProject);
        }
        const live = url.searchParams.get("canvasId") === "live";
        const stream = url.searchParams.get("canvasId") === "stream";
        const media = url.searchParams.get("canvasId") === "media";
        const image = images.get(url.pathname.split("/").pop());
        if (image) return new Response(image, { headers: { "content-type": "image/png" } });
        if (url.pathname === "/harness.js") return new Response(script, { headers: { "content-type": "application/javascript" } });
        if (url.pathname === "/harness.css") return new Response(css, { headers: { "content-type": "text/css" } });
        if (url.pathname.endsWith("/assistant/ui-session")) return ok({ token: "fixture", expiresAt: new Date(Date.now() + 600_000).toISOString() });
        if (url.pathname.endsWith("/assistant/status")) return ok({ available: true });
        const isolatedSession = media ? "media-session" : live ? "live-session" : stream || engine ? "stream-session" : null;
        if (url.pathname.endsWith("/assistant/sessions") && url.searchParams.get("canvasId") === "other") {
            otherCanvasReads++;
            return ok({ currentSessionId: null, sessions: [] });
        }
        if (url.pathname.endsWith("/assistant/sessions")) return ok({ currentSessionId: isolatedSession ?? selectedSession,
            sessions: isolatedSession ? [{ sessionId: isolatedSession, title: "实时工作", turnCount: media ? 1 : 0, updatedAt: when }] : sessions });
        if (url.pathname.endsWith("/assistant/sessions/activate")) {
            const { sessionId } = await request.json() as { sessionId: string };
            activations.push(sessionId); selectedSession = sessionId;
            return ok({ sessionId });
        }
        if (url.pathname.endsWith("/assistant/history")) {
            const sessionId = url.searchParams.get("sessionId") ?? isolatedSession ?? selectedSession;
            if (engine) {
                engineHistoryReads++;
                const turns = omitSummaryFromNextHistory ? engineHistory.filter(turn => turn.turnId !== "auto-summary") : engineHistory;
                omitSummaryFromNextHistory = false;
                return ok({ sessionId, turns, active: engineActiveSummary, plan: engineHistoryPlan });
            }
            if (live) return ok({ sessionId, turns: [], active: { turnId: "running-turn", agentMode: "super", goalTeam: team([running]),
                userText: "生成港口图", selectedNodeIds: [], createdAt: when, status: "running" } });
            if (media) return ok({ sessionId, turns: [...mediaHistory, ...(followupReceipt ? [followupReceipt] : [])] });
            const pending = { proposalId: "image-confirmation", kind: "image", prompt: "雾港", model: "fixture", status: "pending", note: "等待确认的雾港图片" };
            return ok({ sessionId, turns: stream ? [] : sessionId === "archive-session" ? [archivedTask, ...(followupReceipt ? [followupReceipt] : [])] :
                [...mainHistory, { ...settlement("main-summary", [{ ...unchecked, id: "summary", title: "交付摘要", deliveryRef: undefined, output: "本轮交付摘要" }]),
                    reply: "内部制作流程", proposals: [pending] }] });
        }
        if (url.pathname.endsWith("/assistant/chat")) {
            const body = await request.json() as (typeof dispatchRequests)[number] & {goalAdjustmentId?: string};
            if (body.canvasId === "engine") {
                if (body.goalAdjustmentId) {
                    engineAdjustment = body;
                    engineProject = { ...engineProject, planVersion: 2, mutationCount: 1, latestTurnId: "adjust-turn",
                        mutations: [{ id: "saved-adjustment", turnId: "adjust-turn", planVersion: 2, actor: "super_agent", reason: "开场分镜改为每镜 6 秒",
                            createdAt: when, addedTaskIds: [], addedTasks: [] }] };
                    const receipt = { ...settlement("adjust-turn", []), goalTeam: undefined, userText: body.message,
                        goalAdjustmentId: body.goalAdjustmentId };
                    engineHistory.push(receipt);
                    return new Response(JSON.stringify({ type: "session", sessionId: body.sessionId, turnId: "adjust-turn" }) + "\n" +
                        JSON.stringify({ type: "turn_end", ...receipt }) + "\n", { headers: { "content-type": "application/x-ndjson" } });
                }
                return new Response(new ReadableStream({
                    start(controller) {
                        const emit = (event: unknown) => controller.enqueue(new TextEncoder().encode(JSON.stringify(event) + "\n"));
                        emit({ type: "session", sessionId: "stream-session", turnId: "ordinary-turn" });
                        emit({ type: "text_snapshot", text: "新问题正在处理" });
                        finishEngineStream = () => {
                            const receipt = { ...settlement("ordinary-turn", []), goalTeam: undefined, userText: body.message, reply: "新问题已回答" };
                            engineHistory.push(receipt);
                            omitSummaryFromNextHistory = true;
                            emit({ type: "turn_end", ...receipt });
                            controller.close();
                        };
                    },
                }), { headers: { "content-type": "application/x-ndjson" } });
            }
            if (body.goalRevision) {
                if (body.message === "模拟失效的任务") return Response.json({ reason: "invalid_goal_revision" }, {
                    status: 400, headers: { "X-Beeftv-Turn-Admission": "admitted" },
                });
                dispatchRequests.push(body);
                if (body.canvasId === "media") {
                    followupReceipt = { ...settlement("media-followup", []), goalTeam: undefined, userText: body.message,
                        reply: "已把原视频卡的镜头设为固定。", goalRevision: body.goalRevision };
                    return new Response(JSON.stringify({ type: "session", sessionId: body.sessionId, turnId: "media-followup" }) + "\n" +
                        JSON.stringify({ type: "turn_end", ...followupReceipt }) + "\n", { headers: { "content-type": "application/x-ndjson" } });
                }
                selectedSession = body.sessionId;
                followupReceipt = { ...settlement("followup", [{ ...unchecked, output: "已按要求核对最新版", version: 2 }, archivedTask.goalTeam.tasks[1]]),
                    userText: body.message, reply: "逐项复核：本轮调度了编剧、检查了内部稿次。", goalRevision: body.goalRevision,
                    goalTeam: { ...archivedTask.goalTeam, status: "completed", sourceTurnId: "archive-turn",
                        tasks: [{ ...unchecked, output: "已按要求核对最新版", version: 2,
                            reviewHistory: [{ version: 2, approved: true, feedback: "内部质检细节" }] }, archivedTask.goalTeam.tasks[1]] } };
                const session = { type: "session", sessionId: body.sessionId, turnId: "followup" };
                return new Response(JSON.stringify(session) + "\n" + JSON.stringify({ type: "turn_end", ...followupReceipt }) + "\n",
                    { headers: { "content-type": "application/x-ndjson" } });
            }
            return new Response(new ReadableStream({
                start(controller) {
                    const emit = (event: unknown) => controller.enqueue(new TextEncoder().encode(JSON.stringify(event) + "\n"));
                    emitGoalProgress = (toolName, tasks) => emit({ type: "lifecycle", phase: "business", stage: "delegating", toolName, goalTeam: team(tasks) });
                    emit({ type: "session", sessionId: "stream-session", turnId: "stream-turn" });
                    finishGoalProgress = (tasks = [unchecked]) => {
                        emit({ type: "turn_end", ...settlement("stream-turn", tasks) });
                        controller.close();
                    };
                    emitGoalProgress("goal_team_run", [running]);
                },
                cancel() { finishGoalProgress = undefined; },
            }), { headers: { "content-type": "application/x-ndjson" } });
        }
        if (url.pathname.startsWith("/api/")) return ok({});
        return new Response('<link rel="stylesheet" href="/harness.css"><style>body{margin:0}.canvas-node-external-header{display:flex;align-items:center;gap:4px}.canvas-node-title-type-icon,.canvas-node-external-header button[aria-label^="拖动"]{display:none}</style><div id="root"></div><script type="module" src="/harness.js"></script>',
            { headers: { "content-type": "text/html; charset=utf-8" } });
    } });
    const executablePath = [process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].find(path => path && existsSync(path));
    browser = await chromium.launch({ executablePath, headless: true });
}, 45000);

afterAll(async () => { server?.stop(true); await browser?.close(); }, 15000);

function contrast(badge: Locator) {
    return badge.evaluate(button => {
        const context = document.createElement("canvas").getContext("2d")!;
        const luminance = (color: string) => {
            context.clearRect(0, 0, 1, 1);
            context.fillStyle = color;
            context.fillRect(0, 0, 1, 1);
            const [r, g, b] = [...context.getImageData(0, 0, 1, 1).data].map(channel => {
                const c = channel / 255;
                return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
            });
            return r * 0.2126 + g * 0.7152 + b * 0.0722;
        };
        const style = getComputedStyle(button);
        const tones = [luminance(style.color), luminance(style.backgroundColor)];
        return (Math.max(...tones) + 0.05) / (Math.min(...tones) + 0.05);
    });
}

for (const dark of [false, true]) {
    test(`canvas badges have readable ${dark ? "dark" : "light"} styles and open the exact archived task`, async () => {
        selectedSession = "main-session";
        activations.length = 0;
        const page = await browser.newPage({ viewport: { width: 900, height: 500 }, reducedMotion: "reduce" });
        page.setDefaultTimeout(5000);
        page.on("pageerror", error => console.error(error.message));
        try {
            await page.goto(server.url.toString() + (dark ? "?dark" : ""));
            const badges = page.locator("[data-goal-progress]");
            await badges.nth(2).waitFor();
            expect(await badges.allTextContents()).toEqual(["进行中", "已阻塞", "未核实"]);
            expect(await page.locator('[data-fixture-node="lookalike"] [data-goal-progress]').count()).toBe(0);
            for (const badge of await badges.all()) expect(await contrast(badge)).toBeGreaterThanOrEqual(4.5);
            const viewport = page.locator("[data-fixture-viewport]");
            const position = await viewport.evaluate(node => getComputedStyle(node).transform);
            const url = page.url();
            const blockedBadge = page.getByRole("button", { name: "已阻塞，查看任务讨论" });
            await blockedBadge.click();
            const blockedDetails = page.locator('[data-goal-discussion-turn="main-turn"] details[data-goal-discussion-task="waiting"]');
            await blockedDetails.locator("summary:focus").waitFor();
            await page.getByRole("button", { name: "添加参考素材" }).click();
            await page.getByRole("menuitem", { name: "全部应用" }).hover();
            await page.getByRole("menuitem", { name: "测试插件" }).click();
            await page.getByText("插件任务面板").waitFor();
            await blockedDetails.waitFor({ state: "detached" });
            await blockedBadge.click();
            await blockedDetails.locator("summary:focus").waitFor();
            await page.getByText("插件任务面板").waitFor({ state: "detached" });
            expect(activations).toEqual([]);
            const badge = page.getByRole("button", { name: "未核实，查看任务讨论" });
            await badge.focus();
            await badge.press("Enter");
            const details = page.locator('[data-goal-discussion-turn="archive-turn"] details[data-goal-discussion-task="review"]');
            await details.locator("summary:focus").waitFor();
            expect(await details.evaluate(node => (node as HTMLDetailsElement).open)).toBe(true);
            expect(await details.getByText("人设关系需要人工核实").isVisible()).toBe(true);
            expect(activations).toEqual(["archive-session"]);
            expect(await viewport.getAttribute("data-selection")).toBe("lookalike");
            expect(await viewport.evaluate(node => getComputedStyle(node).transform)).toBe(position);
            expect(page.url()).toBe(url);
        } finally { await page.close(); }
    }, 20000);
}

test("media review badges open the exact verdict in the same canvas", async () => {
    const page = await browser.newPage({ viewport: { width: 900, height: 500 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(5000);
    try {
        await page.goto(server.url.toString() + "?media");
        const approved = page.getByRole("button", { name: "质检通过，查看任务讨论" });
        const failed = page.getByRole("button", { name: "质检未通过，查看任务讨论" });
        await approved.waitFor();
        expect(await contrast(approved)).toBeGreaterThanOrEqual(4.5);
        expect(await contrast(failed)).toBeGreaterThanOrEqual(4.5);
        const url = page.url();
        await failed.click();
        const details = page.locator('[data-goal-discussion-turn="media-turn"] details[data-goal-discussion-task="failed"]');
        await details.getByText("实测时长 5167 毫秒").waitFor();
        expect(page.url()).toBe(url);
        expect(await failed.isVisible()).toBe(true);
    } finally { await page.close(); }
}, 20000);

test("active history resolves a live badge with zero settled turns", async () => {
    const page = await browser.newPage({ viewport: { width: 900, height: 500 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(5000);
    page.on("pageerror", error => console.error(error.message));
    try {
        await page.goto(server.url.toString() + "?live");
        await page.getByRole("button", { name: "进行中，查看任务讨论" }).click();
        const details = page.locator('details[data-goal-discussion-task="running"]');
        await details.locator("summary:focus").waitFor();
        expect(await details.evaluate(node => (node as HTMLDetailsElement).open)).toBe(true);
    } finally { await page.close(); }
}, 20000);

test("delivery and media progress updates change the current node badges before settlement", async () => {
    const page = await browser.newPage({ viewport: { width: 900, height: 500 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(5000);
    page.on("pageerror", error => console.error(error.message));
    try {
        await page.goto(server.url.toString() + "?stream");
        await page.getByRole("button", { name: "启动测试回合" }).click();
        await page.getByRole("button", { name: "进行中，查看任务讨论" }).waitFor();
        emitGoalProgress!("goal_media_sync", [{ ...running, status: "blocked" }]);
        await page.getByRole("button", { name: "已阻塞，查看任务讨论" }).waitFor();
        emitGoalProgress!("goal_delivery_bind", [unchecked]);
        await page.getByRole("button", { name: "未核实，查看任务讨论" }).click();
        const details = page.locator('details[data-goal-discussion-task="review"]');
        await details.locator("summary:focus").waitFor();
        expect(await details.getByText("人设关系需要人工核实").isVisible()).toBe(true);
        expect(await page.locator('[data-goal-discussion-turn="stream-turn"]').count()).toBe(0);
    } finally { finishGoalProgress?.(); await page.close(); }
}, 20000);

test("dispatch routes isolate specialists, keep the canvas and deliver follow-ups to the archived task", async () => {
    selectedSession = "main-session";
    activations.length = 0;
    dispatchRequests.length = 0;
    followupReceipt = undefined;
    const page = await browser.newPage({ viewport: { width: 1100, height: 680 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(5000);
    try {
        await page.goto(server.url.toString() + "?dispatchFixture");
        const main = page.getByRole("complementary", { name: "Cat‘s TV Agent" });
        await main.getByText("本轮交付摘要").waitFor();
        expect(await main.getByText("内部制作流程").count()).toBe(0);
        await main.getByRole("button", { name: "生成", exact: true }).waitFor();
        expect(await main.getByText("专员协作中").count()).toBe(0);
        const viewport = page.locator("[data-fixture-viewport]");
        const transform = await viewport.evaluate(node => getComputedStyle(node).transform);
        await main.getByRole("button", { name: "历史对话" }).click();
        await page.getByRole("menuitem", { name: "新对话", exact: true }).waitFor();
        expect(await page.getByRole("menuitem", { name: "调度总台", exact: true }).count()).toBe(0);
        // Existing links to an archived discussion remain usable outside the main conversation.
        await page.goto(server.url.toString() + "?dispatchFixture&dispatch=1");
        const hub = page.getByRole("complementary", { name: "Super Agent 调度总台" });
        const archived = hub.getByRole("button", { name: "定向审稿 部分未核实" });
        await archived.click();
        const thread = page.getByRole("complementary", { name: "子 Agent 会话" });
        await thread.getByText("人设关系需要人工核实").waitFor();
        expect(await thread.getByText("只有色彩专员可见的稿件").count()).toBe(0);
        expect(activations).toEqual([]);
        const address = page.url();
        await thread.getByRole("button", { name: "关闭调度总台" }).click();
        await main.getByRole("button", { name: "生成", exact: true }).waitFor();
        await page.goBack();
        await thread.getByText("人设关系需要人工核实").waitFor();
        await page.goBack();
        await hub.getByRole("button", { name: /^色彩方案/ }).click();
        await thread.getByText("只有色彩专员可见的稿件").waitFor();
        await page.goto(address);
        await thread.getByText("人设关系需要人工核实").waitFor();
        const textbox = thread.getByRole("textbox", { name: "补充这项任务的要求" });
        const send = thread.getByRole("button", { name: "发送给专员" });
        await textbox.fill("模拟失效的任务");
        await send.click();
        await thread.getByText(/找不到可返工的原任务|暂时无法发送/).waitFor();
        expect(await textbox.inputValue()).toBe("模拟失效的任务");
        await textbox.fill("请核对最新版");
        await send.click();
        await thread.getByText("已按要求核对最新版").waitFor();
        expect(activations).toEqual([]);
        expect(dispatchRequests).toEqual([expect.objectContaining({
            canvasId: "canvas", sessionId: "archive-session", message: "请核对最新版",
            goalRevision: { sourceTurnId: "archive-turn", taskIds: ["review"], scope: "task" },
        })]);
        await page.reload();
        await thread.getByText("已按要求核对最新版").waitFor();
        await thread.getByText("请核对最新版").waitFor();
        expect(await viewport.evaluate(node => getComputedStyle(node).transform)).toBe(transform);
        await thread.getByRole("button", { name: "打开主对话" }).click();
        await main.getByText("已按要求核对最新版", { exact: true }).waitFor();
        expect(await main.getByText("逐项复核", { exact: false }).count()).toBe(0);
        expect(await main.getByText("内部质检细节").count()).toBe(0);
        expect(await main.getByText("请核对最新版").count()).toBe(0);
        expect(await main.getByText("只有色彩专员可见的稿件").count()).toBe(0);
    } finally {
        await page.close();
        selectedSession = "main-session";
        followupReceipt = undefined;
    }
}, 25000);

test("a media child accepts a change for its original card and shows the result in that conversation", async () => {
    dispatchRequests.length = 0;
    followupReceipt = undefined;
    const page = await browser.newPage({ viewport: { width: 1100, height: 680 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(5000);
    try {
        await page.goto(new URL("/canvas/media?media&dispatchFixture&dispatch=1", server.url).href);
        await page.getByRole("button", { name: /^样片 passed/ }).click();
        const thread = page.getByRole("complementary", { name: "子 Agent 会话" });
        await thread.getByRole("textbox", { name: "补充这项任务的要求" }).fill("改为固定镜头");
        await thread.getByRole("button", { name: "发送给专员" }).click();
        await thread.getByText("已把原视频卡的镜头设为固定。").waitFor();
        expect(dispatchRequests).toEqual([expect.objectContaining({ canvasId: "media", selectedNodeIds: ["passed"],
            goalRevision: { sourceTurnId: "media-turn", taskIds: ["passed"], scope: "task" } })]);
        await page.reload();
        await thread.getByText("已把原视频卡的镜头设为固定。").waitFor();
    } finally {
        await page.close();
        followupReceipt = undefined;
    }
}, 20000);

test("live dispatch stays out of the project tree and existing task addresses still receive results", async () => {
    const page = await browser.newPage({ viewport: { width: 1100, height: 680 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(5000);
    try {
        await page.goto(new URL("/canvas/stream?stream&dispatchFixture&treeFixture", server.url).href);
        const main = page.getByRole("complementary", { name: "Cat‘s TV Agent" });
        await page.getByRole("button", { name: "启动测试回合" }).click();
        await main.getByRole("status", { name: "助手正在思考" }).waitFor();
        const workspace = page.getByRole("navigation", { name: "工作区" });
        const legacyBadge = page.getByRole("button", { name: "进行中，查看任务讨论" });
        await legacyBadge.waitFor();
        expect(await workspace.getByText(/港口生成|调度总台|任务会话|Super Agent/).count()).toBe(0);
        expect(await main.locator("[data-goal-dispatch]").count()).toBe(0);
        // The legacy badge in this fixture still navigates to the saved task address.
        await legacyBadge.click();
        const thread = page.getByRole("complementary", { name: "子 Agent 会话" });
        await thread.getByRole("heading", { name: "港口生成" }).waitFor();
        expect(await workspace.getByText("港口生成").count()).toBe(0);
        const address = page.url();
        emitGoalProgress!("goal_media_sync", [{ ...running, status: "reviewing" }]);
        await thread.getByText("独立验收中").waitFor();
        finishGoalProgress!([{ ...running, status: "completed", output: "港口图已完成" }]);
        await thread.getByText("港口图已完成").waitFor();
        expect(page.url()).toBe(address);
    } finally { await page.close(); }
}, 20000);


test("the project tree shows canvas links without loading or exposing agent sessions", async () => {
    selectedSession = "main-session";
    otherCanvasReads = 0;
    const page = await browser.newPage({ viewport: { width: 1100, height: 680 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(5000);
    try {
        await page.goto(new URL("/canvas/canvas?dispatchFixture&treeFixture&dispatch=main", server.url).href);
        const workspace = page.getByRole("navigation", { name: "工作区" });
        const current = workspace.getByRole("link", { name: "开场画布", exact: true });
        const other = workspace.getByRole("link", { name: "空白画布", exact: true });
        await other.waitFor();
        expect(await current.getAttribute("aria-current")).toBe("page");
        expect(await workspace.locator('[aria-current="page"]').count()).toBe(1);
        expect(await workspace.getByText(/Super Agent|调度总台|任务会话|定向审稿|色彩方案/).count()).toBe(0);
        const group = workspace.getByRole("button", { name: "短片项目", exact: true });
        await group.click();
        await other.waitFor({ state: "detached" });
        await group.click();
        await other.waitFor();
        await current.click();
        await page.waitForURL(url => !url.searchParams.has("dispatch") && url.searchParams.has("treeFixture"));
        expect(otherCanvasReads).toBe(0);
    } finally { await page.close(); }
}, 25000);


test("goal project dashboard names dependencies and updates task actions and canvas deliveries from authoritative responses", async () => {
    engineProject = makeEngineProject();
    engineMutations = [];
    engineListHidden = false;
    const page = await browser.newPage({ viewport: { width: 1100, height: 680 } });
    page.setDefaultTimeout(5000);
    try {
        await page.goto(new URL("/canvas/engine?engine&dispatchFixture&dispatch=1", server.url).href);
        const hub = page.getByRole("complementary", { name: "Super Agent 调度总台" });
        await hub.getByText("1 项进行中，1 项可并行执行").waitFor();
        await hub.getByRole("button", { name: /合成分镜与文案.*等待开场分镜、口播文案/ }).waitFor();
        await hub.getByRole("button", { name: /^口播文案/ }).click();
        const detail = page.getByRole("complementary", { name: "子 Agent 会话" });
        await detail.getByRole("heading", { name: "口播文案" }).waitFor();
        expect(await detail.getByRole("button", { name: "停止任务" }).count()).toBe(0);
        await detail.getByRole("button", { name: "返回调度总台" }).click();
        await hub.getByRole("button", { name: /色彩核对/ }).click();
        await detail.getByRole("button", { name: "重试任务", exact: true }).click();
        const retrying = detail.getByRole("button", { name: "正在重试…" });
        await retrying.waitFor();
        expect(await retrying.isDisabled()).toBe(true);
        releasedRetry!();
        await detail.getByRole("alert").getByText(/上一稿仍在收尾/).waitFor();
        await detail.getByRole("button", { name: "重试任务", exact: true }).click();
        await detail.getByRole("button", { name: "停止任务" }).click();
        await detail.getByText("任务已取消", { exact: true }).waitFor();
        expect(engineMutations).toEqual(["look/retry", "look/retry", "look/cancel"]);
        await page.locator('[data-delivered="script"]').waitFor({ state: "attached" });
        await detail.getByRole("button", { name: "返回调度总台" }).click();
        await hub.getByRole("button", { name: /合成分镜与文案.*等待口播文案.*前置已完成 开场分镜/ }).waitFor();
        await hub.getByRole("button", { name: /^开场分镜/ }).click();
        await detail.getByText("灯光穿过雨幕").waitFor();
        await detail.getByText(/镜头设计.*固定机位/).waitFor();
        await detail.getByRole("button", { name: "在画布上查看交付" }).click();
        expect(await page.locator("[data-fixture-viewport]").getAttribute("data-selection")).toBe("script");
        engineListHidden = true;
        await page.reload();
        await detail.getByText("灯光穿过雨幕").waitFor();
    } finally { engineListHidden = false; releasedRetry?.(); await page.close(); }
}, 20000);

test("a running plan shows local prerequisite waiting, its source and its mutation after polling", async () => {
    engineProject = makeEngineProject();
    engineListHidden = false;
    const page = await browser.newPage({ viewport: { width: 900, height: 550 } });
    page.setDefaultTimeout(7000);
    try {
        await page.goto(new URL("/canvas/engine?engine&dispatchFixture&dispatch=1", server.url).href);
        const hub = page.getByRole("complementary", { name: "Super Agent 调度总台" });
        await hub.getByRole("button", { name: /^口播文案.*进行中/ }).waitFor();
        expect(await hub.getByText("动态改图记录", { exact: false }).count()).toBe(0);
        engineProject = {
            ...engineProject, planVersion: 2, mutationCount: 1,
            mutations: [{ id: "mutation-1", planVersion: 2, actor: "subagent:script", actorTitle: "开场分镜", reason: "缺少场景走位", createdAt: when,
                addedTaskIds: ["blocking"], addedTasks: [{ id: "blocking", title: "场景走位资料" }] }],
            tasks: [
                projectTask("script", "开场分镜新版", { kind: "script", revision: 2, canCancel: true, dependsOn: ["blocking"], prerequisiteIds: ["blocking"] }),
                ...engineProject.tasks.slice(1),
                projectTask("blocking", "场景走位资料新版", { kind: "analysis", spawnDepth: 1, requestedByTaskId: "script" }),
            ],
        };
        await hub.getByText("等待补料：场景走位资料新版", { exact: true }).waitFor();
        await hub.getByText("运行中补料 · 由「开场分镜新版」请求", { exact: true }).waitFor();
        expect(await hub.getByRole("button", { name: /^口播文案.*进行中/ }).isVisible()).toBe(true);
        const history = hub.getByText("动态改图记录 · 1 次 · 当前第 2 版", { exact: true });
        expect(await hub.getByText("缺少场景走位").isVisible()).toBe(false);
        await history.click();
        await hub.getByText("第 2 版 · 开场分镜", { exact: true }).waitFor();
        expect(await hub.getByText("缺少场景走位").isVisible()).toBe(true);
        const time = hub.locator(`time[datetime="${when}"]`);
        expect(await time.isVisible()).toBe(true);
        expect(await time.innerText()).toContain("2026");
        expect(await hub.getByText("新增任务 · 场景走位资料", { exact: true }).isVisible()).toBe(true);
        await hub.getByRole("button", { name: /^开场分镜/ }).click();
        await page.getByRole("complementary", { name: "子 Agent 会话" }).getByText("等待补料：场景走位资料新版", { exact: true }).waitFor();
    } finally { await page.close(); }
}, 20000);

test("dispatch steers one running specialist and preserves the draft and request ID on retry", async () => {
    engineProject = makeEngineProject();
    steering.length = 0;
    const page = await browser.newPage({ viewport: { width: 1100, height: 680 } });
    page.setDefaultTimeout(5000);
    try {
        await page.goto(new URL("/canvas/engine?engine&dispatchFixture&dispatch=1", server.url).href);
        const hub = page.getByRole("complementary", { name: "Super Agent 调度总台" });
        await hub.getByText("已完成 0 / 4").waitFor();
        await hub.getByRole("button", { name: /^口播文案/ }).click();
        const detail = page.getByRole("complementary", { name: "子 Agent 会话" });
        await detail.getByRole("button", { name: "补充要求" }).click();
        const input = detail.getByLabel("给「口播文案」补充要求");
        await input.fill("开场缩到十秒");
        await input.press("Enter");
        await detail.getByRole("alert").waitFor();
        expect(await input.inputValue()).toBe("开场缩到十秒");
        await input.press("Enter");
        await detail.getByText("补充要求已送达，任务已重新排队。").waitFor();
        expect(steering.length).toBe(2);
        expect(steering[1]).toEqual(steering[0]);
        expect(steering[1]).toMatchObject({ canvasId: "engine", revision: 1, instruction: "开场缩到十秒" });
    } finally {
        await page.close();
        engineProject = makeEngineProject();
    }
});

test("directed consultation displays the actual owner, question and saved answer only", async () => {
    engineProject = { ...makeEngineProject(), tasks: [
        projectTask("script", "开场分镜", { kind: "script", dependsOn: ["reply"], prerequisiteIds: ["reply"] }),
        projectTask("sound", "音效方案", { kind: "audio", status: "completed" }),
        projectTask("reply", "音效答复", { kind: "analysis", spawnDepth: 1, requestedByTaskId: "script", replyAs: "sound",
            instruction: "铃声何时响起？", status: "running" }),
    ] };
    const page = await browser.newPage({ viewport: { width: 1100, height: 680 } });
    page.setDefaultTimeout(6000);
    try {
        await page.goto(new URL("/canvas/engine?engine&dispatchFixture&dispatch=1", server.url).href);
        const hub = page.getByRole("complementary", { name: "Super Agent 调度总台" });
        await hub.getByText("等待答复：音效方案", { exact: true }).waitFor();
        await hub.getByText("协作问答 · 1 条").click();
        const record = hub.locator(".canvas-dispatch-exchanges");
        await record.getByText("铃声何时响起？").waitFor();
        expect(await record.locator('[data-role="sound"]').count()).toBe(1);
        engineProject = { ...engineProject, tasks: engineProject.tasks.map(t => t.id === "reply"
            ? { ...t, status: "completed", output: { text: "第八秒响铃" } } : t) };
        await record.getByText("第八秒响铃").waitFor();
        await record.getByRole("button", { name: "「开场分镜」向「音效方案」提问" }).click();
        await page.getByRole("complementary", { name: "子 Agent 会话" }).getByText("第八秒响铃").waitFor();
    } finally {
        await page.close();
        engineProject = makeEngineProject();
    }
});

test("adjusting a running project opens its main conversation and submits a project-bound turn", async () => {
    engineProject = makeEngineProject();
    engineHistory = [];
    engineAdjustment = undefined;
    const page = await browser.newPage();
    page.setDefaultTimeout(5000);
    try {
        await page.goto(new URL("/canvas/engine?engine&dispatchFixture&dispatch=1", server.url).href);
        const hub = page.getByRole("complementary", { name: "Super Agent 调度总台" });
        await hub.getByRole("button", { name: "调整此工程" }).click();
        const sidebar = page.getByRole("complementary", { name: "Cat‘s TV Agent" });
        await sidebar.getByText("调整工程 · 交付短片方案").waitFor();
        await sidebar.getByRole("textbox", { name: "给助手的消息" }).fill("把开场分镜改成每镜 6 秒");
        await page.reload();
        await sidebar.getByText("调整工程 · 交付短片方案").waitFor();
        await page.route("**/assistant/chat", route => route.fulfill({ status: 400, json: { reason: "invalid_goal_request" } }), { times: 1 });
        await sidebar.getByRole("button", { name: "发送" }).click();
        await sidebar.getByText(/请输入 1 到 16000/).waitFor();
        await sidebar.getByText("调整工程 · 交付短片方案").waitFor();
        expect(engineAdjustment).toBeUndefined();
        // The rejected request left the original text and project binding ready for manual resubmission.
        await sidebar.getByRole("button", { name: "发送" }).click();
        await sidebar.getByText("已调整工程 · 第 2 版").waitFor();
        await sidebar.getByText("开场分镜改为每镜 6 秒", { exact: true }).waitFor();
        expect(engineAdjustment).toMatchObject({ goalAdjustmentId: "goal", sessionId: "stream-session", message: "把开场分镜改成每镜 6 秒" });
        expect(engineAdjustment).not.toHaveProperty("goalRevision");
        expect(engineAdjustment).not.toHaveProperty("nodeHandoff");
    } finally { engineHistory = []; await page.close(); }
}, 15000);

test("goal media displays the fixed quote and waits for one explicit confirmation", async () => {
    const still = projectTask("media", "港口片头图", { kind: "image", mediaProposalId: "goal-media-test", mediaStatus: "pending" });
    const clip = projectTask("clip", "港口片段", { kind: "video", mediaProposalId: "goal-media-later", mediaStatus: "pending" });
    engineProject = { ...makeEngineProject(), tasks: [still, clip] };
    mediaOrder = { proposalId: "goal-media-test", kind: "image", model: "本地验证通道", goalMediaQuantity: 1, status: "pending",
        goalMediaCanApprove: true, goalMediaQuote: { amount: 0.4, text: "预计费用 ¥0.40" }, goalMedia: { goalId: "goal", taskId: "media", revision: 1 } };
    mediaApprovals = 0;
    const page = await browser.newPage();
    page.setDefaultTimeout(5000);
    try {
        await page.goto(new URL("/canvas/engine?engine&dispatchFixture&dispatch=1", server.url).href);
        const hub = page.getByRole("complementary", { name: "Super Agent 调度总台" });
        await hub.getByRole("button", { name: /港口片头图.*等待确认生成/ }).click();
        const task = page.getByRole("complementary", { name: "子 Agent 会话" });
        await task.getByText("预计费用 ¥0.40").waitFor();
        expect(mediaApprovals).toBe(0);
        laterMediaOrder = { proposalId: "goal-media-later", kind: "video", model: "本地验证通道", goalMediaQuantity: 1, status: "pending",
            goalMediaCanApprove: true, goalMediaQuote: { amount: 1.5, text: "预计费用 ¥1.50" }, goalMedia: { goalId: "goal", taskId: "clip", revision: 1 } };
        await task.getByRole("button", { name: "返回调度总台" }).click();
        await hub.getByRole("button", { name: /港口片段.*等待确认生成/ }).click();
        await task.getByRole("button", { name: "确认生成 1 段视频" }).waitFor();
        await task.getByText("预计费用 ¥1.50").waitFor();
        await task.getByRole("button", { name: "返回调度总台" }).click();
        await hub.getByRole("button", { name: /港口片头图.*等待确认生成/ }).click();
        await page.reload();
        await task.getByRole("button", { name: "确认生成 1 张图片" }).click();
        await task.getByText("生成中 · 第 1 版", { exact: true }).waitFor();
        expect(mediaApprovals).toBe(1);
        expect(await task.getByRole("button", { name: "确认生成 1 张图片" }).count()).toBe(0);
    } finally { mediaOrder = undefined; laterMediaOrder = undefined; await page.close(); }
}, 15000);

test("Super Agent shows a pending quote only on the latest turn and submits once after confirmation", async () => {
    const still = projectTask("media", "港口片头图", { kind: "image", mediaProposalId: "goal-media-test", mediaStatus: "pending" });
    engineProject = { ...makeEngineProject(), latestTurnId: "adjust-turn", tasks: [still] };
    engineHistory = [
        { ...settlement("goal-source", []), goalTeam: undefined, goalProjectId: "goal", userText: "制作片头" },
        { ...settlement("adjust-turn", []), goalTeam: undefined, goalAdjustmentId: "goal", userText: "换成港口" },
    ];
    mediaOrder = { proposalId: "goal-media-test", kind: "image", model: "本地验证通道", goalMediaQuantity: 1, status: "pending",
        goalMediaCanApprove: true, goalMediaQuote: { amount: 0.4, text: "预计费用 ¥0.40" }, goalMedia: { goalId: "goal", taskId: "media", revision: 1 } };
    mediaApprovals = 0;
    const page = await browser.newPage();
    page.setDefaultTimeout(5000);
    try {
        await page.goto(new URL("/canvas/engine?engine&stream&dispatchFixture", server.url).href);
        const main = page.getByRole("complementary", { name: "Cat‘s TV Agent" });
        const confirm = main.getByRole("button", { name: "确认生成 1 张图片" });
        await main.getByText("预计费用 ¥0.40").waitFor();
        await main.locator(".canvas-assistant-turn").filter({ hasText: "换成港口" }).getByText("港口片头图").waitFor();
        expect(await main.getByText("调度总台").count()).toBe(0);
        await page.reload();
        await confirm.waitFor();
        expect(mediaApprovals).toBe(0);
        await confirm.click();
        await confirm.waitFor({ state: "detached" });
        await page.reload();
        await main.getByText("正在处理…").waitFor();
        expect(await confirm.count()).toBe(0);
        expect(mediaApprovals).toBe(1);
    } finally { mediaOrder = undefined; engineHistory = []; await page.close(); }
}, 15000);

test("a completed goal summary refreshes main history without replacing the draft or a live turn", async () => {
    engineProject = { ...makeEngineProject(), status: "completed", summaryStatus: "pending", summaryTurnId: "auto-summary",
        tasks: [projectTask("script", "开场分镜", { status: "completed", output: { text: "旧任务回执" } })] };
    engineHistory = [{ ...settlement("goal-source", []), goalTeam: undefined, goalProjectId: "goal", userText: "制作开场分镜" }];
    const page = await browser.newPage({ viewport: { width: 1100, height: 680 } });
    page.setDefaultTimeout(7000);
    try {
        await page.goto(new URL("/canvas/engine?engine&stream&dispatchFixture", server.url).href);
        const main = page.getByRole("complementary", { name: "Cat‘s TV Agent" });
        await main.getByText("制作开场分镜", { exact: true }).waitFor();
        await main.getByText("正在整理交付总结。").waitFor();
        const input = main.getByRole("textbox");
        await input.fill("正在写的草稿");
        await Promise.all([
            page.waitForResponse(response => new URL(response.url()).pathname === "/api/assistant/chat"),
            page.getByRole("button", { name: "启动测试回合" }).click(),
        ]);
        const thinking = main.getByRole("status", { name: "助手正在思考" });
        await thinking.waitFor();
        const reads = engineHistoryReads;
        engineProject = { ...engineProject, summaryStatus: "completed", summaryTurnId: "auto-summary" };
        engineHistory.push({ ...settlement("auto-summary", []), goalTeam: undefined, goalSummaryId: "goal",
            userText: "合成的内部总结要求", reply: "自动汇报已完成的分镜" });
        await main.getByText("正在整理交付总结。").waitFor({ state: "hidden" });
        expect(engineHistoryReads).toBe(reads);
        await thinking.waitFor();
        finishEngineStream!();
        await main.getByText("新问题已回答").waitFor();
        await main.getByText("自动汇报已完成的分镜").waitFor();
        await main.getByText("自动总结", { exact: true }).waitFor();
        expect(await main.getByText("合成的内部总结要求").count()).toBe(0);
        expect(await main.getByText("旧任务回执").count()).toBe(0);
        expect((await input.textContent())?.trim()).toBe("正在写的草稿");
        expect(engineHistoryReads).toBeGreaterThanOrEqual(reads + 2);
    } finally { finishEngineStream = undefined; omitSummaryFromNextHistory = false; await page.close(); }
}, 20000);


test("an automatic summary can be recognized by its turn ID without restoring the plan or exposing synthetic input", async () => {
    engineProject = { ...makeEngineProject(), status: "completed", summaryStatus: "running", summaryTurnId: "fallback-summary", tasks: [] };
    engineHistory = [{ ...settlement("goal-source", []), goalTeam: undefined, goalProjectId: "goal", userText: "制作开场分镜" }];
    engineActiveSummary = { turnId: "fallback-summary", goalSummaryId: "goal", userText: "合成的内部总结要求",
        selectedNodeIds: [], createdAt: when, status: "running" };
    const page = await browser.newPage({ viewport: { width: 1100, height: 680 } });
    page.setDefaultTimeout(7000);
    try {
        await page.goto(new URL("/canvas/engine?engine&dispatchFixture", server.url).href);
        const main = page.getByRole("complementary", { name: "Cat‘s TV Agent" });
        await main.getByText("正在整理交付总结。").waitFor();
        expect(await main.getByText("合成的内部总结要求").count()).toBe(0);
        engineHistoryPlan = { goal: "原制作计划", items: [{ id: "step", title: "不重新显示的制作步骤", status: "blocked" }] };
        engineHistory.push({ ...settlement("fallback-summary", []), goalTeam: undefined, goalProjectId: "goal",
            userText: "合成的内部总结要求", reply: "镜头成果已汇报" });
        engineActiveSummary = undefined;
        engineProject = { ...engineProject, summaryStatus: "completed" };
        await main.getByText("镜头成果已汇报").waitFor();
        await main.getByText("自动总结", { exact: true }).waitFor();
        expect(await main.getByText("合成的内部总结要求").count()).toBe(0);
        expect(await main.getByText("不重新显示的制作步骤").count()).toBe(0);
    } finally {
        engineActiveSummary = undefined;
        engineHistoryPlan = undefined;
        await page.close();
    }
}, 16000);

test("manage a background project and its live memory cards from the assistant", async () => {
    engineProject = makeEngineProject();
    engineListHidden = false;
    const page = await browser.newPage({ viewport: { width: 1100, height: 680 } });
    page.setDefaultTimeout(5000);
    try {
        await page.goto(new URL("/canvas/engine?engine&dispatchFixture&memory&dispatch=main", server.url).href);
        const click = (name: string) => page.getByRole("button", { name, exact: true }).click();
        await click("任务与项目记忆");
        const avatars = page.locator(".canvas-dispatch-project-task img");
        await avatars.first().waitFor();
        expect(await avatars.evaluateAll(async images => {
            await Promise.all(images.map(image => (image as HTMLImageElement).decode()));
            return images.length;
        })).toBe(engineProject.tasks.length);
        await click("暂停");
        await page.getByText(/暂停领取新任务/).waitFor();
        await click("恢复");
        await click("取消");
        await click("确认取消");
        await page.getByText(/计划 V1 · 未完成/).waitFor();
        await click("项目记忆 · 1");
        await click("编辑");
        await page.getByRole("textbox", { name: "编辑记忆" }).fill("雨衣：红色");
        await click("保存修改");
        await page.getByText("雨衣：红色").waitFor();
        await click("定位");
        expect(await page.locator("[data-fixture-viewport]").getAttribute("data-selection")).toBe("memo");
        await click("删除");
        await click("确认删除");
        await page.getByText(/还没有项目记忆/).waitFor();
    } finally { await page.close(); }
}, 20000);
