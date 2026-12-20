import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename } from "node:path";
import { execFileSync } from "node:child_process";
import { chromium, type Browser, type Page } from "playwright";
import { readZip } from "../src/lib/zip";
import { buildAssistantBrowserHarness } from "./helpers/build-assistant-browser-harness";
import { checkParallelImages } from "./helpers/check-parallel-images";

let browser: Browser, server: ReturnType<typeof Bun.serve>;
let scratch: string;
const resources = new Map<string, { bytes: Buffer; kind: string; mimeType: string }>();
const chats: Record<string, any>[] = [], supplements: Record<string, any>[] = [];
const externalConnections: Record<string, any>[] = [];
const undoRequests: Record<string, any>[] = [];
let rejectNextUndo = false;
let onSpecialistUndo: ((path: string, body: unknown) => Promise<Response>) | undefined;
let onGoalChat: ((goal: string) => Response) | undefined;
let running = false, cancelled = false, nextId = 0, failNextAsset = false;
let activePermissionMode: string | undefined;
let statusPayload: Record<string, any> = { available: true };
let statusCalls = 0, historyCalls = 0;
let holdHistory: (() => Promise<void>) | null = null;
let pausedTurnReason: string | undefined;
let failHistoryStatus = 0;
let sessionSummaries: { sessionId: string; title: string; updatedAt: string; turnCount: number }[] = [];
const uploadKeys: string[] = [];
const uploadMetadata: { name: string; width: string | null; height: string | null; durationMs: string | null }[] = [];
const registeredAssets: Record<string, any>[] = [];
const turns: Record<string, any>[] = [];
let png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zl9sAAAAASUVORK5CYII=", "base64");
let wav: Buffer, longWav: Buffer, video: Buffer, jpeg: Buffer;
const mediaRequests: { path: string; token: string | null }[] = [];
let holdFirstPreview = true, releaseFirstPreview: (() => void) | null = null;
let markFirstPreviewStarted!: () => void;
const firstPreviewStarted = new Promise<void>(resolve => { markFirstPreviewStarted = resolve; });
const selectedSkill = { skillId: "story", versionId: "story-v1", contentHash: "a".repeat(64), skillName: "分镜", version: "1.0", status: 1, isAdded: true };
const savedDraft = { skillId: "saved-draft", skillName: "光影复盘" };
const skillMarkdown = "# 光影复盘\n\n逐镜检查光源方向。\n";
let editedSkillFiles: Map<string, Blob> | undefined;
let importedSkillFiles: Map<string, Blob> | undefined;
let installedSkills = [selectedSkill];
const skillInstalls: { sourceType: string; isPrivate: string; fileName: string }[] = [];
beforeAll(async () => {
    scratch = mkdtempSync(tmpdir() + "/assistant-input-");
    execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=24000:duration=0.25", scratch + "/beat.wav"]);
    execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=24000:duration=12", scratch + "/long-beat.wav"]);
    execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=red:s=64x48:r=24:d=0.25", "-c:v", "libx264", "-pix_fmt", "yuv420p", scratch + "/motion.mp4"]);
    execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=blue:s=64x48", "-frames:v", "1", "-threads", "1", scratch + "/portrait.png"]);
    png = readFileSync(scratch + "/portrait.png");
    execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=blue:s=64x48", "-frames:v", "1", "-threads", "1", scratch + "/portrait.jpg"]);
    jpeg = readFileSync(scratch + "/portrait.jpg");
    wav = readFileSync(scratch + "/beat.wav"); video = readFileSync(scratch + "/motion.mp4");
    longWav = readFileSync(scratch + "/long-beat.wav");
    const build = await buildAssistantBrowserHarness(`${import.meta.dir}/fixtures/assistant-input-harness.tsx`);
    if (!build.success) throw new Error(build.logs.join("\n"));
    const js = await build.outputs.find(output => output.path.endsWith(".js"))!.text(), css = await build.outputs.find(output => output.path.endsWith(".css"))?.text() || "";
    const images = new Map(build.outputs.filter(file => file.type === "image/png").map(file => ["/" + basename(file.path), file]));
    const ok = (data: unknown) => Response.json({ code: 0, data });
    server = Bun.serve({ port: 0, async fetch(req) {
        const pathname = new URL(req.url).pathname;
        if (pathname === "/harness.js") return new Response(js, { headers: { "content-type": "application/javascript" } });
        if (pathname === "/harness.css") return new Response(css, { headers: { "content-type": "text/css" } });
        const image = images.get(pathname);
        if (image) return new Response(image, { headers: { "content-type": image.type } });
        if (pathname === "/api/agent-clients" && req.method === "GET") return ok({ cli: { available: true }, clients: [], integrations: [] });
        if (pathname === "/api/agent-clients" && req.method === "POST") {
            const request = await req.json();
            externalConnections.push(request);
            return ok({ client: { id: "external-fixture", kind: "codex", label: "Codex", mode: request.mode }, setup: { kind: "codex", title: "Codex", command: "catstv connect fixture-only" } });
        }
        if (pathname === "/api/resources" && req.method === "POST") {
            uploadKeys.push(req.headers.get("X-Idempotency-Key") || "");
            const form = await req.formData(), file = form.get("file") as File, kind = String(form.get("kind"));
            uploadMetadata.push({ name: file.name, width: form.get("width") as string | null, height: form.get("height") as string | null, durationMs: form.get("durationMs") as string | null });
            const id = "r" + (++nextId); resources.set(id, { bytes: Buffer.from(await file.arrayBuffer()), kind, mimeType: file.type });
            // The real local resource service can omit dimensions/duration in a ready receipt.
            return ok({ resource: { id, status: "ready", kind, mimeType: file.type, size: file.size } });
        }
        if (pathname.startsWith("/api/resources/") && pathname.endsWith("/file")) {
            mediaRequests.push({ path: new URL(req.url).pathname + new URL(req.url).search, token: req.headers.get("X-Desktop-Token") });
            if (req.headers.get("X-Desktop-Token") !== "synthetic-desktop-preview") return Response.json({ code: 403 }, { status: 403 });
            const file = resources.get(pathname.split("/")[3]) || { bytes: png, mimeType: "image/png" };
            if (holdFirstPreview && file.mimeType === "image/jpeg") { holdFirstPreview = false; await new Promise<void>(resolve => { releaseFirstPreview = resolve; markFirstPreviewStarted(); }); }
            return new Response(file.bytes, { headers: { "content-type": file.mimeType } });
        }
        if (/^\/api\/resources\/[^/]+$/.test(pathname)) {
            const id = pathname.split("/")[3], file = resources.get(id);
            return ok({ resource: { id, status: "ready", provider: "local", kind: file?.kind || "video", playbackStatus: file?.kind === "video" ? "ready" : "none" } });
        }
        if (pathname.startsWith("/api/assets/") && req.method === "PUT") {
            if (failNextAsset) { failNextAsset = false; return Response.json({ code: 500, message: "素材登记失败" }, { status: 500 }); }
            const body = await req.json();
            registeredAssets.push(body.asset);
            return ok({ asset: { id: body.asset.id } });
        }
        if (pathname === "/api/assets" && req.method === "GET") {
            const assets = registeredAssets;
            return ok({ assets, page: 1, pageSize: 100, total: assets.length, hasMore: false });
        }
        if (pathname.endsWith("/skills/install")) {
            const form = await req.formData();
            const upload = form.get("file") as File;
            if (upload.name === "光影复盘.zip") importedSkillFiles = await readZip(upload);
            skillInstalls.push({ sourceType: String(form.get("sourceType")), isPrivate: String(form.get("isPrivate")), fileName: (form.get("file") as File).name });
            const skill = { ...selectedSkill, skillId: "coffee", skillName: "咖啡审片", versionId: "coffee-v2", version: "2.0", contentHash: "b".repeat(64) };
            installedSkills = [skill];
            return ok({ skill });
        }
        if (pathname.endsWith("/skills/added")) return ok({ skills: installedSkills });
        if (pathname === "/api/skills/saved-draft/bundle") {
            const bundleFiles = editedSkillFiles || new Map([["SKILL.md", new Blob([skillMarkdown])]]);
            if (req.method === "PUT") {
                const data = await req.formData();
                if (data.get("expectedVersionId") !== "draft-v1") return Response.json({ code: 409, message: "版本已变化" }, { status: 409 });
                editedSkillFiles = await readZip(data.get("file") as Blob);
                return ok({ skill: { ...savedDraft, versionId: "draft-v2", version: "2.0", contentHash: "c".repeat(64), isAdded: true } });
            }
            return ok({ bundle: { name: savedDraft.skillName, versionId: editedSkillFiles ? "draft-v2" : "draft-v1",
                files: await Promise.all([...bundleFiles].map(async ([path, file]) => ({
                    path, contentBase64: Buffer.from(await file.arrayBuffer()).toString("base64"),
                }))) } });
        }
        if (pathname.endsWith("/assistant/ui-session")) return ok({ token: "synthetic-only", expiresAt: new Date(Date.now() + 1800000).toISOString() });
        if (pathname.endsWith("/providers/pippit/video-options")) return ok({
            ratios: ["16:9", "9:16"], resolutions: ["1K", "2K"], defaults: { ratio: "16:9", resolution: "1K" },
            extra: [{ key: "effort", label: "推理强度", values: ["high", "low"], default: "low" }],
        });
        if (pathname.endsWith("/providers/dreamina/video-options")) return ok({
            ratios: ["16:9", "9:16"], resolutions: ["720p", "1080p"], durations: [5, 8], defaults: { ratio: "16:9", durationSeconds: 5 },
        });
        if (pathname.endsWith("/providers/libtv/video-options")) return ok({ extra: [{ key: "speed", label: "语速", range: { min: 0.5, max: 2, step: 0.1 }, default: "1" }] });
        if (pathname.endsWith("/assistant/status")) { statusCalls += 1; return ok(statusPayload); }
        if (pathname.endsWith("/assistant/sessions") && req.method === "GET") return ok({ currentSessionId: "s1", sessions: sessionSummaries });
        if (pathname.includes("/assistant/sessions/") && req.method === "DELETE") {
            const deletedId = decodeURIComponent(pathname.split("/").pop() || "");
            sessionSummaries = sessionSummaries.filter(item => item.sessionId !== deletedId);
            return ok({ deleted: true, sessionId: deletedId, currentSessionId: "s1" });
        }
        if (pathname.endsWith("/assistant/history")) {
            historyCalls += 1;
            if (holdHistory) await holdHistory();
            if (failHistoryStatus > 0) {
                return Response.json({ code: failHistoryStatus, reason: "host_unreachable", msg: "host unreachable" }, { status: failHistoryStatus });
            }
            return ok({ sessionId: "s1", turns, ...(pausedTurnReason ? { pausedTurnReason } : {}), active: running && !cancelled ? { turnId: "busy", userText: "继续创作", permissionMode: activePermissionMode, selectedNodeIds: [], attachments: [], skills: [], supplements: [], status: "running", createdAt: "2026-10-08" } : null });
        }
        if (pathname.endsWith("/assistant/steer")) { supplements.push(await req.json()); return ok({ accepted: true }); }
        if (pathname.endsWith("/assistant/cancel")) { cancelled = true; running = false; return ok({ accepted: true }); }
        if (pathname.includes("/specialists/") && pathname.endsWith("/undo") && onSpecialistUndo) {
            return onSpecialistUndo(pathname, await req.json());
        }
        if (pathname.includes("/assistant/turns/") && pathname.endsWith("/undo")) {
            undoRequests.push(await req.json());
            if (rejectNextUndo) { rejectNextUndo = false; return Response.json({ code: 409, reason: "canvas_changed_since_turn" }, { status: 409 }); }
            return ok({ revision: 3 });
        }
        if (pathname.endsWith("/assistant/chat")) {
            const body = await req.json(); chats.push(body);
            if (onGoalChat && body.agentMode === "super") return onGoalChat(body.message);
            const mainChange = { revisionBefore: 1, revisionAfter: 2, createdNodeIds: ["main-new"], updatedNodeIds: [], deletedNodeIds: ["gone"], createdEdgeIds: [], deletedEdgeIds: ["old-edge"] };
            const change = body.message === "加载历史画布改动回执" ? { ...mainChange, canvasChanges: [
                { ...mainChange, canvasId: "input-canvas", operationIds: ["op1"] },
                { revisionBefore: 4, revisionAfter: 5, createdNodeIds: ["other-new"], updatedNodeIds: [], createdEdgeIds: [], timelineUpdated: true, canvasId: "other-canvas", operationIds: ["op2"] },
            ] } : null;
            const draftsSkill = body.message?.includes("请把刚才的做法整理成可复用的技能");
            const turn = { turnId: "t" + chats.length, userText: body.message, permissionMode: body.permissionMode, selectedNodeIds: [], reply: "已读取提供的参考素材。", attachments: body.attachments, skills: body.skills,
                toolCalls: draftsSkill ? [{ tool: "skill.draft", toolCallId: "create-draft", isError: false, skillDraft: savedDraft }] : [],
                proposals: [], change, error: null, cancelled: false, createdAt: "2026-10-08" };
            turns.push(turn);
            return new Response(JSON.stringify({ type: "turn_end", ...turn }) + "\n", { headers: { "content-type": "application/x-ndjson" } });
        }
        if (pathname.startsWith("/api/")) return ok({});
        return new Response('<html><meta name="viewport" content="width=device-width"><style>:root{--background:#fff;--foreground:#222;--muted:#f4f4f4;--muted-foreground:#666;--border:#ddd;--card:#fff;--fs-body:14px;--shadow-lg:0 0 24px #5556}*{box-sizing:border-box}body{margin:0}</style><link rel="stylesheet" href="/harness.css"><div id="root"></div><script type="module" src="/harness.js"></script></html>', { headers: { "content-type": "text/html" } });
    } });
    const executablePath = [process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].find((item): item is string => Boolean(item && existsSync(item)));
    browser = await chromium.launch({ executablePath, headless: true });
}, 60000);
afterAll(async () => { await browser?.close(); server?.stop(true); if (scratch) rmSync(scratch, { recursive: true, force: true }); });
beforeEach(() => {
    registeredAssets.length = 0;
    statusPayload = { available: true };
    statusCalls = 0;
    historyCalls = 0;
    holdHistory = null;
    pausedTurnReason = undefined;
    failHistoryStatus = 0;
    sessionSummaries = [];
});

test("canvas bottom accepts text before opening the conversation and sends it as a Super Agent goal", async () => {
    const page = await browser.newPage();
    const chatCount = chats.length;
    const turnCount = turns.length;
    try {
        await page.goto(new URL("?inline", server.url.toString().replace("localhost", "127.0.0.1")).toString());
        const inline = page.getByRole("textbox", { name: "输入创作目标", exact: true });
        await page.getByLabel("输入创作目标", { exact: true }).click({ timeout: 4500 });
        expect(await inline.evaluate(element => document.activeElement === element)).toBe(true);
        await inline.fill("整理角色参考 @画布人像");
        await page.locator("[data-canvas-resource-mention-menu]").getByText("画布人像", { exact: true }).click();
        await inline.press("Shift+Enter");
        await inline.press("End");
        await page.keyboard.insertText("保留角色造型");
        expect(await page.getByRole("complementary", { name: "Cat’s TV Agent" }).count()).toBe(0);
        expect(chats).toHaveLength(0);
        await inline.press("Escape");
        await page.keyboard.press("/");
        expect(await inline.evaluate(element => document.activeElement === element)).toBe(true);
        const posted = page.waitForResponse(response => response.url().endsWith("/assistant/chat"), { timeout: 6000 });
        await inline.press("Enter");
        await posted;
        expect(chats).toHaveLength(1);
        expect(chats[0]).toMatchObject({ agentMode: "super", selectedNodeIds: ["n1"] });
        expect(chats[0].message).toContain("@[node:n1]");
        expect(chats[0].message).toContain("\n保留角色造型");
        await page.getByRole("complementary", { name: "Cat’s TV Agent" }).getByText("已读取提供的参考素材。").waitFor();
    } finally {
        chats.splice(chatCount);
        turns.splice(turnCount);
        await page.close();
    }
}, 15000);

