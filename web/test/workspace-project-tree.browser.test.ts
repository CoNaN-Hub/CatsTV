import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { chromium, type Browser, type Page } from "playwright";
import type { CanvasProject } from "@/stores/canvas/use-canvas-store";

let browser: Browser;
let server: ReturnType<typeof Bun.serve>;
let page: Page;
let deleted: string[];
let deleteStatus: number;
let beforeDeleteResponse: (() => Promise<void>) | undefined;
let browserErrors: Error[];

beforeAll(async () => {
    const build = await Bun.build({
        entrypoints: [import.meta.dir + "/fixtures/workspace-project-tree-harness.tsx"],
        target: "browser",
        define: { "process.env.NODE_ENV": '"production"', "import.meta.env": '{"VITE_CANVAS_LOCAL_MODE":"true"}' },
        plugins: [{ name: "skip-unrelated-route-preloads", setup(builder) {
            builder.onLoad({ filter: /workspace-route-modules\.ts$/ }, () => ({
                loader: "ts", contents: "export function preloadWorkspaceRoute() {}",
            }));
        } }],
    });
    const script = await build.outputs[0]!.text();
    const style = Bun.file(new URL("../src/components/layout/workspace-project-tree.css", import.meta.url));
    server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
        const { pathname } = new URL(request.url);
        if (pathname === "/harness.js") return new Response(script, { headers: { "Content-Type": "text/javascript" } });
        if (pathname === "/harness.css") return new Response(style, { headers: { "Content-Type": "text/css" } });
        if (pathname.startsWith("/api/")) return new Response(null, { status: 404 });
        return new Response('<link rel="stylesheet" href="/harness.css"><div id="root"></div><script type="module" src="/harness.js"></script>',
            { headers: { "Content-Type": "text/html; charset=utf-8" } });
    } });
    const executablePath = [process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"]
        .find((path): path is string => Boolean(path && existsSync(path)));
    browser = await chromium.launch({ executablePath, headless: true });
}, 30_000);

afterAll(async () => { await browser?.close(); server?.stop(true); });
beforeEach(async () => {
    page = await browser.newPage();
    browserErrors = [];
    page.on("pageerror", error => browserErrors.push(error));
    page.setDefaultTimeout(2500);
    deleted = [];
    deleteStatus = 200;
    beforeDeleteResponse = undefined;
    await page.route("**/api/**", async route => {
        const { pathname } = new URL(route.request().url());
        const canvasId = pathname.match(/^\/api\/canvas-projects\/(root|sibling|summary|solo)$/)?.[1];
        if (canvasId && route.request().method() === "DELETE") {
            deleted.push(canvasId);
            await beforeDeleteResponse?.();
            await route.fulfill({ status: deleteStatus, json: deleteStatus === 200 ? { code: 0, data: null } : { code: 500, msg: "测试删除失败" } });
        } else if (canvasId === "summary" && route.request().method() === "GET") {
            await route.fulfill({ json: { code: 0, data: { project: {
                id: "summary", workspaceProjectId: "root", revision: 1, title: "测试项目", canvasTitle: "摘要画布",
                createdAt: "2026-01-03T00:00:00Z", updatedAt: "2026-01-03T00:00:00Z", connections: [], chatSessions: [],
                nodes: [{ id: "remote", type: "text", title: "完整画布内容", position: { x: 0, y: 0 }, width: 100, height: 100 }],
            } } } });
        } else if (pathname === "/api/assistant/sessions") {
            await route.fulfill({ json: { code: 0, data: { sessions: [], currentSessionId: null } } });
        } else if (/^\/api\/assistant\/canvases\/[^/]+\/goals$/.test(pathname)) {
            await route.fulfill({ json: { code: 0, data: [] } });
        } else {
            await route.abort();
        }
    });
});
afterEach(async () => {
    await page?.close();
    expect(browserErrors).toEqual([]);
});

