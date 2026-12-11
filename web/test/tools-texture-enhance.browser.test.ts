import { expect, test } from "bun:test";
import { chromium } from "playwright";

test("texture presets repaint the before/after surface and original-size export survives the UI", async () => {
    const build = await Bun.build({
        entrypoints: [import.meta.dir + "/fixtures/tools-texture-enhance-harness.tsx"],
        target: "browser",
        define: { "import.meta.env": "{}", "import.meta.glob": "globalThis.toolTestGlob", "process.env.NODE_ENV": '"production"' },
        plugins: [{ name: "source-alias", setup(builder) {
            builder.onResolve({ filter: /^@\// }, (args) => ({ path: Bun.resolveSync("../src/" + args.path.slice(2), import.meta.dir) }));
        } }],
    });
    const entry = build.outputs.find((output) => output.kind === "entry-point" && output.path.endsWith(".js"));
    expect(entry).toBeDefined();
    const script = await entry!.text();
    const server = Bun.serve({
        port: 0,
        fetch(request) {
            const { pathname } = new URL(request.url);
            if (pathname === "/harness.js") return new Response(script, { headers: { "Content-Type": "text/javascript" } });
            if (pathname === "/sample.svg") return new Response(
                '<svg xmlns="http://www.w3.org/2000/svg" width="128" height="72"><rect width="128" height="72" fill="#63636b"/><rect x="64" width="64" height="72" fill="#a7adb1"/></svg>',
                { headers: { "Content-Type": "image/svg+xml" } },
            );
            return new Response('<div id="root"></div><script>globalThis.toolTestGlob = () => ({});</script><script type="module" src="/harness.js"></script>',
                { headers: { "Content-Type": "text/html" } });
        },
    });
    try {
        const browser = await chromium.launch({ headless: true });
        try {
            const page = await browser.newPage();
            await page.goto(server.url.toString());
            const picture = page.getByRole("img", { name: "处理后预览" });
            await picture.waitFor();
            await page.waitForFunction(() => document.querySelector("canvas")?.width === 128);
            const before = await picture.evaluate((canvas) => (canvas as HTMLCanvasElement).toDataURL());
            await page.getByRole("button", { name: "浓郁", exact: true }).click();
            await page.waitForFunction((original) => document.querySelector("canvas")?.toDataURL() !== original, before);
            await page.getByRole("button", { name: "滑动对比", exact: true }).click();
            await page.getByRole("slider", { name: "原图与处理后分界", exact: true }).fill("25");
            expect(await page.getByRole("slider", { name: "原图与处理后分界", exact: true }).inputValue()).toBe("25");
            await page.getByRole("button", { name: "开始处理", exact: true }).click();
            await page.getByText("样本-质感增强.png 128×72", { exact: true }).waitFor();
            expect(await page.getByRole("button", { name: "下载测试结果" }).isVisible()).toBeTrue();
        } finally { await browser.close(); }
    } finally { server.stop(true); }
}, 20_000);