test("node handoff sends a typed goal for exactly that card without submitting the canvas draft", async () => {
    for (const { label, kind, nodeId, action } of [
        { label: "图片", kind: "image", nodeId: "n1", action: "图片提示词" },
        { label: "视频", kind: "video", nodeId: "n2", action: "视频提示词" },
        { label: "文字", kind: "text", nodeId: "n3", action: "写这张文字卡" },
        { label: "音频", kind: "audio", nodeId: "n4", action: "配音、音乐或音效" },
    ]) {
        const page = await browser.newPage();
        const chatCount = chats.length;
        const turnCount = turns.length;
        try {
            await page.goto(new URL("?inline&handoff", server.url.toString().replace("localhost", "127.0.0.1")).toString());
            await page.getByRole("textbox", { name: "输入创作目标", exact: true }).fill("单独保留的草稿");
            const posted = page.waitForResponse(response => response.url().endsWith("/assistant/chat"), { timeout: 6000 });
            await page.getByRole("group", { name: label }).getByRole("button", { name: "交给 Agent" }).click();
            await posted;
            expect(chats.slice(chatCount)).toEqual([expect.objectContaining({ agentMode: "super", nodeHandoff: kind, selectedNodeIds: [nodeId],
                message: expect.stringContaining(action) })]);
            expect(chats.at(-1)?.message).not.toContain("单独保留的草稿");
            const main = page.getByRole("complementary", { name: "Cat’s TV Agent" });
            await main.getByText("已读取提供的参考素材。").waitFor();
            expect(await main.getByText(/关联了.*画布节点/).count()).toBe(0);
            await main.getByRole("button", { name: "关闭 Agent" }).click();
            expect(await page.getByRole("textbox", { name: "输入创作目标", exact: true }).innerText()).toBe("单独保留的草稿");
        } finally {
            chats.splice(chatCount);
            turns.splice(turnCount);
            await page.close();
        }
    }
}, 20000);

test("answering a clarification keeps the original node bound in the main conversation", async () => {
    const page = await browser.newPage();
    const chatCount = chats.length;
    const turnCount = turns.length;
    onGoalChat = message => {
        const turn = { type: "turn_end", turnId: `handoff-${chats.length}`, userText: message, agentMode: "super", nodeHandoff: "text",
            selectedNodeIds: ["n3"], toolCalls: [], proposals: [], error: null, cancelled: false, createdAt: "2026-10-08",
            reply: message === "写港口迎客语" ? "雾灯亮着。" : "很长的内部说明。<user_action>这张卡想写给谁？</user_action>" };
        turns.push(turn);
        return new Response(JSON.stringify(turn) + "\n", { headers: { "content-type": "application/x-ndjson" } });
    };
    try {
        await page.goto(new URL("?inline&handoff", server.url.toString().replace("localhost", "127.0.0.1")).toString());
        await page.getByRole("group", { name: "文字" }).getByRole("button", { name: "交给 Agent" }).click();
        const main = page.getByRole("complementary", { name: "Cat’s TV Agent" });
        await main.getByText("这张卡想写给谁？").waitFor();
        expect(await main.getByText("很长的内部说明。", { exact: false }).count()).toBe(0);
        expect(await main.getByText("继续处理「文字」").count()).toBe(0);
        expect(await main.getByText(/关联了.*画布节点/).count()).toBe(0);
        await main.getByRole("textbox").fill("写港口迎客语");
        await main.getByRole("textbox").press("Enter");
        await main.getByText("雾灯亮着。", { exact: true }).waitFor();
        expect(chats.at(-1)).toMatchObject({ message: "写港口迎客语", selectedNodeIds: ["n3"], nodeHandoff: "text" });
        expect(await main.getByText("继续处理「文字」").count()).toBe(0);
    } finally {
        onGoalChat = undefined;
        chats.splice(chatCount);
        turns.splice(turnCount);
        await page.close();
    }
}, 15000);

test("canvas composer scopes a point mark and an uploaded attachment to the same goal", async () => {
    const page = await browser.newPage();
    const chatCount = chats.length;
    const turnCount = turns.length;
    try {
        await page.goto(new URL("?inline", server.url.toString().replace("localhost", "127.0.0.1")).toString());
        await page.getByRole("button", { name: "圈画给 Agent" }).click();
        await page.mouse.click(180, 150);
        const note = page.getByRole("textbox", { name: "描述标记处" });
        await note.fill("请调暖这个位置");
        await page.getByRole("button", { name: "完成标记" }).click();
        await page.getByRole("button", { name: "移除画布标记" }).waitFor();
        const picker = page.waitForEvent("filechooser");
        await page.getByRole("button", { name: "添加画布对话附件" }).click();
        await (await picker).setFiles(scratch + "/portrait.png");
        await page.getByRole("button", { name: "移除 portrait.png" }).waitFor();
        const thumb = await editAttachment(page, "portrait.png");
        await thumb.locator("img").waitFor();
        expect(await thumb.boundingBox()).toMatchObject({ width: 32, height: 32 });
        await page.getByRole("combobox", { name: "portrait.png 的用途" }).click();
        await page.locator(".ant-select-dropdown:visible .ant-select-item-option-content").getByText("人物参考", { exact: true }).click();
        await thumb.click();
        expect(chats).toHaveLength(chatCount);
        const posted = page.waitForResponse(response => response.url().endsWith("/assistant/chat"));
        await page.getByRole("button", { name: "发送创作目标" }).click();
        await posted;
        expect(chats.at(-1)).toMatchObject({ agentMode: "super", selectedNodeIds: ["n1"], attachments: [{ name: "portrait.png", kind: "image", purpose: "character" }] });
        expect(chats.at(-1)?.message).toContain("请调暖这个位置");
        expect(chats.at(-1)?.message).toContain("@[node:n1]");
        await page.getByText("已附画布标记", { exact: true }).waitFor();
        expect(await page.getByText(/画布坐标/).count()).toBe(0);
    } finally {
        chats.splice(chatCount);
        turns.splice(turnCount);
        await page.close();
    }
}, 15000);

test("Tab inserts a suggested canvas reference from the empty composer and keeps the caret after it", async () => {
    const page = await browser.newPage();
    const chatCount = chats.length;
    const turnCount = turns.length;
    try {
        await page.goto(new URL("?inline", server.url.toString().replace("localhost", "127.0.0.1")).toString());
        const composer = page.getByRole("textbox", { name: "输入创作目标" });
        await composer.waitFor();
        await page.keyboard.press("/");
        await page.getByText("把 @画布人像 调暖一点", { exact: true }).waitFor();
        await page.keyboard.press("Tab");
        await page.keyboard.insertText("，保持原来的姿态");
        await composer.locator("[data-mention-reference-id='node:n1']").getByText("画布人像", { exact: true }).waitFor();
        const posted = page.waitForResponse(response => response.url().endsWith("/assistant/chat"), { timeout: 6000 });
        await composer.press("Enter");
        await posted;
        expect(chats.at(-1)).toMatchObject({ selectedNodeIds: ["n1"], message: "把 @[node:n1] 调暖一点，保持原来的姿态" });
    } finally {
        chats.splice(chatCount);
        turns.splice(turnCount);
        await page.close();
    }
}, 15000);

test("composer expands to show selected references and remembers only retained nodes in the submitted draft", async () => {
    const page = await browser.newPage({ reducedMotion: "reduce" });
    const chatCount = chats.length;
    const turnCount = turns.length;
    try {
        await page.goto(new URL("?inline", server.url.toString().replace("localhost", "127.0.0.1")).toString());
        const editor = page.getByRole("textbox", { name: "输入创作目标" });
        await editor.waitFor();
        const form = page.locator(".canvas-assistant-launcher");
        const width = (await form.boundingBox())!.width;
        await page.keyboard.press("/");
        await page.waitForFunction(initial => document.querySelector(".canvas-assistant-launcher")!.getBoundingClientRect().width > initial + 40, width, { timeout: 3000 });
        await page.locator("[data-node-id='n1']").click();
        await page.getByRole("button", { name: "在画布上定位 画布人像" }).waitFor({ timeout: 3000 });
        await page.locator("[data-node-id='n2']").click({ modifiers: ["Shift"] });
        const count = page.getByRole("button", { name: "已引用 2 个节点" });
        expect(await count.getAttribute("aria-expanded")).toBe("false");
        expect(await count.textContent()).toBe("");
        expect(await count.locator("svg").count()).toBe(1);
        await count.hover();
        const portrait = page.getByRole("button", { name: "在画布上定位 画布人像", exact: true });
        const video = page.getByRole("button", { name: "在画布上定位 雨夜片段", exact: true });
        await video.waitFor({ timeout: 3000 });
        const first = (await portrait.boundingBox())!;
        const second = (await video.boundingBox())!;
        expect(second.x).toBeLessThan(first.x + first.width);
        expect(await count.textContent()).toBe("2");
        expect(await video.locator(".canvas-launcher-reference-tile").evaluate(element => getComputedStyle(element).boxShadow)).toBe("none");
        const cards = page.locator(".canvas-launcher-reference-card");
        expect(await page.locator(".canvas-launcher-reference-card[data-active]").count()).toBe(0);
        const videoGlyph = video.locator(".canvas-launcher-reference-glyph");
        const restingGlyph = (await videoGlyph.boundingBox())!;
        const anchor = (await count.boundingBox())!;
        const videoCenter = second.x + second.width / 2;
        await page.mouse.move(videoCenter, anchor.y + anchor.height / 2);
        await page.mouse.move(videoCenter, second.y + second.height / 2, { steps: 12 });
        expect(await count.getAttribute("aria-expanded")).toBe("true");
        await page.waitForFunction(initialY => {
            const preview = document.querySelector("[data-node-id='n2'][data-canvas-assistant-reference-preview]");
            const glyph = document.querySelector("[data-reference-node-id='n2'] .canvas-launcher-reference-glyph");
            return preview && glyph && glyph.getBoundingClientRect().y < initialY - 4;
        }, restingGlyph.y, { timeout: 3000 });
        const activeCard = cards.filter({ has: video });
        expect(await activeCard.locator(".canvas-launcher-reference-name").textContent()).toBe("雨夜片段");
        expect(await activeCard.evaluate(element => getComputedStyle(element).zIndex)).toBe("1");
        const videoRemove = page.getByRole("button", { name: "移除引用 雨夜片段" });
        expect(await videoRemove.evaluate(element => getComputedStyle(element).pointerEvents)).toBe("auto");
        expect(await page.getByRole("button", { name: "移除引用 画布人像" }).evaluate(element => getComputedStyle(element).pointerEvents)).toBe("none");
        await page.mouse.move(15, 60);
        await video.waitFor({ state: "hidden", timeout: 3000 });
        expect(await count.locator("svg").count()).toBe(1);
        expect(await page.locator("[data-canvas-assistant-reference-preview]").count()).toBe(0);
        await count.click();
        await video.click();
        expect(await page.evaluate(() => (window as any).assistantInputFixture.locatedNodes().at(-1))).toEqual(["n2"]);
        await page.getByRole("button", { name: "移除引用 雨夜片段" }).click();
        await page.locator("[data-canvas-viewport]").click({ position: { x: 30, y: 55 } });
        await page.getByRole("button", { name: "在画布上定位 画布人像" }).waitFor({ timeout: 3000 });
        await editor.fill("用保留的人像作参考");
        const posted = page.waitForResponse(response => response.url().endsWith("/assistant/chat"), { timeout: 6000 });
        await editor.press("Enter");
        await posted;
        expect(chats.at(-1)).toMatchObject({ message: "用保留的人像作参考", selectedNodeIds: ["n1"] });
    } finally {
        chats.splice(chatCount);
        turns.splice(turnCount);
        await page.close();
    }
}, 15000);

test("the second Slash opens skill search from the composer and the chosen skill is sent", async () => {
    const page = await browser.newPage({ reducedMotion: "reduce" });
    const chatCount = chats.length;
    const turnCount = turns.length;
    const previousSkills = installedSkills;
    const longNameSkill = { ...selectedSkill, skillName: "AI短剧参考图提示词编写" };
    installedSkills = [longNameSkill];
    try {
        await page.goto(new URL("?inline&workbench", server.url.toString().replace("localhost", "127.0.0.1")).toString());
        await page.addStyleTag({ path: import.meta.dir + "/../src/styles/globals/foundation/component-tokens-and-base.css" });
        await page.addStyleTag({ path: import.meta.dir + "/../src/styles/globals/canvas/canvas-node-composer-and-mentions.css" });
        const editor = page.getByRole("textbox", { name: "输入创作目标" });
        await editor.waitFor();
        await page.locator("[data-node-id='n1']").click();
        await page.locator("[data-node-id='n2']").click({ modifiers: ["Shift"] });
        await page.keyboard.press("/");
        await page.keyboard.press("/");
        const search = page.getByRole("searchbox", { name: "搜索已安装技能" });
        await search.waitFor({ timeout: 3000 });
        const menu = page.getByRole("dialog", { name: "选择已安装技能" });
        const skill = menu.getByRole("button", { name: longNameSkill.skillName, exact: true });
        await skill.waitFor({ timeout: 3000 });
        expect(await menu.evaluate(panel => [panel, panel.closest("form")!].map(element => getComputedStyle(element).boxShadow)))
            .toEqual(["none", "none"]);
        const bounds = await menu.evaluate(panel => {
            const form = panel.closest("form")!.getBoundingClientRect();
            const popup = panel.getBoundingClientRect();
            return { left: popup.left - form.left, right: form.right - popup.right, gap: form.top - popup.bottom };
        });
        expect(bounds.left).toBeGreaterThanOrEqual(0);
        expect(bounds.right).toBeGreaterThanOrEqual(0);
        expect(bounds.gap).toBeGreaterThan(0);
        await search.fill("参考图");
        await skill.click();
        const chip = editor.locator(".canvas-resource-inline-mention.is-skill");
        await chip.waitFor();
        const send = page.getByRole("button", { name: "发送创作目标" });
        const shortInput = (await editor.boundingBox())!;
        const chipRect = (await chip.boundingBox())!;
        const inlineSend = (await send.boundingBox())!;
        expect(shortInput.y + shortInput.height - chipRect.y - chipRect.height).toBeGreaterThanOrEqual(2);
        expect(chipRect.y - shortInput.y).toBeGreaterThanOrEqual(2);
        expect(await editor.evaluate(element => element.scrollHeight - element.clientHeight)).toBe(0);
        expect(inlineSend.x).toBeGreaterThan(shortInput.x + shortInput.width);

        await page.keyboard.insertText("做三镜分镜，画面从雾里的码头开始，镜头沿岸慢慢掠过。远处一盏航标灯在夜色里忽明忽暗，请让最后一镜停在天快亮的时候。");
        const longInput = (await editor.boundingBox())!;
        expect(longInput.width).toBeGreaterThan(shortInput.width + 100);
        expect((await send.boundingBox())!.y - longInput.y - longInput.height).toBeGreaterThanOrEqual(4);
        await page.setViewportSize({ width: 390, height: 700 });
        const narrowInput = (await editor.boundingBox())!;
        expect((await send.boundingBox())!.y).toBeGreaterThanOrEqual(narrowInput.y + narrowInput.height);
        expect(await editor.evaluate(element => element.scrollWidth - element.clientWidth)).toBe(0);
        const posted = page.waitForResponse(response => response.url().endsWith("/assistant/chat"), { timeout: 6000 });
        await editor.press("Enter");
        await posted;
        expect(chats.at(-1)).toMatchObject({ selectedNodeIds: ["n1", "n2"], skills: [{ skillId: "story", versionId: "story-v1" }] });
        expect(chats.at(-1)?.message).toContain("做三镜分镜");
    } finally {
        installedSkills = previousSkills;
        chats.splice(chatCount);
        turns.splice(turnCount);
        await page.close();
    }
}, 15000);

