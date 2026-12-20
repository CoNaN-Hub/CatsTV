import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { chromium, type Browser } from "playwright";

let browser: Browser;
let server: ReturnType<typeof Bun.serve>;

beforeAll(async () => {
    const stubModules: Record<string, string> = {
        "@/components/canvas/director/director-viewport": `
            import { forwardRef, useImperativeHandle } from "react";
            export const DirectorViewport = forwardRef(function DirectorViewport(_props, ref) {
                useImperativeHandle(ref, () => ({
                    readCameraTransform: () => ({ position: [0, 2, 5], target: [0, 1, 0], fov: 45 }),
                    readPlacementIntent: () => null,
                    captureReviewFrame: async (id, scene, signal, time = 0) => {
                        if (scene !== _props.scene || _props.playhead !== time || !scene.cameras.some(c => c.id === id)) {
                            throw Error("incorrect frame");
                        }
                        const canvas = document.createElement("canvas");
                        canvas.width = 144; canvas.height = 81;
                        const ctx = canvas.getContext("2d");
                        if (time > 0.1 && time < 3.8) {
                            ctx.fillStyle = "#fffff0";
                            ctx.fillRect(0, 35, 25, 25);
                        }
                        ctx.fillText(String(time), 5, 25);
                        return new Promise(resolve => canvas.toBlob(resolve));
                    },
                }), [_props.scene, _props.playhead]);
                return <div data-testid="stub-director-viewport" />;
            });
        `,
        "@/components/canvas/director/director-sequencer": `
            export function DirectorSequencer(props) {
                const calls = window.__sequencerProps || (window.__sequencerProps = []);
                calls.push(props);
                const firstObj = props.objects?.[0];
                const firstKf = firstObj?.keyframes?.[0];
                return (
                    <div data-testid="stub-director-sequencer">
                        <span data-testid="seq-kf-count">{firstObj?.keyframes?.length ?? 0}</span>
                        <span data-testid="seq-kf-easing">{firstKf?.easing ?? ""}</span>
                        <button
                            type="button"
                            data-testid="seq-ease-kf"
                            onClick={() => props.onSetKeyframeEasing({ track: "object-transform", objectId: firstObj.id, keyframeId: firstKf.id }, "linear")}
                        >ease</button>
                        <button
                            type="button"
                            data-testid="seq-delete-kf"
                            onClick={() => props.onDeleteKeyframe({ track: "object-transform", objectId: firstObj.id, keyframeId: firstKf.id })}
                        >delete</button>
                    </div>
                );
            }
        `,
        "@react-three/drei": `
            export const Html = () => null;
            export const TransformControls = () => null;
            export const Line = (props) => {
                const lines = window.__dreiLines || (window.__dreiLines = []);
                lines.push(props);
                return null;
            };
        `,
    };

    const harnessEntry = `
        import { App } from "antd";
        import { QueryClientProvider } from "@tanstack/react-query";
        import { appQueryClient } from "@/lib/query-client";
        import { encodeChannelModel, useConfigStore } from "@/stores/use-config-store";
        import { useState } from "react";
        import { createRoot } from "react-dom/client";

        import { CanvasDirectorWorkbench } from "@/components/canvas/director/canvas-director-workbench";
        import { DirectorTransformPath } from "@/components/canvas/director/director-viewport-camera";
        import { createDirectorObject, createDirectorScene } from "@/lib/canvas/director/director-scene";
        import { useUserStore } from "@/stores/use-user-store";

        const scenario = new URLSearchParams(window.location.search).get("scenario") || "workbench";

        function WorkbenchHarness() {
            useUserStore.setState({ hydrated: true, storageMode: "local", user: null });
            const [published, setPublished] = useState<Array<{ kfCount: number; easing?: string }>>([]);
            (window as unknown as Record<string, unknown>).__publishedScenes = published;

            const [initialScene] = useState(() => {
                const base = createDirectorScene();
                const obj = {
                    ...createDirectorObject("box", "道具箱"),
                    id: "obj-kf-1",
                    keyframes: [{
                        id: "kf-1",
                        time: 1,
                        transform: { position: [1, 0, 0] as [number, number, number], rotation: [0, 0, 0] as [number, number, number], scale: [1, 1, 1] as [number, number, number] },
                    }],
                };
                const next = { ...base, objects: [obj] };
                (window as unknown as Record<string, unknown>).__latestScene = next;
                return next;
            });

            return (
                <CanvasDirectorWorkbench
                    open
                    scene={initialScene}
                    projectId="proj-director-wiring"
                    imageNodes={[]}
                    onboardingScope="director-wiring-test-scope"
                    onClose={() => undefined}
                    onChange={(next) => {
                        (window as unknown as Record<string, unknown>).__latestScene = next;
                        const obj = next.objects.find((item) => item.id === "obj-kf-1");
                        setPublished((prev) => [...prev, { kfCount: obj?.keyframes.length ?? -1, easing: obj?.keyframes[0]?.easing }]);
                    }}
                    onApply={async () => undefined}
                    onDeleteImageNode={() => undefined}
                />
            );
        }

        function PathLineHarness() {
            const events = (window as unknown as { __pathEvents?: { selected: number; claimed: number[] } }).__pathEvents
                || ((window as unknown as { __pathEvents: { selected: number; claimed: number[] } }).__pathEvents = { selected: 0, claimed: [] });
            const keyframes = [
                { id: "k1", time: 0, transform: { position: [0, 0, 0] as [number, number, number], rotation: [0, 0, 0] as [number, number, number], scale: [1, 1, 1] as [number, number, number] } },
                { id: "k2", time: 2, transform: { position: [2, 0, 0] as [number, number, number], rotation: [0, 0, 0] as [number, number, number], scale: [1, 1, 1] as [number, number, number] } },
            ];
            return (
                <DirectorTransformPath
                    keyframes={keyframes}
                    playhead={0}
                    color="#ffffff"
                    onSelectPath={() => { events.selected += 1; }}
                    onClaimPointer={(ms) => { events.claimed.push(ms); }}
                />
            );
        }

        if (scenario === "agent") useConfigStore.getState().updateConfig("assistantModel", encodeChannelModel("local-codex", "scene-test"));
        createRoot(document.getElementById("root")!).render(
            <QueryClientProvider client={appQueryClient}><App>{scenario === "path-line" ? <PathLineHarness /> : <WorkbenchHarness />}</App></QueryClientProvider>,
        );
    `;

    const build = await Bun.build({
        entrypoints: ["director-workbench-wiring-entry"],
        target: "browser",
        external: ["/cat-mark.svg"],
        define: {
            "import.meta.env.DEV": "false",
            "import.meta.env.PROD": "true",
            "import.meta.env.MODE": '"production"',
            "import.meta.env.VITE_CANVAS_LOCAL_MODE": '"true"',
            "import.meta.env.VITE_CANVAS_BACKEND_URL": '"/api"',
            __APP_VERSION__: '"0.0.0-test"',
            "process.env.NODE_ENV": '"production"',
        },
        plugins: [
            {
                name: "director-workbench-wiring-harness",
                setup(builder) {
                    builder.onResolve({ filter: /^director-workbench-wiring-entry$/ }, () => ({ path: "entry", namespace: "dir-entry" }));
                    builder.onResolve({ filter: /\.css$/ }, (args) => ({ path: args.path, namespace: "css-noop" }));
                    builder.onResolve({
                        filter: /^@\/components\/canvas\/director\/(?:director-viewport|director-sequencer)$|^\.\/(?:director-viewport|director-sequencer)$|^@react-three\/drei$/,
                    }, (args) => ({
                        path: args.path.startsWith("./") ? `@/components/canvas/director/${args.path.slice(2)}` : args.path,
                        namespace: "stub-mod",
                    }));
                    builder.onResolve({ filter: /^@\// }, (args) => ({
                        path: Bun.resolveSync("../src/" + args.path.slice(2), import.meta.dir),
                    }));
                    builder.onLoad({ filter: /.*/, namespace: "dir-entry" }, () => ({
                        contents: harnessEntry,
                        loader: "tsx",
                        resolveDir: import.meta.dir,
                    }));
                    builder.onLoad({ filter: /.*/, namespace: "stub-mod" }, (args) => ({
                        contents: stubModules[args.path] || "",
                        loader: "tsx",
                        resolveDir: import.meta.dir,
                    }));
                    builder.onLoad({ filter: /.*/, namespace: "css-noop" }, () => ({ contents: "", loader: "js" }));
                },
            },
        ],
    });
    if (!build.success) throw new Error(build.logs.map((item) => item.message || String(item)).join("\n"));

    const assets = new Map(
        await Promise.all(
            build.outputs.map(async (output) => [
                "/" + output.path.split("/").pop()!,
                { body: await output.text(), contentType: output.path.endsWith(".css") ? "text/css" : "application/javascript" },
            ] as const),
        ),
    );
    const entryJs = "/" + build.outputs.find((output) => output.kind === "entry-point")!.path.split("/").pop()!;

    server = Bun.serve({
        port: 0,
        fetch(request) {
            const path = new URL(request.url).pathname;
            const asset = assets.get(path);
            if (asset) return new Response(asset.body, { headers: { "Content-Type": asset.contentType } });
            if (path.startsWith("/api/")) return Response.json({ code: 0, data: {}, msg: "ok" });
            return new Response(`<!doctype html><html><meta charset="utf-8"><div id="root"></div><script type="module" src="${entryJs}"></script></html>`, {
                headers: { "Content-Type": "text/html" },
            });
        },
    });
    const executablePath = [process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].find((path): path is string =>
        Boolean(path && existsSync(path)),
    );
    browser = await chromium.launch({ executablePath, headless: true });
}, 60_000);

