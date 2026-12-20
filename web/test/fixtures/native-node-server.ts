import { expect } from "bun:test";
import { existsSync } from "node:fs";
import { chromium } from "playwright";

export async function startNativeNodeHarness() {
    let submitted: Record<string, unknown> | undefined;
    let confirmedLovartJob: string | undefined;
    const operations: string[] = [];
    const build = await Bun.build({ entrypoints: [`${import.meta.dir}/native-node-generation-harness.tsx`], target: "browser", define: {
        "import.meta.env.DEV": "false", "import.meta.env.PROD": "true", "import.meta.env.MODE": '"production"',
        "import.meta.env.VITE_CANVAS_LOCAL_MODE": '"true"', "import.meta.env.VITE_CANVAS_BACKEND_URL": '"/api"', "process.env.NODE_ENV": '"production"',
    }, plugins: [{ name: "fixture", setup(builder) {
        builder.onResolve({ filter: /^@\/components\/model-logo$/ }, () => ({ path: "model-logo", namespace: "icons" }));
        builder.onLoad({ filter: /.*/, namespace: "icons" }, () => ({ contents: "export function ModelLogo() { return null; }", loader: "js" }));
        builder.onResolve({ filter: /^@\/services\/local-workspace-repository$/ }, args => args.importer.endsWith("/use-canvas-native-node-generation.ts")
            ? { path: "save", namespace: "document" } : undefined);
        builder.onLoad({ filter: /.*/, namespace: "document" }, () => ({ contents: "export async function persistCanvasDocument() { await fetch('/save', { method: 'POST' }); }", loader: "js" }));
        builder.onResolve({ filter: /^@\// }, args => ({ path: Bun.resolveSync(`../../src/${args.path.slice(2)}`, import.meta.dir) }));
    } }] });
    expect(build.success).toBe(true);
    const js = await build.outputs.find(output => output.path.endsWith(".js"))!.text();
    const css = await build.outputs.find(output => output.path.endsWith(".css"))!.text();
    const ok = (data: unknown) => Response.json({ code: 0, data });
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(req) {
        const { pathname } = new URL(req.url);
        switch (pathname) {
            case "/harness.js": return new Response(js, { headers: { "Content-Type": "application/javascript" } });
            case "/harness.css": return new Response(css, { headers: { "Content-Type": "text/css" } });
            case "/save": operations.push("save"); return ok({});
            case "/api/assistant/ui-session": return ok({ token: "fixture", expiresAt: new Date(Date.now() + 1800000).toISOString() });
            case "/api/assistant/local-creation/providers/codex": return ok({ available: true, connected: true, imageModels: ["codex-image-fixture"] });
            case "/api/assistant/local-creation/providers/dreamina": return ok({ available: true, connected: true, imageModels: ["5.0"], videoModels: ["seedance2.5"] });
            case "/api/assistant/local-creation/providers/dreamina/video-options": return ok({ ratios: ["16:9","9:16"], resolutions: ["480p","720p","1080p"], durations: [4,5,6,7], defaults: {ratio:"16:9",resolution:"720p",durationSeconds:5} });
            case "/api/assistant/local-creation/providers/lovart": return ok({ available: true, connected: true });
            case "/api/assistant/local-creation/providers/gemini-web": return ok({ available: true, connected: true, catalogReady: true,
                imageModels: ["Nano Banana 3"], videoModels: ["Gemini Omni 1.2 Flash"] });
            case "/api/assistant/local-creation/providers/google-flow": {
                const musicCatalogPending = req.headers.get("referer")?.includes("music-catalog-pending");
                return ok({ available: true, connected: true, audioConnected: true, automaticTabs: true,
                    flowSettings: true, catalogReady: true, imageModels: ["Nano Banana 2.1"], videoModels: ["Omni 1.2 Flash"],
                    audioModels: musicCatalogPending ? [] : ["Lyria 3.5"] });
            }
            case "/api/assistant/local-creation/jobs/previous-creation/settings": return ok({ model: "Omni 1.2 Flash", ratio: "16:9", resolution: "360p", durationSeconds: 3 });
            case "/api/assistant/local-creation/jobs": {
                submitted = await req.json();
                operations.push("submit");
                if (submitted!.provider === "lovart") {
                    return ok({ id: submitted!.id, provider: "lovart", kind: submitted!.kind, state: "awaiting_confirmation", confirmationCredits: 3 });
                }
                return ok({ id: submitted!.id, provider: submitted!.provider, kind: submitted!.kind, state: "running" });
            }
            case "/api/resources/copied-image": return ok({ resource: { id: "copied-image", kind: submitted?.kind || "image", status: "ready",
                size: 900, width: 200, height: 300, mimeType: "image/png" } });
        }
        if (submitted?.provider === "lovart" && pathname === `/api/assistant/local-creation/jobs/${submitted.id}/confirm`) {
            const quote = await req.json();
            if (quote.credits !== 3) return new Response(null, { status: 400 });
            confirmedLovartJob = String(submitted.id);
            return ok({ id: submitted.id, provider: "lovart", kind: submitted.kind, state: "running" });
        }
        if (pathname === `/api/assistant/local-creation/jobs/${submitted?.id}`) {
            if (submitted!.provider === "lovart" && confirmedLovartJob !== submitted!.id) {
                return ok({ id: submitted!.id, provider: "lovart", kind: submitted!.kind, state: "awaiting_confirmation", confirmationCredits: 3 });
            }
            return ok({ id: submitted!.id, provider: submitted!.provider, kind: submitted!.kind, state: "completed", resourceId: "copied-image", prompt: submitted!.prompt });
        }
        if (pathname.startsWith("/api/")) return ok({});
        return new Response('<!doctype html><link rel="stylesheet" href="/harness.css"><div id="root"></div><script type="module" src="/harness.js"></script>', { headers: { "Content-Type": "text/html" } });
    } });
    const executablePath = [process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].find((path): path is string => Boolean(path && existsSync(path)));
    const browser = await chromium.launch({ headless: true, executablePath });
    return { browser, server, operations, get submitted() { return submitted; } };
}