test("holding Space transcribes to the draft, tapping or starting a space drag stays on the canvas", async () => {
    const page = await browser.newPage();
    try {
        await page.addInitScript(() => {
            let starts = 0;
            class BrowserSpeechStub {
                interimResults = false;
                onstart?: () => void;
                onresult?: (event: { results: unknown[] }) => void;
                onend?: () => void;
                start() {
                    document.documentElement.dataset.speechStarts = String(++starts);
                    this.onstart?.();
                    if (!this.interimResults) return;
                    this.onresult?.({ results: [{ isFinal: false, 0: { transcript: "港口 亮起" } }] });
                    window.addEventListener("revise-speech", () => this.onresult?.({ results: [
                        { isFinal: true, 0: { transcript: "港口" } },
                        { isFinal: false, 0: { transcript: "亮了" } },
                    ] }), { once: true });
                }
                stop() {
                    const first = { isFinal: true, 0: { transcript: "港口" } };
                    const second = { isFinal: true, 0: { transcript: "亮起来" } };
                    this.onresult?.({ results: [first] });
                    this.onresult?.({ results: [first, second] });
                    this.onend?.();
                }
                abort() { this.onend?.(); }
            }
            Object.defineProperty(window, "SpeechRecognition", { value: BrowserSpeechStub });
        });
        await page.goto(new URL("?inline&nodeDictation", server.url.toString().replace("localhost", "127.0.0.1")).toString());
        const composer = page.getByRole("textbox", { name: "输入创作目标" });
        await composer.waitFor();
        await page.keyboard.press("Space");
        await page.keyboard.down("Space");
        await page.mouse.click(180, 150);
        await page.keyboard.up("Space");
        expect(await page.locator("html").getAttribute("data-speech-starts")).toBeNull();
        await page.keyboard.down("Space");
        await page.getByText("正在听写", { exact: true }).waitFor();
        await page.waitForFunction(() => document.querySelector(".canvas-assistant-launcher-input")?.textContent === "港口 亮起");
        await page.evaluate(() => { window.dispatchEvent(new Event("revise-speech")); });
        await page.waitForFunction(() => document.querySelector(".canvas-assistant-launcher-input")?.textContent === "港口 亮了");
        await page.keyboard.up("Space");
        await page.waitForFunction(() => document.querySelector(".canvas-assistant-launcher-input")?.textContent === "港口 亮起来");
        expect(await page.locator("html").getAttribute("data-speech-starts")).toBe("1");
        expect(await page.getByRole("complementary", { name: "Cat’s TV Agent" }).count()).toBe(0);

        await page.locator("[data-node-id='n1']").click();
        const videoStarter = page.locator("[data-canvas-node-voice-target='n2']");
        await videoStarter.getByText("空格", { exact: true }).waitFor();
        await videoStarter.getByText("或双击写提示词", { exact: true }).waitFor();
        await videoStarter.hover();
        await page.keyboard.down("Space");
        await page.getByText("正在听写", { exact: true }).waitFor();
        await page.keyboard.up("Space");
        await page.waitForFunction(() => document.querySelector(".canvas-assistant-launcher-input")?.textContent === "港口 亮起来 港口 亮起来");
        await page.getByRole("button", { name: "在画布上定位 雨夜片段", exact: true }).waitFor();
        expect(await page.getByRole("button", { name: "在画布上定位 画布人像", exact: true }).count()).toBe(0);
        expect(await page.locator("html").getAttribute("data-speech-starts")).toBe("2");

        await page.locator("[data-node-id='n2']").click({ position: { x: 5, y: 5 } });
        await page.locator("[data-node-id='n1']").click();
        await page.getByRole("button", { name: "在画布上定位 雨夜片段", exact: true }).waitFor();
        expect(await page.getByRole("button", { name: "在画布上定位 画布人像", exact: true }).count()).toBe(0);

        await videoStarter.getByRole("button", { name: "交给 Agent", exact: true }).focus();
        await page.keyboard.down("Space");
        await page.getByText("正在听写", { exact: true }).waitFor();
        await page.keyboard.up("Space");
        await page.waitForFunction(() => document.querySelector(".canvas-assistant-launcher-input")?.textContent === "港口 亮起来 港口 亮起来 港口 亮起来");
        expect(await page.locator("html").getAttribute("data-speech-starts")).toBe("3");
        expect(await page.getByRole("complementary", { name: "Cat’s TV Agent" }).count()).toBe(0);

        await videoStarter.getByRole("button", { name: "交给 Agent", exact: true }).focus();
        await page.keyboard.down("Space");
        await page.waitForFunction(() => document.querySelector(".canvas-assistant-launcher-input")?.textContent?.endsWith("港口 亮起"));
        await page.keyboard.press("Escape");
        await page.keyboard.up("Space");
        await page.waitForFunction(() => document.querySelector(".canvas-assistant-launcher-input")?.textContent === "港口 亮起来 港口 亮起来 港口 亮起来");
    } finally { await page.close(); }
}, 15000);

async function chooseAddAction(page: Page, name: "技能" | "上传附件" | "从画布添加" | "添加本地文件夹") {
    await page.getByRole("button", { name: "添加参考素材", exact: true }).click();
    await page.getByRole("menuitem", { name, exact: true }).click();
}

async function editAttachment(page: Page, name: string) {
    const thumbnail = page.getByRole("button", { name: `附件设置 ${name}`, exact: true });
    await thumbnail.click();
    await page.getByRole("combobox", { name: `${name} 的用途` }).waitFor();
    return thumbnail;
}

async function locateTask(page: Page, taskId: string, turnId?: string) {
    await page.waitForFunction(() => typeof (window as any).assistantInputFixture?.locateTask === "function");
    await page.evaluate(location => (window as any).assistantInputFixture.locateTask(location), { sessionId: "s1", taskId, turnId });
    await page.locator(`details[data-goal-discussion-task="${taskId}"][open]`).waitFor();
}

test("real Sidebar handles file, paste, drop, attachment-only, purpose/range, draft restore and busy supplement", async () => {
    const page = await browser.newPage({ viewport: { width: 390, height: 900 } }); await page.goto(new URL("?pickCanvas", server.url.toString().replace("localhost", "127.0.0.1")).toString());
    await page.waitForFunction(() => !document.querySelector<HTMLButtonElement>('button[aria-label="添加参考素材"]')?.disabled);
    const fileChooser = page.waitForEvent("filechooser");
    await chooseAddAction(page, "上传附件");
    await (await fileChooser).setFiles({ name: "portrait.jpg", mimeType: "image/jpeg", buffer: jpeg });
    const imageThumb = await editAttachment(page, "portrait.jpg");
    await page.getByText("正在读取预览…", { exact: true }).waitFor({ timeout: 3000 }).catch(async error => { throw new Error(error.message + " BODY " + await page.locator("body").innerText() + " MEDIA " + JSON.stringify(mediaRequests)); });
    await firstPreviewStarted;
    expect(releaseFirstPreview).not.toBeNull(); releaseFirstPreview!();
    expect(await imageThumb.boundingBox()).toMatchObject({ width: 38, height: 38 });
    await imageThumb.locator("img").waitFor();
    await page.waitForFunction(() => { const image = document.querySelector<HTMLImageElement>('img[alt="portrait.jpg"]'); return image?.src.startsWith("blob:") && image.complete && image.naturalWidth === 64; });
    expect(mediaRequests.some(item => item.token === "synthetic-desktop-preview" && item.path.includes("proxy=1"))).toBe(true);
    await page.getByRole("combobox", { name: "portrait.jpg 的用途" }).click();
    await page.locator('.ant-select-dropdown:visible .ant-select-item-option-content').getByText("首帧", { exact: true }).waitFor();
    const imagePurposes = await (await page.waitForFunction(() => { const labels = [...document.querySelectorAll(".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option-content")].map(item => item.textContent); return labels.length === 6 ? labels : null; })).jsonValue();
    expect(imagePurposes).toContain("首帧"); expect(imagePurposes).toContain("人物参考");
    expect(imagePurposes).not.toContain("声音参考"); expect(imagePurposes).not.toContain("节奏参考");
    await page.getByRole("combobox", { name: "portrait.jpg 的用途" }).press("Escape");
    await chooseAddAction(page, "技能"); await page.getByRole("button", { name: "分镜 · 1.0", exact: true }).click();
    await page.getByRole("button", { name: "发送", exact: true }).click();
    await page.getByText("已读取提供的参考素材。", { exact: true }).waitFor();
    expect(chats[0]?.message).toBe(""); expect(chats[0]?.attachments[0]?.assetId).toBeDefined();
    expect(chats[0]?.references).toEqual([{ kind: "asset", id: chats[0]?.attachments[0]?.assetId }]);
    expect(chats[0]?.skills).toEqual([{ skillId: "story", versionId: "story-v1", contentHash: "a".repeat(64) }]);
    await page.evaluate(bytes => { const transfer = new DataTransfer(); transfer.items.add(new File([new Uint8Array(bytes)], "paste.png", { type: "image/png" })); document.querySelector('.canvas-assistant-composer')!.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, clipboardData: transfer })); }, [...png]);
    await page.getByRole("button", { name: "附件设置 paste.png" }).waitFor();
    await page.evaluate(bytes => { const transfer = new DataTransfer(); transfer.items.add(new File([new Uint8Array(bytes)], "motion.mp4", { type: "video/mp4" })); document.querySelector('.canvas-assistant-composer')!.dispatchEvent(new DragEvent("drop", { bubbles: true, dataTransfer: transfer })); }, [...video]);
    const videoThumb = await editAttachment(page, "motion.mp4");
    await videoThumb.locator("img").waitFor();
    await page.waitForFunction(() => { const video = document.querySelector<HTMLVideoElement>('video[aria-label="motion.mp4"]'); return video?.src.startsWith("blob:") && video.readyState >= 1 && video.videoWidth === 64; });
    expect(mediaRequests.some(item => item.path.includes("variant=playback") && item.token === "synthetic-desktop-preview")).toBe(true);
    await page.getByRole("combobox", { name: "motion.mp4 的用途" }).click(); await page.locator('.ant-select-item-option-content').getByText("运镜参考", { exact: true }).click();
    await page.getByRole("spinbutton", { name: "motion.mp4 起始秒" }).fill("0"); await page.getByRole("spinbutton", { name: "motion.mp4 结束秒" }).fill("0.2");
    await page.getByRole("spinbutton", { name: "motion.mp4 结束秒" }).press("Tab");
    await page.waitForFunction(async () => (await (window as any).assistantInputFixture.draft())?.attachments.some((item: any) => item.name === "motion.mp4" && item.end === 0.2));
    await page.setViewportSize({ width: 860, height: 900 });
    await page.reload(); await editAttachment(page, "motion.mp4");
    expect(await page.getByRole("spinbutton", { name: "motion.mp4 结束秒" }).inputValue()).toBe("0.2");
    await chooseAddAction(page, "从画布添加");
    const portrait = page.locator("[data-canvas-editor][data-reference-picking] [data-node-id=n1]");
    await portrait.click();
    expect(await page.locator("[data-node-id=n1]").getAttribute("aria-pressed")).toBe("false");
    await page.getByRole("button", { name: "附件设置 画布人像" }).waitFor();
    await page.getByRole("button", { name: "退出从画布添加" }).click();
    await page.getByRole("button", { name: "发送", exact: true }).click();
    await page.waitForFunction(() => document.querySelectorAll('.canvas-assistant-log .canvas-assistant-reply').length === 2);
    expect(chats[1]?.attachments.some((item: any) => item.name === "motion.mp4" && item.purpose === "motion" && item.end === 0.2)).toBe(true);
    expect(chats[1]?.attachments.some((item: any) => item.nodeId === "n1" && item.resourceId === "existing")).toBe(true);
    running = true; await page.reload(); await page.getByRole("button", { name: "停止", exact: true }).waitFor();
    await page.getByLabel("添加参考素材文件").setInputFiles({ name: "beat.wav", mimeType: "audio/wav", buffer: wav });
    await editAttachment(page, "beat.wav");
    await page.waitForFunction(() => { const audio = document.querySelector<HTMLAudioElement>('audio[aria-label="beat.wav"]'); return audio?.src.startsWith("blob:") && audio.readyState >= 1; });
    expect(mediaRequests.every(item => item.token === "synthetic-desktop-preview")).toBe(true);
    await page.getByRole("combobox", { name: "beat.wav 的用途" }).click();
    await page.locator('.ant-select-dropdown:visible .ant-select-item-option-content').getByText("声音参考", { exact: true }).waitFor();
    const audioPurposes = await (await page.waitForFunction(() => { const labels = [...document.querySelectorAll(".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option-content")].map(item => item.textContent); return labels.length === 3 ? labels : null; })).jsonValue();
    expect(audioPurposes).toEqual(["仅分析", "节奏参考", "声音参考"]);
    expect(audioPurposes).not.toContain("首帧"); expect(audioPurposes).not.toContain("人物参考");
    await page.locator('.ant-select-dropdown:visible .ant-select-item-option-content').getByText("声音参考", { exact: true }).click();
    await page.getByRole("button", { name: /^补\s*充$/ }).click({ timeout: 8000 }).catch(async error => { throw new Error(error.message + " UI " + await page.locator('body').innerText()); }); await page.getByText("助手已收到补充要求。", { exact: true }).waitFor({ timeout: 8000 });
    expect(supplements).toHaveLength(1); expect(supplements[0]?.message).toBe(""); expect(supplements[0]?.attachments[0]?.kind).toBe("audio"); expect(supplements[0]?.attachments[0]?.purpose).toBe("sound");
    expect(chats).toHaveLength(2);
    running = false;
    turns.push({ turnId: "busy", userText: "继续创作", selectedNodeIds: [], reply: "补充的音频已加入本次创作。", attachments: [], skills: [], supplements: [], supplementInputs: supplements.map(item => ({ message: item.message, attachments: item.attachments, skills: item.skills })), toolCalls: [], proposals: [], change: null, error: null, cancelled: false, createdAt: "2026-10-08" });
    await page.getByText("补充的音频已加入本次创作。", { exact: true }).waitFor({ timeout: 8000 });
    expect(await page.getByRole("button", { name: "停止", exact: true }).count()).toBe(0);
    expect(chats).toHaveLength(2);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    const sent = page.getByRole("button", { name: "预览附件 beat.wav" });
    expect(await sent.boundingBox()).toMatchObject({ width: 54, height: 54 });
    await sent.click();
    const preview = page.getByRole("dialog", { name: "预览附件 beat.wav" });
    await preview.getByText("声音参考", { exact: true }).waitFor();
    await preview.locator("audio").waitFor();
    expect(await preview.getByRole("combobox").count()).toBe(0);
    await page.close();
    // 这条用例串了文件、粘贴、拖放和草稿恢复；机器繁忙时 30 秒会不够，超时会被 bun 杀掉
    // 共享浏览器，连累同文件其余用例，所以和其他重用例一样给 60 秒。
}, 60000);