async function openDelete(title: string) {
    await page.getByRole("button", { name: `画布操作：${title}`, exact: true }).click();
    await page.getByRole("menuitem", { name: "删除", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await dialog.waitFor();
    expect(await dialog.textContent()).toContain(title);
    return dialog;
}

test("the row menu can open by keyboard and cancelling sends no deletion", async () => {
    await page.goto(new URL("/canvas/root", server.url).href);
    await page.getByRole("button", { name: "画布操作：同组画布", exact: true }).press("Enter");
    await page.waitForFunction(() => Boolean(document.activeElement?.closest('[role="menu"]')));
    expect(await page.getByRole("menuitem").allTextContents()).toEqual(["重命名", "复制画布", "移动至…", "删除"]);
    await page.keyboard.press("End");
    await page.waitForFunction(() => document.activeElement?.getAttribute("role") === "menuitem");
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog");
    await dialog.waitFor();
    expect(deleted).toEqual([]);
    await dialog.getByRole("button", { name: "取消", exact: true }).click();
    await dialog.waitFor({ state: "detached" });
    expect(deleted).toEqual([]);
    expect(new URL(page.url()).pathname).toBe("/canvas/root");
    await page.getByRole("link", { name: "同组画布", exact: true }).waitFor();
});

test("the row menu saves a renamed canvas, copies its latest edit and moves the copy only", async () => {
    const writes: Partial<CanvasProject>[] = [];
    await page.route("**/api/ops/canvas.document.*", async route => {
        const { params } = route.request().postDataJSON();
        writes.push({ id: params.canvasId, ...(params.document ?? params.fields) });
        const revision = (params.baseRevision ?? params.expectedRevision) + 1;
        await route.fulfill({ json: { code: 0, data: { revision, result: { canvasId: params.canvasId, revision } } } });
    });
    await page.route("**/api/canvas-projects/*", async route => {
        if (route.request().method() !== "PUT") return route.fallback();
        const { project } = route.request().postDataJSON();
        writes.push(project);
        await route.fulfill({ json: { code: 0, data: { project: { ...project, revision: 1 } } } });
    });
    await page.goto(new URL("/canvas/root", server.url).href);
    const action = async (title: string, name: string) => {
        await page.getByRole("button", { name: `画布操作：${title}`, exact: true }).click();
        await page.getByRole("menuitem", { name, exact: true }).click();
    };
    const dialog = page.getByRole("dialog");
    await action("根画布", "重命名");
    await dialog.getByRole("textbox", { name: "画布名称" }).fill("开场");
    await dialog.getByRole("button", { name: "确定" }).click();
    await dialog.waitFor({ state: "detached" });
    expect(writes[0]).toMatchObject({ id: "root", canvasTitle: "开场" });
    await page.getByRole("button", { name: "编辑测试画布" }).click();
    await action("开场", "复制画布");
    await page.getByText("画布副本已创建", { exact: true }).waitFor();
    expect(writes[1]).toMatchObject({ canvasTitle: "开场 副本", workspaceProjectId: "root", nodes: [{ title: "本地编辑" }] });
    expect(writes[1].id).not.toBe("root");
    await action("开场 副本", "移动至…");
    await dialog.getByRole("combobox", { name: "目标项目" }).click();
    await page.locator(".ant-select-item-option").getByText("独立项目", { exact: true }).click();
    await dialog.getByRole("button", { name: "移动", exact: true }).click();
    await dialog.waitFor({ state: "detached" });
    expect(writes[2]).toMatchObject({ id: writes[1].id, workspaceProjectId: "solo" });
    expect(new URL(page.url()).pathname).toBe("/canvas/root");
    expect(await page.getByRole("link", { name: "开场", exact: true }).getAttribute("aria-current")).toBe("page");
    await page.getByRole("button", { name: "测试项目", exact: true }).click();
    await page.getByRole("link", { name: "开场 副本", exact: true }).click();
    await page.waitForURL(`**/canvas/${writes[1].id}`);
    await page.getByText("本地编辑", { exact: true }).waitFor();
}, 12_000);

test("deleting a non-current summary keeps dispatch open and records the complete deleted canvas", async () => {
    const currentUrl = new URL("/canvas/root?dispatch=main", server.url).href;
    await page.goto(currentUrl);
    const dialog = await openDelete("摘要画布");
    await dialog.getByRole("button", { name: "删除", exact: true }).click();
    await dialog.waitFor({ state: "detached" });
    expect(deleted).toEqual(["summary"]);
    expect(page.url()).toBe(currentUrl);
    await page.getByRole("link", { name: "摘要画布", exact: true }).waitFor({ state: "detached" });
    expect(await page.getByRole("link", { name: "根画布", exact: true }).getAttribute("aria-current")).toBe("page");
    expect(await page.getByLabel("删除历史").textContent()).toBe("summary 完整画布内容");
});

test("failed current root deletion preserves local edits, then retry opens a same-group canvas", async () => {
    const currentUrl = new URL("/canvas/root?dispatch=main", server.url).href;
    await page.goto(currentUrl);
    await page.getByRole("button", { name: "编辑测试画布" }).click();
    const dialog = await openDelete("根画布");
    deleteStatus = 500;
    const confirm = dialog.getByRole("button", { name: "删除", exact: true });
    await confirm.click();
    expect(await dialog.getByRole("alert").textContent()).toBe("测试删除失败");
    expect(deleted).toEqual(["root"]);
    expect(page.url()).toBe(currentUrl);
    await page.getByText("本地编辑", { exact: true }).waitFor();
    expect(await page.getByLabel("删除历史").textContent()).toBe("");

    deleteStatus = 200;
    await confirm.click();
    await page.waitForURL("**/canvas/sibling");
    await dialog.waitFor({ state: "detached" });
    expect(deleted).toEqual(["root", "root"]);
    await page.getByRole("link", { name: "根画布", exact: true }).waitFor({ state: "detached" });
    await page.getByRole("link", { name: "摘要画布", exact: true }).waitFor();
    expect(await page.getByRole("link", { name: "同组画布", exact: true }).getAttribute("aria-current")).toBe("page");
    expect(await page.getByLabel("删除历史").textContent()).toBe("root 本地编辑");
});

test("deleting the only canvas returns to the library", async () => {
    await page.goto(new URL("/canvas/solo", server.url).href);
    const dialog = await openDelete("独立画布");
    await dialog.getByRole("button", { name: "删除", exact: true }).click();
    await page.waitForURL("**/canvas");
    await page.getByRole("heading", { name: "画布库" }).waitFor();
    expect(deleted).toEqual(["solo"]);
    await page.getByRole("button", { name: "测试项目", exact: true }).waitFor();
});

test("completing a pending deletion does not redirect after browser back opens another canvas", async () => {
    const started = Promise.withResolvers<void>();
    const finished = Promise.withResolvers<void>();
    beforeDeleteResponse = () => {
        started.resolve();
        return finished.promise;
    };
    await page.goto(new URL("/canvas/solo", server.url).href);
    await page.getByRole("button", { name: "测试项目", exact: true }).click();
    await page.getByRole("link", { name: "根画布", exact: true }).click();
    await page.waitForURL("**/canvas/root");
    const dialog = await openDelete("根画布");
    try {
        await dialog.getByRole("button", { name: "删除", exact: true }).click();
        await started.promise;
        await page.goBack();
        await page.waitForURL("**/canvas/solo");
    } finally {
        finished.resolve();
    }
    await dialog.waitFor({ state: "detached" });
    expect(deleted).toEqual(["root"]);
    expect(new URL(page.url()).pathname).toBe("/canvas/solo");
    await page.getByRole("link", { name: "同组画布", exact: true }).waitFor();
});

test("project deletion requires confirmation and removes only the selected group", async () => {
    await page.goto(new URL("/canvas/sibling", server.url).href);
    const remove = page.getByRole("button", { name: "删除项目：测试项目" });
    await remove.click();
    const dialog = page.getByRole("dialog");
    expect(await dialog.textContent()).toContain("3 个画布");
    await dialog.getByRole("button", { name: "取消" }).click();
    expect(deleted).toEqual([]);
    await remove.click();
    await dialog.getByRole("button", { name: "删除", exact: true }).click();
    await page.getByRole("heading", { name: "画布库" }).waitFor();
    expect(deleted.sort()).toEqual(["root", "sibling", "summary"]);
    expect(await remove.count()).toBe(0);
    expect(await page.getByRole("button", { name: "独立项目", exact: true }).count()).toBe(1);
});