afterAll(async () => {
    await browser?.close();
    server?.stop(true);
});

test("CanvasDirectorWorkbench wires onboarding restart, sequencer keyframe easing/delete commit history, and writeAndPublish", async () => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    try {
        await page.goto(`${server.url}?scenario=workbench`);

        const onboarding = page.locator('[aria-label="导演台上手引导"]');
        await onboarding.waitFor({ timeout: 5000 });
        await onboarding.getByRole("button", { name: "跳过引导" }).click();
        await onboarding.waitFor({ state: "hidden", timeout: 5000 });

        await page.locator('[data-director-rail-help="true"]').click();
        await onboarding.waitFor({ timeout: 5000 });

        await page.locator('[aria-label="动画时间轴"]').click();
        await page.locator('[data-testid="stub-director-sequencer"]').waitFor({ timeout: 5000 });
        expect(await page.locator('[data-testid="seq-kf-count"]').textContent()).toBe("1");

        await page.locator('[data-testid="seq-ease-kf"]').click();
        await page.waitForFunction(() => document.querySelector('[data-testid="seq-kf-easing"]')?.textContent === "linear");

        await page.locator('[data-testid="seq-delete-kf"]').click();
        await page.waitForFunction(() => document.querySelector('[data-testid="seq-kf-count"]')?.textContent === "0");

        const undoPlatformKey = process.platform === "darwin" ? "Meta+z" : "Control+z";
        await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
        await page.keyboard.press(undoPlatformKey);
        await page.waitForFunction(() => document.querySelector('[data-testid="seq-kf-count"]')?.textContent === "1");

        const published = await page.evaluate(() => (window as unknown as { __publishedScenes: Array<{ kfCount: number; easing?: string }> }).__publishedScenes);
        expect(published).toEqual([
            { kfCount: 1, easing: "linear" },
            { kfCount: 0, easing: undefined },
            { kfCount: 1, easing: "linear" },
        ]);
    } finally {
        await page.close();
    }
});