test("choosing a folder uploads only checked media after confirmation", async () => {
    const page = await browser.newPage();
    page.setDefaultTimeout(4500);
    try {
        const before = uploadMetadata.length;
        await page.goto(server.url.toString().replace("localhost", "127.0.0.1"));
        const picker = page.waitForEvent("filechooser");
        await chooseAddAction(page, "添加本地文件夹");
        await (await picker).setFiles(scratch);
        const dialog = page.getByRole("dialog", { name: "添加本地文件夹" });
        await dialog.getByRole("checkbox", { name: /portrait.png$/ }).waitFor();
        expect(await dialog.getByRole("checkbox").count()).toBe(5);
        for (const box of await dialog.getByRole("checkbox").all()) await box.uncheck();
        await dialog.getByRole("checkbox", { name: /portrait.png$/ }).check();
        expect(uploadMetadata.length).toBe(before);
        await dialog.getByRole("button", { name: /添加素材/ }).click();
        await page.getByRole("button", { name: "附件设置 portrait.png" }).waitFor();
        expect(uploadMetadata.slice(before).map(file => file.name)).toEqual(["portrait.png"]);
    } finally { await page.close(); }
}, 18_000);

test("closing Super Agent during upload preserves the completed attachment in this canvas draft", async () => {
    const page = await browser.newPage();
    const { promise, resolve } = Promise.withResolvers<void>();
    try {
        await page.route("**/api/resources", async route => {
            if (route.request().method() === "POST") await promise;
            await route.continue();
        });
        page.setDefaultTimeout(4500);
        await page.goto(new URL("?workbench", server.url.toString().replace("localhost", "127.0.0.1")).href);
        const choose = page.waitForEvent("filechooser");
        await chooseAddAction(page, "上传附件");
        const started = page.waitForRequest(request => request.url().endsWith("/api/resources") && request.method() === "POST");
        await (await choose).setFiles({ name: "hidden-upload.png", mimeType: "image/png", buffer: png });
        await started;
        await page.getByRole("button", { name: "关闭 Agent" }).click();
        const panel = page.locator(".canvas-assistant-sidebar");
        await panel.waitFor({ state: "hidden" });
        resolve();
        await panel.waitFor({ state: "detached" });
        await page.waitForFunction(async () => (await (window as any).assistantInputFixture.draft())?.attachments[0]?.name === "hidden-upload.png");
        await page.reload();
        const launcher = page.getByRole("button", { name: "打开 Super Agent" });
        await launcher.click();
        await page.getByRole("button", { name: "附件设置 hidden-upload.png" }).waitFor();
        expect(await page.getByRole("complementary", { name: "Cat’s TV Agent" }).isVisible()).toBe(true);
        expect(await launcher.isVisible()).toBe(false);
    } finally { resolve(); await page.close(); }
}, 20_000);

test("asset registration failure remains unsent; explicit upload retry keeps its idempotency key and invalid range blocks send", async () => {
    const page = await browser.newPage({ viewport: { width: 390, height: 900 } });
    await page.goto(server.url.toString().replace("localhost", "127.0.0.1"));
    await page.waitForFunction(() => !document.querySelector<HTMLButtonElement>('button[aria-label="添加参考素材"]')?.disabled);
    const before = chats.length, firstKey = uploadKeys.length;
    failNextAsset = true;
    await page.getByLabel("添加参考素材文件").setInputFiles({ name: "retry.png", mimeType: "image/png", buffer: png });
    await page.getByRole("button", { name: "重试上传", exact: true }).waitFor();
    expect(await page.evaluate(() => (window as any).assistantInputFixture.assets())).toEqual([]);
    expect(await page.evaluate(() => (window as any).assistantInputFixture.libraryInvalidated())).toBe(false);
    expect(await page.getByRole("button", { name: "发送", exact: true }).isDisabled()).toBe(true);
    expect(chats).toHaveLength(before);
    await page.getByRole("button", { name: "重试上传", exact: true }).click();
    await page.getByRole("button", { name: "附件设置 retry.png" }).waitFor();
    expect(uploadKeys[firstKey]).not.toBe(""); expect(uploadKeys[firstKey + 1]).toBe(uploadKeys[firstKey]);
    await page.getByLabel("添加参考素材文件").setInputFiles({ name: "range.wav", mimeType: "audio/wav", buffer: wav });
    await editAttachment(page, "range.wav");
    await page.getByRole("spinbutton", { name: "range.wav 结束秒" }).fill("3");
    await page.getByText("结束时间超过素材时长", { exact: true }).waitFor();
    expect(await page.getByRole("button", { name: "发送", exact: true }).isDisabled()).toBe(true);
    expect(chats).toHaveLength(before);
    await page.waitForFunction(async () => (await (window as any).assistantInputFixture.draft())?.attachments.some((item: any) => item.name === "range.wav" && item.end === 3));
    await page.evaluate(() => new Promise<void>((resolve, reject) => {
        const opening = indexedDB.open("catstv-assistant-input");
        opening.onerror = () => reject(opening.error);
        opening.onsuccess = () => {
            const database = opening.result, transaction = database.transaction("drafts", "readwrite"), store = transaction.objectStore("drafts");
            const read = store.get("guest:input-canvas");
            read.onsuccess = () => { const draft = read.result; draft.attachments.find((item: { kind: string }) => item.kind === "audio").purpose = "first-frame"; store.put(draft, "guest:input-canvas"); };
            transaction.oncomplete = () => { database.close(); resolve(); };
            transaction.onerror = () => reject(transaction.error);
        };
    }));
    await page.reload();
    await editAttachment(page, "range.wav");
    const legacy = page.locator('.canvas-assistant-attachment').filter({ hasText: "range.wav" });
    await legacy.locator('.ant-select').getByText("首帧", { exact: true }).waitFor({ timeout: 4000 }).catch(async error => { throw new Error(error.message + " UI " + await page.locator("body").innerText()); });
    expect(await legacy.locator('.ant-select').innerText()).toBe("首帧");
    await page.getByRole("combobox", { name: "range.wav 的用途" }).click();
    await page.locator('.ant-select-dropdown:visible .ant-select-item-option-content').getByText("声音参考", { exact: true }).waitFor();
    expect(await (await page.waitForFunction(() => { const labels = [...document.querySelectorAll(".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option-content")].map(item => item.textContent); return labels.length === 3 ? labels : null; })).jsonValue()).toEqual(["仅分析", "节奏参考", "声音参考"]);
    await page.getByRole("combobox", { name: "range.wav 的用途" }).press("Escape");
    await page.waitForFunction(async () => (await (window as any).assistantInputFixture.draft())?.attachments.some((item: any) => item.name === "range.wav" && item.purpose === "first-frame"));
    expect(await legacy.locator('.ant-select').innerText()).toBe("首帧");
    await page.close();
}, 15000);

test("native-local Sidebar publishes accepted uploads for immediate @ reuse, and removal preserves ownership", async () => {
    const page = await browser.newPage({ viewport: { width: 390, height: 900 } });
    await page.goto(server.url.toString().replace("localhost", "127.0.0.1"));
    await page.waitForFunction(() => !document.querySelector<HTMLButtonElement>('button[aria-label="添加参考素材"]')?.disabled);
    expect(await page.evaluate(() => (window as any).assistantInputFixture.nativeLocal())).toBe(true);
    await page.getByLabel("添加参考素材文件").setInputFiles({ name: "reuse.jpg", mimeType: "image/jpeg", buffer: jpeg });
    const thumb = page.getByRole("button", { name: "附件设置 reuse.jpg" });
    await thumb.waitFor();
    const registered = await page.evaluate(() => (window as any).assistantInputFixture.assets());
    expect(registered).toHaveLength(1);
    expect(registered[0]).toMatchObject({ title: "reuse.jpg", kind: "image" });
    expect(registered[0].data).toMatchObject({ width: 64, height: 48 });
    expect(registeredAssets.find(asset => asset.id === registered[0].id)?.data).toEqual(registered[0].data);
    expect(uploadMetadata.find(upload => upload.name === "reuse.jpg")).toMatchObject({ width: "64", height: "48" });
    expect(await page.evaluate(() => (window as any).assistantInputFixture.libraryInvalidated())).toBe(true);
    await thumb.hover();
    await page.getByRole("button", { name: "移除 reuse.jpg", exact: true }).click();
    expect(await page.evaluate(() => (window as any).assistantInputFixture.assets())).toEqual(registered);
    await page.getByRole("textbox", { name: "给助手的消息" }).fill("@reuse");
    await page.locator('.canvas-resource-mention-item').getByText("reuse.jpg", { exact: true }).click();
    const before = chats.length;
    const sent = page.waitForResponse(response => response.url().endsWith("/assistant/chat"));
    await page.getByRole("button", { name: "发送", exact: true }).click();
    await sent;
    await page.getByText("已读取提供的参考素材。", { exact: true }).last().waitFor();
    expect(chats).toHaveLength(before + 1);
    expect(chats[before]?.message).toContain(`@[asset:${registered[0].id}]`);
    expect(chats[before]?.references).toEqual([{ kind: "asset", id: registered[0].id }]);
    expect(chats[before]?.attachments).toBeUndefined();

    await page.close();
}, 15000);

test("missing resource duration is recovered from a real twelve-second WAV for registration, draft and range validation", async () => {
    const page = await browser.newPage({ viewport: { width: 390, height: 900 } });
    await page.goto(server.url.toString().replace("localhost", "127.0.0.1"));
    await page.waitForFunction(() => !document.querySelector<HTMLButtonElement>('button[aria-label="添加参考素材"]')?.disabled);
    await page.getByLabel("添加参考素材文件").setInputFiles({ name: "twelve-seconds.wav", mimeType: "audio/wav", buffer: longWav });
    await editAttachment(page, "twelve-seconds.wav");
    await page.waitForFunction(async () => (await (window as any).assistantInputFixture.draft())?.attachments.some((item: any) => item.name === "twelve-seconds.wav" && item.durationMs === 12000));
    expect(uploadMetadata.find(upload => upload.name === "twelve-seconds.wav")?.durationMs).toBe("12000");
    const draft = await page.evaluate(() => (window as any).assistantInputFixture.draft());
    expect(draft.attachments[0].durationMs).toBe(12000);
    expect(registeredAssets.find(asset => asset.title === "twelve-seconds.wav")?.data.durationMs).toBe(12000);
    expect((await page.evaluate(() => (window as any).assistantInputFixture.assets()))[0].data.durationMs).toBe(12000);
    const before = chats.length;
    await page.getByRole("spinbutton", { name: "twelve-seconds.wav 结束秒" }).fill("12.1");
    await page.getByText("结束时间超过素材时长", { exact: true }).waitFor();
    expect(await page.getByRole("button", { name: "发送", exact: true }).isDisabled()).toBe(true);
    expect(chats).toHaveLength(before);
    await page.close();
}, 15000);

test("Super Agent always sends with current-canvas access and has no permission selector", async () => {
    running = false; cancelled = false;
    const page = await browser.newPage({ viewport: { width: 390, height: 900 } });
    try {
        await page.goto(server.url.toString().replace("localhost", "127.0.0.1"));
        const composer = page.locator(".canvas-assistant-composer");
        const input = composer.getByRole("textbox", { name: "给助手的消息" });
        await input.waitFor();
        expect(await composer.getByRole("combobox", { name: "助手权限" }).count()).toBe(0);
        await input.fill("分析当前画布");
        const sent = page.waitForResponse(response => response.url().endsWith("/assistant/chat"));
        await composer.getByRole("button", { name: "发送", exact: true }).click(); await sent;
        expect(chats.at(-1)?.agentMode).toBe("super");
        expect(chats.at(-1)?.permissionMode).toBe("canvas");
        await page.waitForFunction(() => {
            const panel = document.querySelector(".canvas-assistant-sidebar");
            return panel && panel.getAnimations().every(animation => animation.playState !== "running");
        });
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    } finally { await page.close(); }
}, 15000);

test("the unified conversation selects a skill with Slash and exports a confirmed private draft", async () => {
    const page = await browser.newPage({ acceptDownloads: true, reducedMotion: "reduce" });
    const chatCount = chats.length;
    const turnCount = turns.length;
    const previousSkills = installedSkills;
    installedSkills = [selectedSkill];
    try {
        await page.goto(server.url.toString().replace("localhost", "127.0.0.1"));
        const editor = page.getByRole("textbox", { name: "给助手的消息" });
        await editor.click();
        await page.keyboard.press("/");
        await page.getByRole("button", { name: "分镜 · 1.0" }).waitFor({ timeout: 4000 });
        await page.keyboard.insertText("分镜");
        await editor.press("Enter");
        expect(chats).toHaveLength(chatCount);
        await page.getByRole("button", { name: /移除技能 分镜/ }).waitFor({ timeout: 4000 });
        await chooseAddAction(page, "技能");
        await page.getByRole("button", { name: "做成技能" }).click();
        await page.getByRole("button", { name: "发送", exact: true }).click();
        const receipt = page.getByRole("region", { name: "已保存为私人技能" });
        await receipt.getByText(savedDraft.skillName).waitFor({ timeout: 6000 });
        expect(chats.at(-1)).toMatchObject({ agentMode: "super", skills: [{ skillId: "story", versionId: "story-v1" }] });
        expect(await receipt.getByRole("link", { name: "查看或编辑技能" }).getAttribute("href")).toBe("/tools?tab=skills&skillTab=mine&localSkillId=saved-draft");
        const downloaded = page.waitForEvent("download");
        await receipt.getByRole("button", { name: "导出技能包" }).click();
        const archive = await downloaded;
        expect(archive.suggestedFilename()).toBe("光影复盘.zip");
        const files = await readZip(Bun.file((await archive.path())!));
        expect(await files.get("SKILL.md")?.text()).toBe(skillMarkdown);
        await page.getByRole("button", { name: "引用回复" }).last().click();
        expect(await editor.textContent()).toContain("> 已读取提供的参考素材。");
    } finally {
        chats.splice(chatCount);
        turns.splice(turnCount);
        installedSkills = previousSkills;
        await page.close();
    }
}, 18000);

async function saveAudioPreference(page: Page) {
    const prefs = page.getByRole("dialog", { name: "本对话生成偏好" });
    await prefs.getByRole("combobox", { name: "配音模型" }).click();
    await page.getByRole("option", { name: "偏好声音" }).click();
    await prefs.getByRole("button", { name: "保存偏好" }).click();
    await prefs.waitFor({ state: "hidden" });
}

test("saved native media prefetch only selected models, share audio specs and never block on a slow provider", async () => {
    const page = await browser.newPage();
    const chatCount = chats.length;
    const turnCount = turns.length;
    let release!: () => void;
    const slow = new Promise<void>(resolve => { release = resolve; });
    try {
        const reads: string[] = [];
        await page.route("**/providers/*/video-options?*", async route => {
            const url = new URL(route.request().url());
            const kind = url.searchParams.get("kind");
            reads.push(kind + "/" + url.searchParams.get("model"));
            if (kind === "audio") await slow;
            return route.fulfill({ json: { code: 0, data: kind === "image" ? { ratios: ["16:9"], defaults: { ratio: "16:9" } } : {
                ratios: ["16:9", "9:16"], durations: [5], resolutions: ["720p"], defaults: { ratio: "16:9", resolution: "720p", durationSeconds: 5 },
            } } });
        });
        const loaded = page.waitForResponse(r => r.url().includes("/providers/dreamina/video-options"), { timeout: 5000 });
        await page.goto(new URL("?savedMedia", server.url.toString().replace("localhost", "127.0.0.1")).toString());
        await (await loaded).finished();
        const editor = page.getByRole("textbox", { name: "给助手的消息" });
        await editor.fill("生成一段5秒的视频，海边灯塔。");
        const posted = page.waitForResponse(r => r.url().endsWith("/assistant/chat"), { timeout: 4000 });
        await editor.press("Enter");
        await posted;
        expect(reads.sort()).toEqual(["audio/sound", "image/studio/art", "video/movie"]);
        expect(chats.at(-1)?.generationPreferences).toMatchObject({
            image: { model: "local-lovart::studio/art", size: "16:9" },
            video: { model: "local-dreamina::movie", size: "9:16", resolution: "720p", durationSeconds: 5 },
            music: { model: "local-libtv::sound" }, speech: { model: "local-libtv::sound", voice: "speaker" },
        });
    } finally {
        release();
        await page.close();
        chats.splice(chatCount);
        turns.splice(turnCount);
    }
}, 15000);

