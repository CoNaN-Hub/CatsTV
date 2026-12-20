import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import type { BunPlugin } from "bun";
import { existsSync } from "node:fs";
import { chromium, type Browser, type Page } from "playwright";

// A storyboard request that is still waiting for confirmation or submission is a
// live request on the canvas. A later remote copy must not mark it interrupted,
// and a newer request on the same node must stop it without being overwritten.

let browser: Browser;
let page: Page;
let server: ReturnType<typeof Bun.serve>;
let requests: string[] = [];
let estimates: unknown[][] = [];

const INTERRUPTED = "页面刷新后本地生成已中断，请重新生成。";
const orphan = (id: string) => ({ id, type: "image", title: id, position: { x: 0, y: 600 }, width: 320, height: 180, metadata: { status: "loading", prompt: "orphan" } });

type Snapshot = { nodes: Array<{ id: string; metadata?: Record<string, any> }>; connections: Array<{id: string}>; submissions: string[]; settled: boolean | undefined | "pending" };
const snapshot = () => page.evaluate(() => window.storyboardHarness!.snapshot()) as Promise<Snapshot>;
const nodeIn = (snap: Snapshot, id: string) => snap.nodes.find((node) => node.id === id);
async function waitUntil(label: string, check: () => boolean | Promise<boolean>, timeoutMs = 8_000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        if (await check()) return;
        await Bun.sleep(50);
    }
    throw new Error(`timed out waiting for: ${label}`);
}