test("CanvasDirectorWorkbench routes Delete and Backspace shortcuts, guards interactive buttons, and consumes the event", async () => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    try {
        await page.goto(`${server.url}?scenario=workbench`);

        const onboarding = page.locator('[aria-label="导演台上手引导"]');
        await onboarding.waitFor({ timeout: 5000 });
        await onboarding.getByRole("button", { name: "跳过引导" }).click();
        await onboarding.waitFor({ state: "hidden", timeout: 5000 });

        await page.getByRole("button", { name: "场景", exact: true }).click();
        const sceneTree = page.locator('[data-director-scene-tree="true"]');
        await sceneTree.getByText("道具箱", { exact: true }).waitFor({ timeout: 5000 });
        await sceneTree.getByText("道具箱", { exact: true }).click();

        await page.evaluate(() => {
            const win = window as unknown as { __laterKeydowns?: string[] };
            win.__laterKeydowns = [];
            window.addEventListener("keydown", (event) => {
                win.__laterKeydowns!.push(event.key);
            });
            document.querySelector<HTMLElement>('button[aria-label="场景"]')?.focus();
        });
        await page.keyboard.press("Backspace");
        const afterButtonBackspace = await page.evaluate(() => ({
            objects: (window as unknown as { __latestScene?: { objects: unknown[] } }).__latestScene?.objects.length ?? -1,
            keys: (window as unknown as { __laterKeydowns?: string[] }).__laterKeydowns,
        }));
        expect(afterButtonBackspace.objects).toBe(1);
        expect(afterButtonBackspace.keys).toEqual(["Backspace"]);

        await page.evaluate(() => {
            (window as unknown as { __laterKeydowns: string[] }).__laterKeydowns = [];
            (document.activeElement as HTMLElement | null)?.blur();
        });
        await page.keyboard.press("Delete");
        await page.waitForFunction(() => (window as unknown as { __latestScene?: { objects: unknown[] } }).__latestScene?.objects.length === 0);
        expect(await sceneTree.getByText("道具箱", { exact: true }).count()).toBe(0);
        expect(await page.evaluate(() => (window as unknown as { __laterKeydowns?: string[] }).__laterKeydowns)).toEqual([]);

        await page.evaluate(() => {
            (window as unknown as { __laterKeydowns: string[] }).__laterKeydowns = [];
            (document.activeElement as HTMLElement | null)?.blur();
        });
        await page.keyboard.press("Backspace");
        expect(await page.evaluate(() => (window as unknown as { __laterKeydowns?: string[] }).__laterKeydowns)).toEqual([]);
    } finally {
        await page.close();
    }
});