test("an existing 2K conversation loads omitted defaults without reopening preferences", async () => {
    const page = await browser.newPage();
    const chatCount = chats.length;
    const turnCount = turns.length;
    try {
        const loaded = page.waitForResponse(r => r.url().includes("/providers/pippit/video-options"), { timeout: 4000 });
        await page.goto(new URL("?savedImage", server.url.toString().replace("localhost", "127.0.0.1")).toString());
        await (await loaded).finished();
        const editor = page.getByRole("textbox", { name: "给助手的消息" });
        await editor.fill("帮我画一张 16:9 2K 的图片，清晨的海港");
        const posted = page.waitForResponse(r => r.url().endsWith("/assistant/chat"));
        await editor.press("Enter");
        await posted;
        expect(chats.at(-1)?.generationPreferences?.image).toEqual({
            model: "local-pippit::图片模型 2.5 Pro", size: "16:9", resolution: "2K", modelParams: { effort: "low" },
        });
    } finally {
        await page.close();
        chats.splice(chatCount);
        turns.splice(turnCount);
    }
}, 15000);

test("canvas conversation keeps independent image, video and audio choices through reload and includes them on each turn", async () => {
    const page = await browser.newPage({ reducedMotion: "reduce" });
    const chatCount = chats.length;
    const turnCount = turns.length;
    try {
        await page.goto(new URL("?generationPreferences", server.url.toString().replace("localhost", "127.0.0.1")).toString());
        await page.getByRole("button", { name: "历史对话", exact: true }).click();
        await page.getByRole("menuitem", { name: "本对话生成偏好" }).click({ timeout: 4500 });
        const prefs = page.getByRole("dialog", { name: "本对话生成偏好" });
        await prefs.getByRole("combobox", { name: "图片模型" }).click();
        await page.getByText("偏好图片", { exact: true }).last().click();
        await prefs.getByRole("combobox", { name: "视频模型" }).click();
        await page.getByText("偏好视频", { exact: true }).last().click();
        await prefs.getByRole("combobox", { name: "视频画幅" }).click();
        await page.getByText("9:16", { exact: true }).last().click();
        await prefs.getByRole("combobox", { name: "视频分辨率" }).click();
        await page.getByText("1080p", { exact: true }).last().click();
        await saveAudioPreference(page);
        await page.reload();
        for (const prompt of ["生成一张图片", "生成一段视频", "给视频生成一段配音"]) {
            const editor = page.getByRole("textbox", { name: "给助手的消息" });
            await editor.fill(prompt);
            const posted = page.waitForResponse(response => response.url().endsWith("/assistant/chat"));
            await editor.press("Enter");
            await posted;
            expect(chats.at(-1)?.message).toBe(prompt);
            expect(chats.at(-1)?.generationPreferences).toMatchObject({
                image: { model: "prefs-fixture::偏好图片", size: expect.any(String) },
                video: { model: "prefs-fixture::偏好视频", size: "9:16", resolution: "1080p" },
                speech: { model: "prefs-fixture::偏好声音" },
            });
            await page.getByText("已读取提供的参考素材。").last().waitFor();
        }
        await page.goto(new URL("?generationPreferences&otherCanvas", server.url.toString().replace("localhost", "127.0.0.1")).toString());
        const editor = page.getByRole("textbox", { name: "给助手的消息" });
        await editor.fill("在另一张画布生成");
        const posted = page.waitForResponse(response => response.url().endsWith("/assistant/chat"));
        await editor.press("Enter");
        await posted;
        expect(chats.at(-1)?.generationPreferences).toBeUndefined();
    } finally {
        chats.splice(chatCount);
        turns.splice(turnCount);
        await page.close();
    }
}, 20000);

test("Chat edits a poster idea and sends a canvas portrait with an independent audio preference", async () => {
    const page = await browser.newPage({ reducedMotion: "reduce" });
    const chatCount = chats.length;
    const history = turns.splice(0);
    try {
        await page.goto(new URL("?chat&generationPreferences", server.url.toString().replace("localhost", "127.0.0.1")).toString());
        await page.getByRole("button", { name: "设计海报" }).click();
        const editor = page.getByRole("textbox", { name: "给助手的消息" });
        await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "给助手的消息");
        const prompt = await editor.innerText();
        expect(prompt).toContain("海报");
        const detail = "夏日音乐节，再为文案生成一段配音。";
        await page.keyboard.insertText(detail);
        await chooseAddAction(page, "从画布添加");
        await page.getByRole("dialog", { name: "从画布添加" }).getByRole("button", { name: "画布人像" }).click();
        await page.getByRole("button", { name: "附件设置 画布人像" }).waitFor();
        await page.getByRole("button", { name: "生成模型", exact: true }).click();
        await saveAudioPreference(page);
        expect(chats).toHaveLength(chatCount);
        const posted = page.waitForResponse(response => response.url().endsWith("/assistant/chat"));
        await editor.press("Enter");
        await posted;
        await page.getByText("已读取提供的参考素材。", { exact: true }).waitFor();
        expect(chats).toHaveLength(chatCount + 1);
        expect(chats.at(-1)).toMatchObject({
            agentMode: "super",
            message: prompt + detail,
            attachments: [{ nodeId: "n1", resourceId: "existing", kind: "image" }],
        });
        expect(chats.at(-1)?.generationPreferences).toEqual({ speech: { model: "prefs-fixture::偏好声音" } });
    } finally {
        chats.splice(chatCount);
        turns.splice(0, turns.length, ...history);
        await page.close();
    }
}, 20000);

test("Chat routes three audio roles in one turn and only sends voice for speech", async () => {
    const page = await browser.newPage({ reducedMotion: "reduce" });
    const history = turns.splice(0);
    turns.push({
        agentMode: "super", turnId: "sounds", userText: "做背景音乐、音效、配音", reply: "请确认。",
        selectedNodeIds: [], toolCalls: [], proposals: [], error: null, cancelled: false,
        nativeMedia: {
            music: { model: "local-google-flow::Lyria" },
            soundEffect: { model: "local-libtv::effects" },
            speech: { model: "local-libtv::speaker", voice: "abc" },
        },
        change: { revisionBefore: 1, revisionAfter: 2, createdEdgeIds: [], updatedNodeIds: [], createdNodeIds: ["sound0", "sound1", "sound2"] },
    });
    try {
        await page.goto(new URL("?chat&nativeDraft", server.url.toString().replace("localhost", "127.0.0.1")).toString());
        for (const label of ["背景音乐", "音效", "配音"]) {
            await page.getByRole("button", { name: "生成" + label, exact: true }).click({ timeout: 5000 });
        }
        expect(await page.evaluate(() => (window as any).assistantInputFixture.nativeCalls().map(({ nodeId, input }: any) =>
            [nodeId, input.provider, input.model, input.voice || "", input.request.prompt]))).toEqual([
            ["sound0", "google-flow", "Lyria", "", "轻快钢琴曲"],
            ["sound1", "libtv", "effects", "", "门铃响两声"],
            ["sound2", "libtv", "speaker", "abc", "我听见音乐和音效"],
        ]);
    } finally {
        turns.splice(0, turns.length, ...history);
        await page.close();
    }
}, 20000);

test("the canvas Super Agent shows the returned image in the same turn without another request", async () => {
    const page = await browser.newPage({ reducedMotion: "reduce" });
    const history = turns.splice(0);
    turns.push({
        agentMode: "super", turnId: "poster", userText: "生成一张雨夜海报", reply: "",
        metrics: { totalMs: 240 },
        selectedNodeIds: [], toolCalls: [], proposals: [], error: null, cancelled: false,
        nativeMedia: { image: { model: "local-codex::@default" } },
        change: { revisionBefore: 1, revisionAfter: 2, createdEdgeIds: [], updatedNodeIds: [], createdNodeIds: ["n1", "replaced"] },
    });
    try {
        await page.goto(new URL("?nativeDraft", server.url.toString().replace("localhost", "127.0.0.1")).toString());
        const results = page.getByRole("group", { name: "本轮作品" });
        const poster = results.getByRole("img", { name: "雨夜海报" });
        await poster.waitFor({ timeout: 5000 });
        expect(await poster.evaluate(async (img: HTMLImageElement) => { await img.decode(); return img.naturalWidth; })).toBe(64);
        expect(await results.getByRole("figure").count()).toBe(1);
        expect(await page.getByText("已回填画布", { exact: true }).count()).toBe(1);
        expect(await page.getByText("生成用时 1 分 27 秒", { exact: true }).count()).toBe(1);
        expect(await page.getByText("本轮处理结束", { exact: true }).count()).toBe(0);
        expect(await page.evaluate(() => (window as any).assistantInputFixture.nativeCalls())).toEqual([]);
    } finally {
        turns.splice(0, turns.length, ...history);
        await page.close();
    }
}, 20000);

test("Super Agent tracks confirmation and native generation after its draft turn settles", async () => {
    const page = await browser.newPage({ reducedMotion: "reduce" });
    const history = turns.splice(0);
    turns.push({
        agentMode: "super", turnId: "native-progress", userText: "生成视频", reply: "", metrics: { totalMs: 170 },
        selectedNodeIds: [], toolCalls: [], proposals: [], error: null, cancelled: false,
        nativeMedia: { video: { model: "local-dreamina::seedance", size: "9:16", resolution: "720p", durationSeconds: 5 } },
        change: { revisionBefore: 1, revisionAfter: 2, createdEdgeIds: [], updatedNodeIds: [], createdNodeIds: ["n2"] },
    });
    try {
        page.setDefaultTimeout(4500);
        await page.goto(new URL("?nativeDraft", server.url.toString().replace("localhost", "127.0.0.1")).toString());
        const header = page.locator(".canvas-assistant-thinking");
        const card = page.getByRole("region", { name: "视频生成确认" });
        await card.waitFor();
        expect(await header.innerText()).toContain("等待确认生成");
        await card.getByRole("button", { name: "生成视频" }).click();
        await header.getByText("等待确认费用").waitFor();
        await card.getByRole("button", { name: "确认预计 12 积分" }).click();
        await header.getByText("生成中").waitFor();
        expect(await header.locator(".assistant-dot-matrix").count()).toBe(1);
        expect(await header.innerText()).not.toContain("本轮处理结束");
        expect(await page.evaluate(() => (window as any).assistantInputFixture.nativeCalls().map((c: { action: string }) => c.action))).toEqual(["submit", "confirm"]);
    } finally {
        turns.splice(0, turns.length, ...history);
        await page.close();
    }
}, 20000);

test("Chat limits native drafts to new nodes on this canvas and waits for explicit credit confirmation", async () => {
    const page = await browser.newPage({ reducedMotion: "reduce" });
    const history = turns.splice(0);
    const base = { agentMode: "super", selectedNodeIds: [], toolCalls: [], proposals: [], error: null, cancelled: false };
    const change = { revisionBefore: 2, revisionAfter: 3, createdEdgeIds: [], updatedNodeIds: ["existing"] };
    turns.push({
        ...base, turnId: "poster", userText: "生成一张雨夜海报", reply: "海报已生成。",
        nativeMedia: { image: { model: "local-codex::@default" } },
        change: { ...change, revisionBefore: 1, revisionAfter: 2, createdNodeIds: ["n1", "replaced"] },
    }, {
        ...base, turnId: "video", userText: "制作一段视频", reply: "已准备视频草稿。",
        nativeMedia: { video: { model: "local-dreamina::seedance", size: "9:16", resolution: "720p", durationSeconds: 5 } },
        change: { ...change, createdNodeIds: ["foreign", "n2"], canvasChanges: [
            { ...change, canvasId: "other-canvas", operationIds: ["other"], createdNodeIds: ["foreign"] },
            { ...change, canvasId: "input-canvas", operationIds: ["local"], createdNodeIds: ["n2"] },
        ] },
    });
    const calls = () => page.evaluate(() => (window as any).assistantInputFixture.nativeCalls());
    try {
        await page.goto(new URL("?chat&nativeDraft", server.url.toString().replace("localhost", "127.0.0.1")).toString());
        const results = page.getByRole("group", { name: "本轮作品" });
        const poster = results.getByRole("img", { name: "雨夜海报" });
        await poster.waitFor({ timeout: 5000 });
        expect(await poster.evaluate(async (img: HTMLImageElement) => { await img.decode(); return img.naturalWidth; })).toBe(64);
        expect(await results.getByRole("figure").count()).toBe(1);
        const card = page.getByRole("region", { name: "视频生成确认" });
        await card.getByText("雨夜中的霓虹缓慢亮起").waitFor();
        expect(await page.getByRole("region", { name: /生成确认$/ }).count()).toBe(1);
        await card.getByRole("button", { name: /高级设置：9:16.*720p.*5 秒/ }).click({ timeout: 3500 });
        await page.getByLabel("即梦画幅").selectOption("16:9");
        await page.getByLabel("即梦视频时长").selectOption("8");
        await card.getByText("雨夜中的霓虹缓慢亮起").click();
        expect(await calls()).toEqual([]);
        await card.getByRole("button", { name: "生成视频" }).click();
        const approve = card.getByRole("button", { name: "确认预计 12 积分" });
        await approve.waitFor();
        const submitted = { action: "submit", nodeId: "n2", input: {
            provider: "dreamina", kind: "video", model: "seedance", ratio: "16:9", resolution: "720p", durationSeconds: 8,
            request: { prompt: "雨夜中的霓虹缓慢亮起" },
        } };
        const pending = await calls();
        expect(pending).toHaveLength(1);
        expect(pending[0]).toMatchObject(submitted);
        expect(await card.getByRole("button", { name: /高级设置/ }).count()).toBe(0);
        // A follow-up retires old draft actions but must not hide the existing quote.
        turns[1].proposalsInvalidated = true;
        turns.push({ ...base, turnId: "note", userText: "写一段文案", reply: "灯光，点亮了长街。" });
        await page.evaluate(() => (window as any).assistantInputFixture.reloadHistory());
        await page.getByText("灯光，点亮了长街。", { exact: true }).waitFor();
        await approve.click();
        await card.getByRole("status").filter({ hasText: "生成中" }).waitFor();
        expect(await calls()).toMatchObject([submitted, { action: "confirm", nodeId: "n2", run: {
            id: "video-quote", state: "awaiting_confirmation", confirmationCredits: 12,
        } }]);
    } finally {
        turns.splice(0, turns.length, ...history);
        await page.close();
    }
}, 15000);