beforeAll(async () => {
    const plugins: BunPlugin[] = [{ name: "test-source-alias", setup(builder) {
        builder.onResolve({ filter: /^@\// }, (args) => ({ path: Bun.resolveSync("../src/" + args.path.slice(2), import.meta.dir) }));
        builder.onLoad({ filter: /\.(css|svg|png|jpe?g|gif|webp|woff2?)$/ }, () => ({ contents: "export default ''", loader: "js" }));
    } }];
    const build = await Bun.build({ entrypoints: [import.meta.dir + "/fixtures/canvas-storyboard-live-request-harness.tsx"], plugins, target: "browser", define: { "import.meta.env": "{}", "process.env.NODE_ENV": '"production"' } });
    if (!build.success) throw new Error(build.logs.join("\n"));
    const script = await build.outputs[0].text();
    server = Bun.serve({ port: 0, async fetch(request) {
        const path = new URL(request.url).pathname;
        if (path === "/harness.js") return new Response(script, { headers: { "Content-Type": "text/javascript" } });
        if (!path.startsWith("/api/")) return new Response('<div id="root"></div><script type="module" src="/harness.js"></script>', { headers: { "Content-Type": "text/html" } });
        requests.push(`${request.method} ${path}`);
        if (path.endsWith("/ops/generation.estimate")) {
            estimates.push((await request.json()).params.targets);
            return Response.json({ code: 0, data: { result: { items: [], summary: { text: "测试估算" } } } });
        }
        if (request.method === "POST" && (path === "/api/tasks" || path.startsWith("/api/creation-runs"))) return Response.json({ code: 500, msg: "测试服务不接受提交" }, { status: 500 });
        return Response.json({ code: 0, data: [] });
    } });
    const executablePath = [process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].find((path): path is string => Boolean(path && existsSync(path)));
    browser = await chromium.launch({ executablePath, headless: true });
}, 30_000);

beforeEach(async () => {
    await page?.close();
    requests = [];
    estimates = [];
    page = await browser.newPage();
    page.on("pageerror", (error) => console.error("pageerror:", error.message));
    await page.goto(server.url.toString());
    await page.waitForFunction(() => Boolean(window.storyboardHarness));
});
async function startStoryboard() {
    await page.evaluate(() => window.storyboardHarness!.generate());
    // The storyboard request is in flight: the node shows progress and waits for confirmation.
    await waitUntil("storyboard in flight", async () => nodeIn(await snapshot(), "script")?.metadata?.taskStage === "正在创建任务");
    await page.getByRole("dialog").waitFor();
}
afterAll(async () => { await browser?.close(); server?.stop(true); });

test("an in-flight storyboard is not marked interrupted by a later remote copy", async () => {
    await startStoryboard();
    await page.evaluate((nodes) => window.storyboardHarness!.remoteLoad(nodes as never), [orphan("node-orphan")]);
    await waitUntil("late orphan marked", async () => nodeIn(await snapshot(), "node-orphan")?.metadata?.status === "error");
    const snap = await snapshot();
    expect(nodeIn(snap, "node-orphan")?.metadata?.errorDetails).toBe(INTERRUPTED);
    expect(nodeIn(snap, "script")?.metadata?.status).toBe("loading");
    expect(nodeIn(snap, "script")?.metadata?.errorDetails).not.toBe(INTERRUPTED);
    expect(snap.settled).toBe("pending");
}, 15_000);

test("a newer request on the storyboard node stops it and keeps the node", async () => {
    await startStoryboard();
    await page.evaluate(() => window.storyboardHarness!.takeOver());
    // Confirming the superseded dialog must not submit and must not touch the node.
    await page.getByRole("dialog").getByRole("button", { name: "确认生成", exact: true }).click();
    await waitUntil("storyboard settled", async () => (await snapshot()).settled !== "pending");
    expect(requests.filter((request) => request.startsWith("POST "))).toEqual([]);
    let script = nodeIn(await snapshot(), "script")!;
    expect(script.metadata?.status).toBe("loading");
    expect(script.metadata?.taskStage).toBe("接管");
    // The newer request is still registered after the storyboard released its own.
    await page.evaluate((nodes) => window.storyboardHarness!.remoteLoad(nodes as never), [orphan("node-orphan-2")]);
    await waitUntil("second orphan marked", async () => nodeIn(await snapshot(), "node-orphan-2")?.metadata?.status === "error");
    script = nodeIn(await snapshot(), "script")!;
    expect(script.metadata?.status).toBe("loading");
    expect(script.metadata?.taskStage).toBe("接管");
    expect(script.metadata?.errorDetails).not.toBe(INTERRUPTED);
}, 15_000);

for (const mode of ["direct", "keyframe"] as const) {
    test(`shared clip keeps its own prompt, mode and references in the ${mode} queue`, async () => {
        await page.evaluate(() => window.storyboardHarness!.setupClips());
        const before = await snapshot();
        await page.evaluate((mode) => window.storyboardHarness!.generateClip(mode, mode === "direct" ? ["a", "b"] : ["b"]), mode);
        const dialog = page.getByRole("dialog");
        expect(await dialog.innerText({ timeout: 5000 })).toContain("确认提交 1 个视频生成任务");
        expect(estimates).toMatchObject([[{ modelKey: "fixture::combined", parameters: { seconds: "8" }, referenceImages: 1 }]]);
        await dialog.getByRole("button", { name: "确认生成", exact: true }).click();
        await waitUntil("combined clip submitted", async () => (await snapshot()).submissions.length > 0);
        const snap = await snapshot();
        expect(snap.connections).toEqual(before.connections);
        expect(snap.submissions).toEqual(["0–4 秒全景，4–8 秒近景"]);
        expect(nodeIn(snap, "clip")?.metadata).toMatchObject(nodeIn(before, "clip")!.metadata!);
        expect(nodeIn(snap, "script")?.metadata?.generationBatches[0].items).toHaveLength(1);
    }, 15_000);
}

test("only the last row removes a shared clip link, preserving the clip and its reference", async () => {
    await page.evaluate(() => window.storyboardHarness!.setupClips());
    await page.evaluate(() => window.storyboardHarness!.removeRow("a"));
    await waitUntil("first row removed", async () => nodeIn(await snapshot(), "script")?.metadata?.storyboard.rows.length === 1);
    expect((await snapshot()).connections.map((link) => link.id)).toEqual(["shared", "first"]);
    await page.evaluate(() => window.storyboardHarness!.removeRow("b"));
    await waitUntil("last row removed", async () => nodeIn(await snapshot(), "script")?.metadata?.storyboard.rows.length === 0);
    const snap = await snapshot();
    expect(snap.connections.map((link) => link.id)).toEqual(["first"]);
    expect(nodeIn(snap, "clip")?.metadata?.seconds).toBe("8");
}, 15_000);

test("a stale confirmation cannot submit a clip after the rows are unbound", async () => {
    await page.evaluate(() => window.storyboardHarness!.setupClips());
    await page.evaluate(() => window.storyboardHarness!.generateClip("direct", ["a", "b"]));
    const dialog = page.getByRole("dialog");
    await dialog.waitFor();
    await page.evaluate(() => window.storyboardHarness!.unbindRow("a"));
    await waitUntil("unbound first shot", async () => !nodeIn(await snapshot(), "script")?.metadata?.storyboard.rows[0].videoNodeId);
    expect((await snapshot()).connections.map((link) => link.id)).toEqual(["shared", "first"]);
    await page.evaluate(() => window.storyboardHarness!.unbindRow("b"));
    await dialog.getByRole("button", { name: "确认生成", exact: true }).click();
    await dialog.waitFor({state: "hidden"});
    const snap = await snapshot();
    expect(snap.connections.map((link) => link.id)).toEqual(["first"]);
    expect(nodeIn(snap, "script")?.metadata?.generationBatches).toBeUndefined();
    expect(snap.submissions).toHaveLength(0);
}, 15_000);

test("mixed batches keep a separate single-shot video and reuse completed outputs", async () => {
    await page.evaluate(() => window.storyboardHarness!.setupClips(true));
    const generate = () => page.evaluate(() => window.storyboardHarness!.generateClip("keyframe", ["a", "b", "c"]));
    await generate();
    const dialog = page.getByRole("dialog");
    expect(await dialog.innerText({ timeout: 5000 })).toContain("确认提交 2 个视频生成任务");
    expect(estimates).toMatchObject([[{ parameters: { seconds: "8" } }, { parameters: { seconds: "5" } }]]);
    await dialog.getByRole("button", { name: "确认生成", exact: true }).click();
    await waitUntil("two video submissions", async () => (await snapshot()).submissions.length >= 2);
    await generate();
    const snap = await snapshot();
    const script = nodeIn(snap, "script")?.metadata!;
    expect(script.generationBatches).toHaveLength(1);
    expect(script.generationBatches[0].items).toHaveLength(2);
    const solo = nodeIn(snap, script.storyboard.rows[2].videoNodeId);
    expect(solo?.metadata).toMatchObject({ seconds: "5", videoEditOperation: "image_to_video", videoStartFrameNodeId: "frame", prompt: "反打" });
    expect(snap.submissions).toHaveLength(2);
    expect(snap.submissions[1]).toContain("反打");
    expect(estimates).toHaveLength(1);
}, 15_000);