test("DirectorTransformPath binds onPointerDown on its rendered Line hit area to select path and claim pointer", async () => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    try {
        await page.goto(`${server.url}?scenario=path-line`);
        await page.waitForFunction(() => Boolean((window as unknown as { __dreiLines?: unknown[] }).__dreiLines?.length), undefined, {
            timeout: 5000,
        });
        const result = await page.evaluate(() => {
            const win = window as unknown as {
                __dreiLines: Array<{ lineWidth?: number; onPointerDown?: (e: { button: number; stopPropagation: () => void }) => void }>;
                __pathEvents: { selected: number; claimed: number[] };
            };
            const hitLine = win.__dreiLines.find((line) => typeof line.onPointerDown === "function");
            let stopped = 0;
            hitLine?.onPointerDown?.({ button: 0, stopPropagation: () => { stopped += 1; } });
            return { hitWidth: hitLine?.lineWidth, stopped, events: win.__pathEvents };
        });
        expect(result.hitWidth).toBe(16);
        expect(result.stopped).toBe(1);
        expect(result.events).toEqual({ selected: 1, claimed: [250] });
    } finally {
        await page.close();
    }
});

test("director instruction uses the selected channel, supports follow-up edits, one-step undo and stopping late replies", async () => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const sent: { prompt: string; model: string; provider: string }[] = [];
    const replyByJob = new Map<string, number>();
    const replies = [
        { objects: [{ kind: "standard_female", name: "店长", position: [1, 0, 0], pose: "wave" }] },
        { updates: [{ index: 1, position: [2, 0, 0] }] },
        { objects: [{ kind: "unknown" }] },
    ];
    try {
        await page.route("**/api/assistant/**", async route => {
            const url = new URL(route.request().url());
            let data: unknown = {};
            if (url.pathname.endsWith("/ui-session")) data = { token: "test", expiresAt: new Date(Date.now() + 120000).toISOString() };
            if (url.pathname.endsWith("/providers/codex")) data = { connected: true, models: ["scene-test"] };
            if (url.pathname.includes("/tools/director-scene/jobs/")) {
                const id = url.pathname.split("/").at(-1)!;
                const job = { id, provider: "codex", kind: "text" };
                if (route.request().method() === "POST") {
                    replyByJob.set(id, sent.length);
                    sent.push(route.request().postDataJSON());
                    data = { ...job, state: "running" };
                } else {
                    const index = replyByJob.get(id);
                    if (index === undefined) return route.fulfill({ status: 404 });
                    if (index >= replies.length) await new Promise(resolve => setTimeout(resolve, 300));
                    data = { ...job, state: "completed", text: JSON.stringify(replies[index] || replies[0]) };
                }
            }
            await route.fulfill({ json: { code: 0, data, msg: "ok" } });
        });
        await page.goto(`${server.url}?scenario=agent`);
        await page.getByRole("button", { name: "跳过引导" }).click();
        const box = page.getByRole("textbox", { name: "场景描述" });
        await box.fill("增加一位招手的店长");
        await page.waitForFunction(() => document.querySelector<HTMLSelectElement>('select[aria-label="搭景模型"]')?.value);
        await page.getByRole("checkbox", { name: "看图检查并调整" }).uncheck();
        await box.press("Enter");
        const positions = () => page.evaluate(() => (window as any).__latestScene.objects.map((o: any) => o.transform.position));
        await page.waitForFunction(() => (window as any).__latestScene.objects.length === 2);
        expect(sent[0]).toMatchObject({ provider: "codex", model: "scene-test" });
        expect(sent[0].prompt).toContain("增加一位招手的店长");
        expect(await positions()).toEqual([[0, 0.5, 0], [1, 0, 0]]);
        await box.fill("店长再往右一米");
        await page.getByRole("button", { name: "让 Agent 搭建场景" }).click();
        await page.waitForFunction(() => (window as any).__latestScene.objects[1].transform.position[0] === 2);
        expect(sent[1].prompt).toContain("店长");
        await box.blur();
        await page.keyboard.press(process.platform === "darwin" ? "Meta+z" : "Control+z");
        await page.waitForFunction(() => (window as any).__latestScene.objects[1].transform.position[0] === 1);
        await box.fill("错误返回测试");
        await box.press("Enter");
        await page.getByRole("alert").filter({ hasText: "搭景方案" }).waitFor();
        expect(await box.inputValue()).toBe("错误返回测试");
        await box.fill("停止后不要应用");
        const submitted = page.waitForRequest(req => req.url().includes("/tools/director-scene/jobs/") && req.method() === "GET");
        await box.press("Enter");
        await submitted;
        await page.getByRole("button", { name: "停止等待搭景" }).click();
        await page.waitForTimeout(400);
        expect(await positions()).toEqual([[0, 0.5, 0], [1, 0, 0]]);
        expect(sent).toHaveLength(4);
    } finally {
        await page.close();
    }
}, 30_000);