test("canvas conversation edits its skill package and reimports the exported references and template", async () => {
    const page = await browser.newPage({ acceptDownloads: true, reducedMotion: "reduce" });
    const chatCount = chats.length;
    const turnCount = turns.length;
    const installCount = skillInstalls.length;
    const previousSkills = installedSkills;
    try {
        await page.goto(server.url.toString().replace("localhost", "127.0.0.1"));
        const editor = page.getByRole("textbox", { name: "给助手的消息" });
        await editor.fill("请把刚才的做法整理成可复用的技能");
        await editor.press("Enter");
        const card = page.getByRole("region", { name: "已保存为私人技能" });
        await card.getByRole("button", { name: "编辑技能包", exact: true }).click();
        const dialog = page.getByRole("dialog", { name: "编辑技能包" });
        await dialog.getByRole("textbox", { name: "编辑 SKILL.md" }).fill("# 光影复盘\n\n读取 references/lighting.md 和 templates/check.md。");
        await dialog.getByLabel("选择参考文件").setInputFiles({ name: "lighting.md", mimeType: "text/markdown", buffer: Buffer.from("原始参考") });
        await dialog.getByRole("textbox", { name: "编辑 references/lighting.md" }).fill("新参考：保留窗外主光。");
        await dialog.getByLabel("选择模板文件").setInputFiles({ name: "check.md", mimeType: "text/markdown", buffer: Buffer.from("镜次 | 光源") });
        await dialog.getByRole("textbox", { name: "编辑 templates/check.md" }).fill("镜次 | 光源 | 色温");
        await dialog.getByRole("button", { name: "保存技能包" }).click();
        await dialog.waitFor({ state: "hidden" });
        await page.getByRole("button", { name: "移除技能 光影复盘" }).waitFor();
        const download = page.waitForEvent("download");
        await card.getByRole("button", { name: "导出技能包" }).click();
        const portable = await download;
        const zip = readFileSync((await portable.path())!);
        await chooseAddAction(page, "技能");
        await page.getByRole("button", { name: "安装技能", exact: true }).click();
        const install = page.getByRole("dialog", { name: "安装技能" });
        await install.getByText("ZIP 技能包", { exact: true }).click();
        await install.locator('input[type="file"]').setInputFiles({ name: "光影复盘.zip", mimeType: "application/zip", buffer: zip });
        await install.getByRole("button", { name: "安装技能", exact: true }).click();
        await install.waitFor({ state: "hidden" });
        expect(await importedSkillFiles?.get("SKILL.md")?.text()).toContain("templates/check.md");
        expect(await importedSkillFiles?.get("references/lighting.md")?.text()).toBe("新参考：保留窗外主光。");
        expect(await importedSkillFiles?.get("templates/check.md")?.text()).toBe("镜次 | 光源 | 色温");
    } finally {
        editedSkillFiles = undefined;
        importedSkillFiles = undefined;
        installedSkills = previousSkills;
        skillInstalls.splice(installCount);
        chats.splice(chatCount);
        turns.splice(turnCount);
        await page.close();
    }
}, 25000);

test("external Agent connection sends only the selected client kind and permission mode", async () => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    await page.goto(server.url.toString().replace("localhost", "127.0.0.1") + "?externalAgent=1");
    await page.getByRole("button", { name: "连接外部 Agent", exact: true }).click();
    await page.getByRole("navigation", { name: "选择 Agent" }).getByRole("button", { name: /Codex/ }).click();
    const access = page.getByRole("checkbox", { name: "允许生成与编辑" });
    expect(await access.isChecked()).toBe(true);
    await access.uncheck();
    await page.getByText("只读模式下，Agent 只能查看画布和素材。", { exact: true }).waitFor();
    const connected = page.waitForResponse(response => response.request().method() === "POST" && response.url().endsWith("/agent-clients"));
    await page.getByRole("button", { name: "生成连接配置", exact: true }).click(); await connected;
    expect(externalConnections.at(-1)).toEqual({ kind: "codex", mode: "read-only" });
    const panel = page.locator(".agent-connect-panel");
    await panel.getByRole("status").filter({ hasText: "等待工具连接" }).waitFor();
    await page.screenshot({ path: "/tmp/catstv-external-agent-connect.png" });
    await page.close();
}, 15000);

test("cross-canvas receipts report every target and one atomic undo refreshes all canvases only after success", async () => {
    running = false;
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    await page.goto(server.url.toString().replace("localhost", "127.0.0.1"));
    await page.getByRole("textbox", { name: "给助手的消息" }).fill("加载历史画布改动回执");
    await page.getByRole("button", { name: "发送", exact: true }).click();
    await page.getByText("修改了 2 个画布，新建 2 个节点，删除 1 个节点，删除 1 条线，修改时间线", { exact: true }).waitFor();
    await page.getByText("撤销会恢复这 2 个画布本轮的全部改动。", { exact: true }).waitFor();
    expect(await page.evaluate(() => (window as any).assistantInputFixture.changedCanvases())).toEqual(["input-canvas", "other-canvas"]);
    await page.getByRole("button", { name: "在画布上查看", exact: true }).click();
    expect(await page.evaluate(() => (window as any).assistantInputFixture.locatedNodes())).toEqual([["main-new"]]);
    const before = undoRequests.length;
    rejectNextUndo = true;
    await page.getByRole("button", { name: "撤销这一轮", exact: true }).click();
    await page.getByText("其中一个画布后来又改过，这一轮未撤销。", { exact: true }).waitFor();
    expect(undoRequests).toHaveLength(before + 1);
    expect(await page.evaluate(() => (window as any).assistantInputFixture.changedCanvases())).toEqual(["input-canvas", "other-canvas"]);
    await page.getByRole("button", { name: "撤销这一轮", exact: true }).click();
    await page.getByText("已撤销这一轮全部画布改动", { exact: true }).waitFor();
    expect(undoRequests).toHaveLength(before + 2);
    expect(undoRequests.at(-1)).toEqual({ canvasId: "input-canvas" });
    expect(await page.evaluate(() => (window as any).assistantInputFixture.changedCanvases())).toEqual(["input-canvas", "other-canvas", "input-canvas", "other-canvas"]);
    await page.screenshot({ path: "/tmp/catstv-assistant-cross-canvas-undo.png" });
    await page.close();
}, 15000);

test("a specialist undo targets only the chosen draft and prevents another write while pending", async () => {
    turns.length = 0;
    running = false;
    const first = { id: "layout-first", role: "layout", title: "摆好开场镜头", instruction: "对齐开场", dependsOn: [], status: "completed", version: 2,
        reviewHistory: [{ version: 1, approved: false, feedback: "重新对齐" }] };
    const second = { ...first, id: "layout-two", title: "安排结尾镜头" };
    const reader = { ...first, id: "read-only", role: "writer", title: "核对开场文本" };
    const write = (taskId: string, revision: number, nodeId: string) => ({
        opId: nodeId, actor: { taskId, role: "layout", revision, dependencyVersions: {} }, nodeIds: [nodeId], undone: false, revisionAfter: revision + 30,
    });
    const writes = [write(first.id, 1, "old"), write(first.id, 2, "new"), write(second.id, 2, "other")];
    const requests: { path: string; body: unknown }[] = [];
    let releaseUndo!: () => void;
    const held = new Promise<void>(resolve => { releaseUndo = resolve; });
    let releaseHistory!: () => void;
    const heldHistory = new Promise<void>(resolve => { releaseHistory = resolve; });
    let capturedHistory!: () => void;
    const oldHistoryCaptured = new Promise<void>(resolve => { capturedHistory = resolve; });
    onSpecialistUndo = async (path, body) => {
        requests.push({ path, body });
        await held;
        const specialistWrites = [{ ...writes[0], undone: true }, ...writes.slice(1)];
        turns[0].specialistWrites = specialistWrites;
        return Response.json({ code: 0, data: { revision: 36, restoredNodeIds: ["old"], specialistWrites } });
    };
    onGoalChat = goal => {
        const turn = { turnId: "scoped-layout", userText: goal, agentMode: "super", selectedNodeIds: [], reply: "开场和结尾已整理。",
            goalTeam: { goal, status: "completed", tasks: [first, second, reader] }, specialistWrites: writes,
            toolCalls: [], proposals: [], change: null, error: null, cancelled: false, createdAt: "2026-10-08" };
        turns.push(turn);
        return new Response(JSON.stringify({ type: "turn_end", ...turn }) + "\n", { headers: { "content-type": "application/x-ndjson" } });
    };
    const page = await browser.newPage();
    try {
        await page.goto(server.url.toString().replace("localhost", "127.0.0.1"));
        await page.getByRole("textbox", { name: "给助手的消息" }).fill("整理开场和结尾");
        await page.getByRole("button", { name: "发送", exact: true }).click();
        await page.locator('[data-goal-discussion-turn="scoped-layout"]').waitFor();
        expect(await page.getByText("查看分工记录", { exact: true }).count()).toBe(0);
        await locateTask(page, first.id, "scoped-layout");
        const task = (title: string) => page.locator("details[data-goal-discussion-task]").filter({ has: page.locator("summary").getByText(title, { exact: true }) });
        const openTask = (title: string) => task(title).locator("summary").click();
        for (const item of [second, reader]) await openTask(item.title);
        const undo = (title: string, revision: number) => task(title).getByRole("button", { name: `撤销第 ${revision} 稿的画布改动`, exact: true });
        expect(await task(reader.title).getByRole("button", { name: /撤销第/ }).count()).toBe(0);
        const sent = page.waitForRequest(request => request.url().includes("/specialists/"), { timeout: 5000 });
        await Promise.all([undo(first.title, 1).click({ timeout: 5000 }), sent]);
        expect(await undo(first.title, 1).isDisabled()).toBe(true);
        expect(await undo(first.title, 2).isDisabled()).toBe(true);
        expect(await undo(second.title, 2).isDisabled()).toBe(true);
        const draft = page.getByRole("textbox", { name: "给助手的消息" });
        await draft.fill("这一句先留在草稿中");
        expect(await page.getByRole("button", { name: "发送", exact: true }).isDisabled()).toBe(true);
        expect(await page.evaluate(() => (window as any).assistantInputFixture.sendIfIdle("s1"))).toBe(false);
        await page.route("**/assistant/history?**", async route => {
            const response = await route.fetch();
            capturedHistory();
            await heldHistory;
            await route.fulfill({ response });
        }, { times: 1 });
        const stale = page.evaluate(() => (window as any).assistantInputFixture.reloadHistory());
        await oldHistoryCaptured;
        releaseUndo();
        await task(first.title).getByText("第 1 稿的画布改动已撤销", { exact: true }).waitFor();
        releaseHistory();
        expect(await stale).toBe(false);
        expect(await undo(first.title, 1).count()).toBe(0);
        expect(await undo(first.title, 2).isEnabled()).toBe(true);
        expect(await undo(second.title, 2).isEnabled()).toBe(true);
        expect(await draft.innerText()).toBe("这一句先留在草稿中");
        expect(await page.getByText("开场和结尾已整理。", { exact: true }).isVisible()).toBe(true);
        expect(await page.evaluate(() => (window as any).assistantInputFixture.changedCanvases())).toEqual(["input-canvas", "input-canvas"]);
        expect(await page.evaluate(() => (window as any).assistantInputFixture.changedNodes())).toEqual([[], ["old"]]);
        expect(requests).toEqual([{ path: "/api/assistant/turns/scoped-layout/specialists/layout-first/undo", body: { canvasId: "input-canvas", revision: 1 } }]);
        await page.reload();
        await locateTask(page, first.id, "scoped-layout");
        await task(first.title).getByText("第 1 稿的画布改动已撤销", { exact: true }).waitFor();
    } finally {
        releaseUndo();
        releaseHistory();
        onGoalChat = undefined;
        onSpecialistUndo = undefined;
        turns.length = 0;
        await page.close();
    }
}, 15000);

for (const mode of ["markdown", "zip"] as const) {
    test(`assistant installs ${mode} privately and sends the installed version pin`, async () => {
        running = false; installedSkills = [];
        const page = await browser.newPage();
        await page.goto(server.url.toString().replace("localhost", "127.0.0.1"));
        await chooseAddAction(page, "技能");
        await page.getByText("还没有已安装的技能。", { exact: true }).waitFor();
        await page.getByRole("button", { name: "安装技能", exact: true }).click();
        const dialog = page.getByRole("dialog", { name: "安装技能" });
        expect(await dialog.getByText("公开状态", { exact: true }).isVisible()).toBe(false);
        expect(await dialog.getByRole("button", { name: "从空白创建单文件技能" }).count()).toBe(0);
        if (mode === "zip") await dialog.getByText("ZIP 技能包", { exact: true }).click();
        await dialog.locator('input[type="file"]').setInputFiles({ name: mode === "zip" ? "coffee.zip" : "SKILL.md", mimeType: mode === "zip" ? "application/zip" : "text/markdown", buffer: Buffer.from("# Coffee review\nCheck the actual video.") });
        await dialog.getByRole("button", { name: "安装技能", exact: true }).click();
        await dialog.waitFor({ state: "hidden" });
        await page.getByRole("button", { name: "移除技能 咖啡审片", exact: true }).waitFor();
        await page.getByRole("button", { name: "咖啡审片 · 2.0", exact: true }).waitFor();
        expect(skillInstalls.at(-1)).toEqual({ sourceType: mode, isPrivate: "true", fileName: mode === "zip" ? "coffee.zip" : "SKILL.md" });
        await page.getByRole("textbox", { name: "给助手的消息" }).fill("请审查咖啡短片");
        const sent = page.waitForResponse(response => response.url().endsWith("/assistant/chat"));
        await page.getByRole("button", { name: "发送", exact: true }).click(); await sent;
        expect(chats.at(-1)?.skills).toEqual([{ skillId: "coffee", versionId: "coffee-v2", contentHash: "b".repeat(64) }]);
        await page.close();
    }, 20000);
}

test("status polling does not pile up initial history reads and reloads paused turn even when status recovers mid-flight", async () => {
    running = false;
    cancelled = false;
    turns.length = 0;
    turns.push({
        turnId: "paused-1",
        userText: "继续分镜脚本",
        selectedNodeIds: [],
        reply: "",
        attachments: [],
        skills: [],
        toolCalls: [],
        proposals: [],
        change: null,
        error: "上一轮已中断",
        errorReason: "turn_interrupted",
        cancelled: false,
        createdAt: "2026-10-08",
    });
    pausedTurnReason = "model_unavailable_for_resume";
    statusPayload = { available: false, reason: "host_starting" };
    let releaseInitialHistory!: () => void;
    const initialHistoryGate = new Promise<void>(resolve => { releaseInitialHistory = resolve; });
    holdHistory = () => initialHistoryGate;

    const page = await browser.newPage({ viewport: { width: 390, height: 900 } });
    await page.goto(server.url.toString().replace("localhost", "127.0.0.1"));

    // 1. Wait for at least two 2s host_starting /assistant/status polls while initial /assistant/history is still in flight.
    const pollDeadline = Date.now() + 8000;
    while (statusCalls < 2 && Date.now() < pollDeadline) {
        await new Promise(resolve => setTimeout(resolve, 100));
    }
    expect(statusCalls).toBeGreaterThanOrEqual(2);
    expect(historyCalls).toBe(1);

    // 2. Flip /assistant/status to available WHILE initial /assistant/history (#1) is STILL in flight!
    const statusCallsBeforeAvailable = statusCalls;
    statusPayload = { available: true, model: { channelId: "ch-1", channelName: "Local", id: "restored-model", name: "Restored" } };
    const availableDeadline = Date.now() + 6000;
    while (statusCalls <= statusCallsBeforeAvailable && Date.now() < availableDeadline) {
        await new Promise(resolve => setTimeout(resolve, 100));
    }
    // Give the browser a moment to apply setStatus({ available: true }) while history #1 is still held:
    // historyLoading lock must keep historyCalls === 1 during flight, NOT drop a concurrent duplicate.
    await new Promise(resolve => setTimeout(resolve, 150));
    expect(historyCalls).toBe(1);

    // 3. Now let history #1 finish with pausedTurnReason="model_unavailable_for_resume", and prepare history #2 with the resumed reply:
    // settling history #1 must immediately detect that status recovered mid-flight and trigger history #2!
    holdHistory = async () => {
        if (historyCalls >= 2) {
            pausedTurnReason = undefined;
            turns.splice(0, turns.length, {
                turnId: "paused-1",
                userText: "继续分镜脚本",
                selectedNodeIds: [],
                reply: "模型恢复后已完成续跑。",
                attachments: [],
                skills: [],
                toolCalls: [],
                proposals: [],
                change: null,
                error: null,
                cancelled: false,
                createdAt: "2026-10-08",
            });
        }
    };
    releaseInitialHistory();
    await page.getByText("模型恢复后已完成续跑。", { exact: true }).waitFor({ timeout: 6000 });
    expect(historyCalls).toBe(2);
    await page.close();
}, 20000);

