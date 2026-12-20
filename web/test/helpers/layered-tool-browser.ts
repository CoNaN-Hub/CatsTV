import { afterAll, beforeAll } from "bun:test";
import { resolve } from "node:path";
import { chromium, type Browser, type Page } from "playwright";

let browser: Browser;
let script: string;
let styles: string;

async function buildHarness() {
    const fixture = resolve(import.meta.dir, "../fixtures/artwork-layers-harness.tsx");
    const stubs = new Set([
        "@/services/tool-generation/model-policy", "@/services/tool-generation/tool-channels",
        "@/services/tool-generation/bridge", "@/services/api/resources", "@/services/desktop-media-save",
        "../atelier/transfer", "../tools-delivery",
    ]);
    const build = await Bun.build({
        entrypoints: [fixture], target: "browser",
        define: { "import.meta.env": "{}", "process.env.NODE_ENV": '"production"' },
        plugins: [{ name: "local-tool", setup(builder) {
            builder.onResolve({ filter: /.*/ }, args => {
                if (stubs.has(args.path)) return { path: fixture };
                if (args.path.startsWith("@/")) return { path: Bun.resolveSync("../../src/" + args.path.slice(2), import.meta.dir) };
            });
        } }],
    });
    if (!build.success) throw new Error(build.logs.join("\n"));
    script = await build.outputs.find(output => output.path.endsWith(".js"))!.text();
    styles = await build.outputs.find(output => output.path.endsWith(".css"))!.text();
}

// Bun caches imported helpers across suites, but scopes hooks to the importing file.
export function setupLayeredBrowser(persistent = false) {
    beforeAll(async () => {
        await buildHarness();
        if (!persistent) browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
    }, 30_000);
    afterAll(async () => { await browser?.close(); });
}

export async function open(search = "") {
    return mountLayeredTool(await browser.newPage({ viewport: { width: 1080, height: 800 } }), search);
}

export async function mountLayeredTool(page: Page, search: string) {
    page.setDefaultTimeout(4500);
    await page.route("**/*", route => route.request().isNavigationRequest()
        ? route.fulfill({ contentType: "text/html", body: '<!doctype html><div id="root"></div><output id="calls"></output>' })
        : route.abort());
    await page.goto("http://localhost/" + search);
    await page.addStyleTag({ content: styles });
    await page.addScriptTag({ content: script, type: "module" });
    return page;
}

export async function download(page: Page, label: string) {
    const result = page.waitForEvent("download");
    await page.getByRole("button", { name: label }).click();
    const file = await result;
    const data = await Bun.file(await file.path()).bytes();
    await file.delete();
    return data;
}