test("visual review captures every angle, publishes once and switches shots without rebinding before undo", async () => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const images: string[][] = [];
    const prompts: string[] = [];
    const planByJob = new Map<string, number>();
    const plans = [
        { cameras: [{ name: "反打", position: [2, 1.4, 1.2], target: [-1, 1.45, 0], focalLength: 55, duration: 4, motion: [{ time: 4, position: [1.85, 1.4, 1.4] }] }] },
        { cameraUpdates: [{ index: 1, focalLength: 50 }] },
        {},
    ];
    let uploads = 0;
    try {
        await page.route("**/api/**", async route => {
            const path = new URL(route.request().url()).pathname;
            let data: unknown = {};
            if (path.endsWith("/ui-session")) data = { token: "test", expiresAt: new Date(Date.now() + 120000).toISOString() };
            if (path.endsWith("/resources")) data = { resource: { id: String(++uploads).padStart(32, "0"), mimeType: "image/png" } };
            if (path.endsWith("/providers/codex")) data = { connected: true, models: ["scene-test"] };
            if (path.includes("/tools/director-scene/jobs/")) {
                const id = path.split("/").at(-1)!;
                const job = { id, provider: "codex", kind: "text" };
                if (route.request().method() === "POST") {
                    planByJob.set(id, images.length);
                    images.push(route.request().postDataJSON().images);
                    prompts.push(route.request().postDataJSON().prompt);
                    data = { ...job, state: "running" };
                } else {
                    const index = planByJob.get(id);
                    if (index === undefined) return route.fulfill({ status: 404 });
                    data = { ...job, state: "completed", text: JSON.stringify({ assessment: "检查画面", plan: plans[index] }) };
                }
            }
            await route.fulfill({ json: { code: 0, data, msg: "ok" } });
        });
        await page.goto(`${server.url}?scenario=agent`);
        await page.getByRole("button", { name: "跳过引导" }).click();
        const box = page.getByRole("textbox", { name: "场景描述" });
        await box.fill("增加反打");
        const visual = page.getByRole("checkbox", { name: "看图检查并调整" });
        await page.waitForFunction(() => document.querySelector<HTMLSelectElement>('select[aria-label="搭景模型"]')?.value);
        expect(await visual.isChecked()).toBe(true);
        await page.getByRole("checkbox", { name: "自动多机位" }).check();
        await box.press("Enter");
        const report = page.getByRole("region", { name: "机位检查结果" });
        await report.or(page.locator(".director-agent").getByRole("alert")).first().waitFor({ timeout: 5000 });
        expect(await page.locator(".director-agent").getByRole("alert").allTextContents()).toEqual([]);
        expect(images.map(v => v.length)).toEqual([1, 2, 2]);
        expect(prompts[0]).not.toContain("采样测光");
        expect(prompts[1]).toContain("采样测光：机位1");
        expect(prompts[2]).toContain("高亮");
        expect(await page.evaluate(() => (window as any).__publishedScenes.length)).toBe(1);
        const current = () => page.evaluate(() => (window as any).__latestScene);
        const before = await current();
        expect(before.cameras[1].focalLength).toBe(50);
        await report.getByRole("button", { name: "反打" }).click();
        const after = await current();
        const samples = report.getByRole("button", { name: /[0-9] s$/ });
        expect(await samples.count()).toBe(6);
        await samples.nth(3).click();
        expect(await samples.nth(3).getAttribute("aria-pressed")).toBe("true");
        expect(after.shots).toEqual(before.shots);
        expect(after.activeShotId).toBe(before.shots[1].id);
        await page.getByRole("button", { name: "关闭检查结果" }).click();
        await page.keyboard.press(process.platform === "darwin" ? "Meta+z" : "Control+z");
        await page.waitForFunction(() => (window as any).__latestScene.shots.length === 1, undefined, { timeout: 3000 });
        expect((await current()).cameras).toHaveLength(1);
    } finally {
        await page.close();
    }
}, 20_000);