test("cold-start 503 hides false failure banner until ready and deleting non-current session never wedges polling", async () => {
    running = false;
    cancelled = false;
    turns.length = 0;
    failHistoryStatus = 503;
    sessionSummaries = [
        { sessionId: "s1", title: "当前主对话", updatedAt: "2026-10-08", turnCount: 1 },
        { sessionId: "s2", title: "旧支线对话", updatedAt: "2026-10-07", turnCount: 1 },
    ];
    statusPayload = { available: false, reason: "host_starting" };

    const page = await browser.newPage({ viewport: { width: 390, height: 900 } });
    await page.goto(server.url.toString().replace("localhost", "127.0.0.1"));

    // Cold-start 503 while host_starting must show "正在读取对话…" without flashing "没能读取对话。请重新读取。" or looping!
    await page.getByText("正在读取对话…", { exact: true }).waitFor({ timeout: 5000 });
    const pollDeadline = Date.now() + 6000;
    while (statusCalls < 2 && Date.now() < pollDeadline) {
        await new Promise(resolve => setTimeout(resolve, 100));
    }
    await new Promise(resolve => setTimeout(resolve, 300));
    expect(await page.getByText("没能读取对话。请重新读取。").count()).toBe(0);
    expect(historyCalls).toBe(1);

    // Once status becomes model_not_configured (read-only host ready), history reloads (#2) with s1+s2 and paused turn!
    failHistoryStatus = 0;
    pausedTurnReason = "model_unavailable_for_resume";
    turns.push({
        turnId: "busy",
        userText: "首次读取失败后的对话",
        selectedNodeIds: [],
        reply: "",
        attachments: [],
        skills: [],
        toolCalls: [],
        proposals: [],
        change: null,
        error: "上一轮已中断",
        errorReason: "turn_interrupted",
        cancelled: false,
        createdAt: "2026-10-08",
    });
    statusPayload = { available: false, reason: "model_not_configured" };
    await page.getByText("首次读取失败后的对话", { exact: true }).waitFor({ timeout: 6000 });
    expect(historyCalls).toBe(2);

    // Open session dropdown (s1 + s2 loaded), trigger paused-turn reload (#3) via status becoming available,
    // delete non-current session s2 WHILE #3 is held in flight, let #3 return an active turn (2s poll),
    // and verify 2s background poll #4 still fires (proving historyInFlight returned to 0)!
    await page.getByRole("button", { name: "历史对话", exact: true }).click();
    await page.locator(".canvas-assistant-session-menu").getByText("历史对话", { exact: true }).hover({ timeout: 4000 });
    await page.getByRole("button", { name: "删除会话 旧支线对话", exact: true }).waitFor({ timeout: 4000 });
    let releaseThirdRead!: () => void;
    const thirdReadGate = new Promise<void>(resolve => { releaseThirdRead = resolve; });
    let markThirdReadEntered!: () => void;
    const thirdReadEntered = new Promise<void>(resolve => { markThirdReadEntered = resolve; });
    holdHistory = async () => {
        if (historyCalls === 3) {
            markThirdReadEntered();
            await thirdReadGate;
            pausedTurnReason = undefined;
            running = true;
            turns.length = 0;
        } else if (historyCalls >= 4) {
            running = false;
            turns.splice(0, turns.length, {
                turnId: "busy",
                userText: "首次读取失败后的对话",
                selectedNodeIds: [],
                reply: "删除支线会话后自动刷新仍然正常。",
                attachments: [],
                skills: [],
                toolCalls: [],
                proposals: [],
                change: null,
                error: null,
                cancelled: false,
                createdAt: "2026-10-08",
            });
        }
    };
    statusPayload = { available: true, model: { channelId: "ch-1", channelName: "Local", id: "restored-model", name: "Restored" } };
    await thirdReadEntered;
    await page.getByRole("button", { name: "删除会话 旧支线对话", exact: true }).click();
    await new Promise(resolve => setTimeout(resolve, 150));
    releaseThirdRead();

    await page.getByText("删除支线会话后自动刷新仍然正常。", { exact: true }).waitFor({ timeout: 8000 });
    expect(historyCalls).toBe(4);
    expect(await page.getByRole("button", { name: "删除会话 旧支线对话", exact: true }).count()).toBe(0);
    await page.close();
}, 35000);

test("Super Agent keeps orchestration in the background until a task is explicitly opened", async () => {
    turns.length = 0;
    running = false;
    const page = await browser.newPage({ viewport: { width: 390, height: 900 } });
    const task = { id: "draft", role: "writer", round: 1, title: "写开场", instruction: "写一个雨天的开场", dependsOn: [], status: "running" };
    const next = { ...task, id: "review", role: "reviewer", title: "审读剧本", instruction: "审读开场", dependsOn: ["draft"], status: "pending" };
    let finish: (() => void) | undefined;
    let submitted = "";
    const rejected = { version: 1, approved: false, feedback: "开场缺少可见的雨景。" };
    const approved = { version: 2, approved: true, feedback: "雨景已经落实。" };
    let advance: ((status: "reviewing" | "revising") => void) | undefined;
    onGoalChat = goal => {
        submitted = goal;
        return new Response(new ReadableStream({
            start(controller) {
                const emit = (event: unknown) => controller.enqueue(new TextEncoder().encode(JSON.stringify(event) + "\n"));
                const goalTeam = { goal, status: "running", tasks: [task, next] };
                emit({ type: "lifecycle", phase: "business", stage: "delegating", toolName: "goal_team_run", goalTeam });
                advance = status => emit({ type: "lifecycle", phase: "business", stage: "delegating", toolName: "goal_team_run",
                    goalTeam: { ...goalTeam, tasks: [{ ...task, status, version: 2, reworkReason: "review_feedback", reviewHistory: [rejected] }, next] } });
                finish = () => {
                    const turn = { turnId: "goal-turn", userText: goal, agentMode: "super", selectedNodeIds: [], reply: "已经汇总剧本和审读意见。",
                        goalTeam: { goal, status: "completed", tasks: [
                            { ...task, status: "completed", version: 2, reviewHistory: [rejected, approved], output: "雨落在空站台的长椅上。" },
                            { ...next, status: "completed", version: 2, reworkReason: "dependency_changed", dependencyVersions: { draft: 2 }, reviewHistory: [{ version: 2, approved: true, feedback: "已核对新版开场。" }], output: "开场与目标一致。" },
                            { ...task, id: "timing", round: 2, role: "editor", title: "核对时长", dependsOn: ["review"], status: "completed", output: "时长足够。" },
                        ] }, toolCalls: [], proposals: [], change: null, error: null, cancelled: false, createdAt: "2026-10-08" };
                    turns.push(turn);
                    emit({ type: "turn_end", ...turn });
                    controller.close();
                };
            },
        }), { headers: { "content-type": "application/x-ndjson" } });
    };
    try {
        await page.goto(server.url.toString().replace("localhost", "127.0.0.1"));
        const sessionMenu = page.getByRole("button", { name: "历史对话", exact: true });
        const input = page.getByRole("textbox", { name: "给助手的消息" });
        const send = page.getByRole("button", { name: "发送", exact: true });
        await sessionMenu.click();
        expect(await page.getByRole("radio", { name: /普通对话|Super Agent/ }).count()).toBe(0);
        await sessionMenu.click();
        const welcome = page.locator(".super-agent-welcome");
        await welcome.waitFor();
        expect(await welcome.getByRole("button", { name: /打招呼/ }).count()).toBe(0);
        const scene = welcome.locator(".super-agent-scene");
        expect(await scene.evaluate(el => el.getAnimations({ subtree: true }).length)).toBeGreaterThan(0);
        await page.emulateMedia({ reducedMotion: "reduce" });
        expect(await scene.evaluate(el => el.getAnimations({ subtree: true }).length)).toBe(0);
        await page.emulateMedia({ reducedMotion: "no-preference" });
        const goal = "写一个雨天开场，并交付审读意见";
        await input.fill(goal);
        await page.waitForFunction(async () => (await (window as any).assistantInputFixture.draft())?.agentMode === "super");
        await page.reload();
        await sessionMenu.click();
        expect(await page.getByRole("radio", { name: /普通对话|Super Agent/ }).count()).toBe(0);
        await sessionMenu.click();
        await send.click();
        const liveCard = page.getByRole("region", { name: "专员协作进度" });
        const liveDispatch = page.getByText("查看分工进度", { exact: true });
        await page.waitForFunction(() => (window as any).assistantInputFixture.goalTeam?.tasks.length === 2);
        expect(await liveDispatch.count()).toBe(0);
        expect(await liveCard.count()).toBe(0);
        await locateTask(page, "review");
        await liveCard.getByText("专员协作中").waitFor();
        const writerSprite = liveCard.locator("summary .canvas-team-avatar[data-role=writer]");
        const runningAnimations = await writerSprite.evaluate(el => el.getAnimations({ subtree: true })
            .filter(animation => animation instanceof CSSAnimation).map(animation => animation.animationName));
        expect(await writerSprite.getAttribute("data-state")).toBe("running");
        expect(runningAnimations.length).toBeGreaterThan(0);
        const waitingSprite = liveCard.locator("summary .canvas-team-avatar[data-role=reviewer][data-state=pending]");
        await waitingSprite.waitFor();
        await page.emulateMedia({ reducedMotion: "reduce" });
        expect(await writerSprite.evaluate(el => el.getAnimations({ subtree: true }).length)).toBe(0);
        expect(await writerSprite.getAttribute("data-state")).toBe("running");
        const facePose = (image: Element) => getComputedStyle(image).transform;
        const workingFace = await writerSprite.locator("img").evaluate(facePose);
        expect(workingFace).not.toBe(await waitingSprite.locator("img").evaluate(facePose));
        await page.emulateMedia({ reducedMotion: "no-preference" });
        expect(submitted).toBe(goal);
        const beforeSupplements = supplements.length;
        expect(await page.evaluate(() => (window as any).assistantInputFixture.sendIfIdle("s1"))).toBe(false);
        expect(supplements.length).toBe(beforeSupplements);
        await sessionMenu.click();
        expect(await page.getByRole("radio", { name: /普通对话|Super Agent/ }).count()).toBe(0);
        await sessionMenu.click();
        await liveCard.getByText("依赖任务 · 写开场").waitFor();
        advance!("revising");
        await liveCard.getByText("修改中", { exact: true }).waitFor();
        expect(await writerSprite.getAttribute("data-state")).toBe("revising");
        await liveCard.getByText("写开场", { exact: true }).click();
        await liveCard.getByText("开场缺少可见的雨景。").waitFor();
        advance!("reviewing");
        await liveCard.getByText("重新验收中").waitFor();
        expect(await writerSprite.getAttribute("data-state")).toBe("reviewing");
        const reviewerBadge = liveCard.locator(".canvas-team-status .canvas-team-avatar[data-role=reviewer][data-state=reviewing]");
        await reviewerBadge.waitFor();
        await page.emulateMedia({ reducedMotion: "reduce" });
        expect(await reviewerBadge.evaluate(el => el.getAnimations({ subtree: true }).length)).toBe(0);
        expect(await writerSprite.locator("img").evaluate(facePose)).not.toBe(workingFace);
        await page.emulateMedia({ reducedMotion: "no-preference" });
        finish!();
        await page.getByText("已经汇总剧本和审读意见。", { exact: true }).waitFor();
        expect(await liveCard.isVisible()).toBe(false);
        await page.getByText("查看分工记录", { exact: true }).click();
        await liveCard.getByText("3 / 3 已交付").waitFor();
        await liveCard.getByText("第 2 轮分工").waitFor();
        await page.reload();
        await page.locator('[data-goal-discussion-turn="goal-turn"]').waitFor();
        expect(await page.getByText("查看分工记录", { exact: true }).count()).toBe(0);
        await locateTask(page, "draft", "goal-turn");
        await liveCard.getByText("专员交付记录").waitFor();
        expect(await liveCard.locator("summary .canvas-team-avatar[data-state=completed]").count()).toBe(3);
        const historicalAnimations = await writerSprite.evaluate(el => el.getAnimations({ subtree: true })
            .filter(animation => animation instanceof CSSAnimation).map(animation => animation.animationName));
        expect(runningAnimations.some(name => !historicalAnimations.includes(name))).toBe(true);
        await liveCard.getByText("核对时长").click();
        await liveCard.getByText("依赖任务 · 审读剧本").waitFor();
        await liveCard.getByText("雨落在空站台的长椅上。").waitFor();
        await liveCard.getByRole("region", { name: "写开场的独立验收记录", exact: true }).getByText("第 2 稿 · 通过").waitFor();
        await liveCard.getByText("审读剧本", { exact: true }).click();
        await liveCard.getByText("上游交付已变更，重新执行").waitFor();
        await liveCard.getByText("依赖任务 · 写开场（第 2 稿）").waitFor();
        const beforeRevision = chats.length;
        expect(await page.evaluate(() => (window as any).assistantInputFixture.sendIfIdle("different-session"))).toBe(false);
        expect(chats.length).toBe(beforeRevision);
        await liveCard.locator("details").filter({ has: page.getByText("写开场", { exact: true }) }).getByRole("button", { name: "修改并复检" }).click();
        expect(chats.length).toBe(beforeRevision);
        expect(await input.evaluate(el => el === document.activeElement)).toBe(true);
        await input.fill("把开场地点改为海边");
        onGoalChat = undefined;
        await send.click();
        await page.getByText("已读取提供的参考素材。", { exact: true }).waitFor();
        expect(chats.at(-1)?.goalRevision).toEqual({ sourceTurnId: "goal-turn", taskIds: ["draft"] });
        expect(chats.at(-1)?.agentMode).toBe("super");
        await input.fill("继续讨论片名");
        await send.click();
        await page.getByText("已读取提供的参考素材。", { exact: true }).nth(1).waitFor();
        expect(chats.at(-1)?.goalRevision).toBeUndefined();
        expect(chats.at(-1)?.message).toBe("继续讨论片名");
        expect(chats.at(-1)?.agentMode).toBe("super");
    } finally {
        onGoalChat = undefined;
        await page.close();
    }
}, 40000);

test("verified media displays its rules as passed and has no text revision action", async () => {
    turns.push({ turnId: "verified-media-turn", userText: "完成港口短片", selectedNodeIds: [], reply: "成片已交付。",
        toolCalls: [], change: null, proposals: [], error: null, cancelled: false, agentMode: "super",
        goalTeam: { goal: "完成港口短片", status: "completed", tasks: [{
            id: "verified-media", role: "editor", title: "十五秒港口成片", instruction: "验收已回填成片", dependsOn: [],
            version: 1, status: "completed", taskId: "render-task", media: { kind: "video", final: true },
            reviewHistory: [{ version: 1, source: "rules", verification: "verified", approved: true, feedback: "时长与音轨符合要求。" }],
        }] },
    });
    const page = await browser.newPage();
    try {
        await page.goto(server.url.toString().replace("localhost", "127.0.0.1"));
        await locateTask(page, "verified-media", "verified-media-turn");
        const details = page.locator(".canvas-team-task").filter({ hasText: "十五秒港口成片" });
        await details.getByRole("region", { name: "十五秒港口成片的媒体验收记录" }).getByText("第 1 稿 · 通过").waitFor();
        expect(await details.getByRole("button", { name: "修改并复检" }).count()).toBe(0);
    } finally {
        turns.splice(turns.findIndex(turn => turn.turnId === "verified-media-turn"), 1);
        await page.close();
    }
}, 20000);

test("workbench keeps Super Agent beside the bottom of the composer while references and draft text reflow", async () => {
    const page = await browser.newPage({ reducedMotion: "reduce" });
    try {
        await page.goto(new URL("?inline&workbench", server.url.toString().replace("localhost", "127.0.0.1")).toString());
        for (const file of ["theme-tokens", "globals/foundation/component-tokens-and-base", "globals/canvas/canvas-node-composer-and-mentions"]) {
            await page.addStyleTag({ path: import.meta.dir + "/../src/styles/" + file + ".css" });
        }
        const editor = page.getByRole("textbox", { name: "输入创作目标", exact: true });
        const portrait = page.getByRole("button", { name: "在画布上定位 画布人像", exact: true });
        const measureDock = async () => {
            const form = (await page.locator(".canvas-assistant-launcher").boundingBox())!;
            const agent = (await page.locator(".super-agent-launch").boundingBox())!;
            const add = (await page.locator(".canvas-workbench-add").boundingBox())!;
            expect(agent.x).toBeGreaterThanOrEqual(0);
            expect(agent.x + agent.width).toBeLessThanOrEqual(form.x);
            expect(form.x + form.width).toBeLessThanOrEqual(add.x);
            expect(add.x + add.width).toBeLessThanOrEqual(page.viewportSize()!.width);
            return { ...form, agentX: agent.x, agentBottom: agent.y + agent.height };
        };

        await editor.waitFor();
        const idle = await measureDock();
        await editor.click();
        const focused = await measureDock();
        expect(focused.width - idle.width).toBeGreaterThanOrEqual(80);
        expect(focused.agentX).toBeLessThan(idle.agentX);
        expect(Math.abs((focused.x - idle.x) - (focused.agentX - idle.agentX))).toBeLessThanOrEqual(2);

        await editor.press("Escape");
        await page.locator("[data-node-id='n1']").click();
        await portrait.waitFor();
        const linked = await measureDock();
        const thumb = (await portrait.boundingBox())!;
        expect(thumb.width).toBe(32);
        expect(thumb.height).toBe(thumb.width);
        expect(thumb.x + thumb.width).toBeLessThanOrEqual((await editor.boundingBox())!.x);
        expect(linked.width).toBeGreaterThan(idle.width);

        await editor.click();
        await page.getByRole("button", { name: "技能", exact: true }).waitFor();
        const context = await measureDock();
        const topThumb = (await portrait.boundingBox())!;
        expect(topThumb.y + topThumb.height).toBeLessThanOrEqual((await editor.boundingBox())!.y);
        expect(context.height).toBeGreaterThan(linked.height);
        await editor.fill("从远处的码头推进，镜头停在人物面前。".repeat(4));
        await page.waitForFunction(singleLineX => {
            const input = document.querySelector(".canvas-launcher-editor [role='textbox']")!.getBoundingClientRect();
            const ref = document.querySelector(".canvas-launcher-references .assistant-reference-thumb")!.getBoundingClientRect();
            return input.height > 40 && input.left < singleLineX && Math.abs(input.left - ref.left) < 1;
        }, topThumb.x, { timeout: 3000 });
        const wrappedX = (await editor.boundingBox())!.x;
        expect(wrappedX).toBeLessThan(topThumb.x);
        await editor.fill("保留人物造型");
        await page.waitForFunction(left => Math.abs(document.querySelector(".canvas-launcher-editor [role='textbox']")!.getBoundingClientRect().left - left) < 1,
            topThumb.x, { timeout: 3000 });
        await editor.press("Shift+Enter");
        await page.keyboard.insertText("把背景换成雨夜");
        const multiline = await measureDock();
        expect(multiline.height).toBeGreaterThan(context.height);
        expect((await editor.boundingBox())!.x).toBe(wrappedX);
        expect(Math.abs(multiline.agentBottom - linked.agentBottom)).toBeLessThanOrEqual(2);

        await editor.press("Escape");
        expect((await measureDock()).height).toBeLessThan(multiline.height);
        await editor.click();
        expect(await editor.innerText()).toContain("保留人物造型\n把背景换成雨夜");
        expect(await portrait.isVisible()).toBe(true);
        await page.setViewportSize({ width: 390, height: 700 });
        await measureDock();
        expect(await editor.evaluate(element => element.scrollWidth - element.clientWidth)).toBe(0);

        await editor.fill("");
        await editor.press("Escape");
        await portrait.hover();
        await page.getByRole("button", { name: "移除引用 画布人像", exact: true }).click();
        const chooser = page.waitForEvent("filechooser");
        await page.getByRole("button", { name: "添加画布对话附件" }).click();
        await (await chooser).setFiles(scratch + "/portrait.png");
        const upload = page.getByRole("button", { name: "附件设置 portrait.png", exact: true });
        await upload.waitFor({ timeout: 3000 });
        const uploaded = (await upload.boundingBox())!;
        expect(uploaded).toMatchObject({ width: 32, height: 32 });
        expect(uploaded.x + uploaded.width).toBeLessThanOrEqual((await editor.boundingBox())!.x);
        await editor.click();
        expect((await upload.boundingBox())!.y + uploaded.height).toBeLessThanOrEqual((await editor.boundingBox())!.y);
        await measureDock();
    } finally { await page.close(); }
}, 15000);

test("Chat forwards only the chosen photo to an image draft", async () => {
    const page = await browser.newPage({ reducedMotion: "reduce" });
    const history = turns.splice(0);
    const photo = { resourceId: "existing", kind: "image", purpose: "analysis", name: "photo.png", bytes: 100, mimeType: "image/png" };
    turns.push({
        turnId: "logo", userText: "制作标志", reply: "已准备", agentMode: "super", selectedNodeIds: [], toolCalls: [], proposals: [], error: null, cancelled: false,
        attachments: [photo, { ...photo, resourceId: "second", name: "second.png" }],
        nativeMedia: { image: { model: "local-codex::image_gen" } },
        change: { revisionBefore: 1, revisionAfter: 2, createdNodeIds: ["draft-image"], createdEdgeIds: [], updatedNodeIds: [] },
    });
    try {
        await page.goto(new URL("?chat&nativeDraft", server.url.toString().replace("localhost", "127.0.0.1")).toString());
        const submit = page.getByRole("button", { name: "生成图片", exact: true });
        await submit.waitFor({timeout:5000});
        expect(await submit.isDisabled()).toBe(true);
        await page.getByLabel("生图参考图").click();
        await page.locator(".ant-select-item-option-content").filter({hasText:"second.png"}).click({timeout:2500});
        await submit.click();
        const calls = await page.evaluate(() => (window as any).assistantInputFixture.nativeCalls());
        expect(calls[0].input.referenceResourceId).toBe("second");
    } finally { turns.splice(0, turns.length, ...history); await page.close(); }
}, 20000);

test("Super Agent dispatches independent shots concurrently and binds out-of-order results once per node", async () => {
    await checkParallelImages(browser, server.url, "out-of-order");
}, 25000);

test("Super Agent dispatches independent images with two live cats and keeps both simultaneous results", async () => {
    await checkParallelImages(browser, server.url, "together");
}, 25000);

test("Super Agent submits one authorized local image without a card click, shows the same progress throughout, and never replays history", async () => {
    const page = await browser.newPage({ viewport: { width: 1024, height: 580 } });
    page.setDefaultTimeout(4900);
    const errors: string[] = [];
    page.on("pageerror", e => errors.push(e.message));
    const start = turns.length, before = chats.length;
    const sent: Record<string, any>[] = [];
    let release!: () => void, quote!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    const pricing = new Promise<void>(resolve => { quote = resolve; });
    const prompt = "晨雾金色逆光，云朵在山间流动。".repeat(100);
    let completePrompt!: () => void, finishTurn!: () => void;
    const comment = "从山腰望向海港，让朝阳勾出帆船的轮廓。";
    const model = "图片模型 2.5 Pro";
    onGoalChat = message => {
        const session = { sessionId: "s1", turnId: "direct" };
        const turn = { ...session, userText: message, agentMode: "super", selectedNodeIds: [], permissionMode: "canvas",
            nativeMedia: chats.at(-1).generationPreferences, nativeExecution: { kind: "image", nodeIds: ["draw"], prompts: [prompt] },
            change: { revisionBefore: 1, revisionAfter: 2, createdNodeIds: ["draw"], createdEdgeIds: [], updatedNodeIds: [] },
            reply: "用金色轮廓光突出山峰。尚未提交生成，请点击生成。", nextStep: "请在生成卡确认生成。", proposals: [],
            metrics: { totalMs: 2100 }, toolCalls: [], createdAt: "2026-12-18", cancelled: false, error: null };
        turns.push(turn);
        return new Response(new ReadableStream({
            start(controller) {
                const emit = (event: unknown) => controller.enqueue(new TextEncoder().encode(JSON.stringify(event) + "\n"));
                const at = Date.now();
                const draft = (text: string) => emit({ type: "progress", progress: { updatedAt: Date.now(), steps:
                    [{ phase: "model", stage: "output", startedAt: at }], updates: [comment], note: comment,
                    draftPrompt: { kind: "image", index: 0, text } } });
                emit({ type: "session", ...session });
                draft(prompt.slice(0, 6));
                completePrompt = () => draft(prompt);
                finishTurn = () => { emit({ type: "turn_end", ...turn }); controller.close(); };
            },
        }), { headers: { "content-type": "application/x-ndjson" } });
    };
    try {
        await page.route("**/api/**", async route => {
            const path = new URL(route.request().url()).pathname;
            const ok = (data: object) => route.fulfill({ json: { code: 0, data } });
            if (path.endsWith("/providers/pippit")) return ok({ connected: true, available: true, catalogReady: true, imageModels: [model] });
            if (path.endsWith("/pippit/credit-estimate")) {
                await pricing;
                return ok({ credits: { low: 3, high: 3 }, sourceUrl: "https://example.invalid/cost", checkedOn: "2026-12-18", detail: "测试估算" });
            }
            if (path.endsWith("/jobs")) {
                const job = route.request().postDataJSON();
                sent.push(job);
                return ok({ id: job.id, provider: "pippit", kind: "image", state: "running" });
            }
            if (sent.length && path.endsWith("/jobs/" + sent[0].id)) return ok({ id: sent[0].id, provider: "pippit", kind: "image", state: "completed", resourceId: "sky" });
            if (path === "/api/resources/sky") {
                await held;
                return ok({ resource: { id: "sky", kind: "image", status: "ready", mimeType: "image/png", width: 2048, height: 1152, size: 1024 } });
            }
            return route.continue();
        });
        const loaded = page.waitForResponse(r => r.url().includes("/providers/pippit/video-options"));
        await page.goto(new URL("?savedImage&directImage", server.url).href);
        await (await loaded).finished();
        const editor = page.getByRole("textbox", { name: "给助手的消息" });
        await editor.fill("帮我画一张 16:9 2K 的图片，清晨的海港");
        await editor.press("Enter");
        const worker = page.locator(".canvas-crew-rows").filter({ hasText: "美术猫" });
        await page.getByText(comment).first().waitFor();
        const draft = page.getByLabel("正在编写的提示词");
        await draft.waitFor();
        expect(await draft.textContent()).toEqual(prompt.slice(0, 6));
        expect(await worker.isVisible()).toBe(true);
        completePrompt();
        await draft.filter({ hasText: prompt }).waitFor();
        expect(sent).toHaveLength(0);
        finishTurn();
        await draft.waitFor({ state: "detached" });
        await worker.waitFor();
        expect(sent).toHaveLength(0);
        expect(await page.getByRole("button", { name: "生成图片", exact: true }).count()).toBe(0);
        await page.getByText("切换面板").click();
        const resource = page.waitForRequest("**/api/resources/sky");
        quote();
        await resource;
        expect(sent).toHaveLength(1);
        expect(sent[0]).toMatchObject({ canvasId: "input-canvas", provider: "pippit", kind: "image", model, prompt,
            ratio: "16:9", resolution: "2K", modelParams: { effort: "low" } });
        await page.getByText("切换面板").click();
        await worker.waitFor();
        const log = page.locator(".canvas-assistant-log");
        for (const position of [1, 0.5, 0]) {
            await log.evaluate((el, p) => { el.scrollTop = (el.scrollHeight - el.clientHeight) * p; }, position);
            const rect = await log.boundingBox(), row = await worker.boundingBox();
            expect(row!.y).toBeGreaterThanOrEqual(rect!.y - 1);
            expect(row!.y + row!.height).toBeLessThanOrEqual(rect!.y + rect!.height + 1);
        }
        expect(await log.textContent()).not.toContain("已回填画布");
        expect(await log.textContent()).not.toContain("尚未提交");
        release();
        await page.getByTestId("direct-output").filter({ hasText: "resource:sky" }).waitFor();
        await log.getByText("已回填画布").first().waitFor();
        expect(await log.textContent()).not.toMatch(/尚未提交|点击生成|请在生成卡/);
        expect(await log.textContent()).toContain("用金色轮廓光突出山峰");
        await page.reload();
        await page.getByRole("button", { name: "生成图片", exact: true }).waitFor();
        expect(sent).toHaveLength(1);
        expect(errors).toEqual([]);
    } finally {
        quote(); release(); onGoalChat = undefined;
        await page.close(); turns.splice(start); chats.splice(before);
    }
}, 24000);

test("Super Agent shows complete reviewed prompts in the existing narrow sidebar without authorizing images", async () => {
    const history = turns.splice(0);
    const page = await browser.newPage({ viewport: { width: 910, height: 720 } });
    const prompts = ["午夜高架桥上的银色车身，冰蓝灯影沿着腰线伸向车尾。".repeat(3), "SilverCarWithIndigoRimLight".repeat(6)];
    turns.push({
        turnId: "review", agentMode: "super", userText: "分镜没问题，写完提示词等我审核", selectedNodeIds: [],
        creativeReview: {phase: "prompts", sourceTurnId: "prior"}, metrics: {totalMs: 23000},
        reply: prompts.map((text,i) => "镜头 " + (i+1) + "\n\n```text\n" + text + "\n```").join("\n\n"),
        change: null, toolCalls: [], proposals: [], error: null, cancelled: false,
    });
    try {
        await page.goto(new URL("?savedImage&directImage", server.url).href);
        await page.getByText("等你确认提示词", {exact: true}).waitFor({timeout:5000});
        const lines = await page.locator(".canvas-assistant-reply pre").evaluateAll(nodes =>
            nodes.map(node => ({ text: node.textContent?.trim(), overflow: node.scrollWidth > node.clientWidth + 1 })));
        expect(lines).toEqual(prompts.map(text => ({text, overflow:false})));
        expect(await page.getByRole("button", {name:"生成图片", exact:true}).count()).toBe(0);
        expect(await page.getByTestId("direct-output").textContent()).toBe("");
    } finally {
        await page.close();
        turns.splice(0, turns.length, ...history);
    }
}, 14000);
