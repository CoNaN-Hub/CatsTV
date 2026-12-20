import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { readAppGlobalsSource } from "./helpers/app-styles";
import { chromium, type Browser, type Page, type Route } from "playwright";

let browser: Browser;
let page: Page;
let serveFixture: (route: Route) => Promise<void>;

async function viewportPage(deviceScaleFactor = 1) {
    const fixture = await browser.newPage({ viewport: { width: 900, height: 650 }, deviceScaleFactor });
    await fixture.route("https://catstv-viewport.test/**", serveFixture);
    return fixture;
}

beforeAll(async () => {
    const build = await Bun.build({ entrypoints: [import.meta.dir + "/fixtures/canvas-viewport-style-harness.tsx"], target: "browser", format: "esm",
        define: { "import.meta.env": "{}", "process.env.NODE_ENV": '"production"' },
        plugins: [{ name: "alias", setup(builder) { builder.onResolve({ filter: /^@\// }, args => ({ path: Bun.resolveSync("../src/" + args.path.slice(2), import.meta.dir) })); } }],
    });
    if (!build.success) throw new Error(build.logs.join("\n"));
    const script = await build.outputs[0].text();
    const source = readAppGlobalsSource();
    const registration = source.match(/@property --canvas-live-[xy]\s*\{[^}]*\}/g)?.join("\n") ?? "";
    const worldRules = source.match(/^    \.canvas-world-(?:layer|raster-layer)\s*\{[^}]*\}/gm)!.join("\n");
    const executablePath = [process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].find((path): path is string => Boolean(path && existsSync(path)));
    // Keep the dot gradient deterministic across captures on Retina GPUs.
    // The comparison below still requires exact pixels in both render paths.
    browser = await chromium.launch({ headless: true, executablePath, args: ["--disable-gpu-rasterization"] });
    serveFixture = route => {
        const url = new URL(route.request().url());
        return route.fulfill(url.pathname === "/app.js" ? { contentType: "text/javascript", body: script } : { contentType: "text/html", body: `<style>
            ${url.searchParams.has("unregistered") ? "" : registration} ${worldRules}
            html,body,#root{margin:0;height:100%;overflow:hidden} [data-canvas-viewport]{position:relative;height:100%;overflow:hidden}
            [data-canvas-grid-layer]{position:absolute} .canvas-world-layer,.canvas-world-raster-layer{position:absolute}
            .test-node{position:absolute;width:160px;height:90px;background:#282828;border:1px solid #aaa;color:white}
            .test-title{font:12px sans-serif;transform-origin:0 0;transform:scale(var(--canvas-live-inverse-scale))}
            </style><div id="root"></div><script type="module">import {mountViewportStyleHarness} from '/app.js';mountViewportStyleHarness(document.getElementById('root'));</script>` });
    };
    page = await viewportPage();
}, 30_000);
afterAll(async () => { await browser?.close(); });

async function mount(query = "", fixture = page) {
    await fixture.goto("https://catstv-viewport.test/?" + query);
    await fixture.locator('[data-node-id="0"]').waitFor();
}

test("panning does not propagate camera coordinates into every node and SVG descendant", async () => {
    await mount();
    const result = await page.evaluate(() => {
        (window as any).viewportStyle.preview({ x: 123.5, y: -72.25, k: 1 });
        const root = document.querySelector<HTMLElement>("[data-canvas-viewport]")!;
        const node = document.querySelector<HTMLElement>('[data-node-id="0"]')!;
        return { rootX: root.style.getPropertyValue("--canvas-live-x"), rootY: root.style.getPropertyValue("--canvas-live-y"),
            nodeX: getComputedStyle(node).getPropertyValue("--canvas-live-x").trim(),
            pathY: getComputedStyle(node.querySelector("path")!).getPropertyValue("--canvas-live-y").trim() };
    });
    expect(result.rootX).toBe("123.5");
    expect(result.rootY).toBe("-72.25");
    expect(result.nodeX).toBe("0");
    expect(result.pathY).toBe("0");
});

test("first-render CSS, live pan/zoom and committed transforms share the same geometry", async () => {
    for (const unregistered of [false, true]) {
        for (const scale of [0.05, 0.1, 0.5, 1, 2, 8]) {
            await mount(`scale=${scale}${unregistered ? "&unregistered" : ""}`);
            const next = { x: -35.5, y: 20.25, k: scale === 8 ? 4 : scale * 1.2 };
            const geometry = await page.evaluate(({ scale, next }) => {
                const node = document.querySelector<HTMLElement>('[data-node-id="0"]')!;
                const world = document.querySelector<HTMLElement>("[data-canvas-world-layer]")!;
                const read = () => { const { x, y, width, height } = node.getBoundingClientRect(); return { x, y, width, height }; };
                const initial = read();
                // Exercise the CSS transform used before a layout effect has run.
                world.style.removeProperty("transform");
                const css = read();
                (window as any).viewportStyle.preview(next);
                const live = read();
                const inverse = getComputedStyle(node.querySelector(".test-title")!).transform;
                (window as any).viewportStyle.commit(next);
                return { initial, css, live, committed: read(), inverse };
            }, { scale, next });
            for (const rect of [geometry.initial, geometry.css]) {
                expect(rect.x).toBeCloseTo(17.25 + 20 * scale, 3);
                expect(rect.y).toBeCloseTo(-13.5 + 30 * scale, 3);
                expect(rect.width).toBeCloseTo(162 * scale, 3);
            }
            for (const rect of [geometry.live, geometry.committed]) {
                expect(rect.x).toBeCloseTo(next.x + 20 * next.k, 3);
                expect(rect.y).toBeCloseTo(next.y + 30 * next.k, 3);
                expect(rect.width).toBeCloseTo(162 * next.k, 3);
            }
            expect(Number(geometry.inverse.match(/matrix\(([^,]+)/)![1])).toBeCloseTo(1 / next.k, 3);
        }
    }
});

test("registration preserves pixels across themes, DPR, pan/zoom and commit", async () => {
    for (const dpr of [1, 2]) {
        const page = await viewportPage(dpr);
        try {
            for (const theme of ["dark", "light"]) {
                const captures: Buffer[][] = [];
                for (const unregistered of [false, true]) {
                    await mount(`theme=${theme}&scale=0.5${unregistered ? "&unregistered" : ""}`, page);
                    const stages: Buffer[] = [await page.screenshot()];
                    await page.evaluate(() => (window as any).viewportStyle.preview({ x: -72.25, y: 31.5, k: 0.75 }));
                    stages.push(await page.screenshot());
                    await page.evaluate(() => (window as any).viewportStyle.commit({ x: -72.25, y: 31.5, k: 0.75 }));
                    stages.push(await page.screenshot());
                    captures.push(stages);
                }
                for (let stage = 0; stage < 3; stage++) expect(captures[0][stage].equals(captures[1][stage])).toBe(true);
                expect(captures[0][1].equals(captures[0][2])).toBe(true);
            }
        } finally { await page.close(); }
    }
});

test("graphics events stay synchronous and optional overlay/scroll notifications keep their contract", async () => {
    await mount();
    const result = await page.evaluate(() => {
        const root = document.querySelector<HTMLElement>("[data-canvas-viewport]")!;
        const world = document.querySelector<HTMLElement>("[data-canvas-world-layer]")!;
        const graphics: string[] = [];
        let overlays = 0, scrolls = 0;
        root.addEventListener("canvas:graphics-viewport-preview", () => graphics.push(world.style.transform));
        root.addEventListener("canvas:viewport-preview", () => overlays++);
        root.addEventListener("scroll", () => scrolls++);
        (window as any).viewportStyle.preview({ x: 15, y: 25, k: 2 }, false);
        (window as any).viewportStyle.preview({ x: 35, y: -45, k: 2 });
        return { graphics, overlays, scrolls };
    });
    expect(result).toEqual({ graphics: ["translate3d(15px, 25px, 0px) scale(2)", "translate3d(35px, -45px, 0px) scale(2)"], overlays: 1, scrolls: 1 });
});

test("dots are still painted at 20% zoom on normal and Retina screens", async () => {
    for (const dpr of [1, 2]) {
        const page = await viewportPage(dpr);
        try {
            for (const theme of ["dark", "light"]) {
                await mount(`theme=${theme}&scale=0.2&nodes=1`, page);
                // Sample an empty area: CSS radius and opacity can be nonzero even
                // when the rasterized tile misses every pixel in the gradient.
                const png = await page.screenshot({ clip: { x: 300, y: 200, width: 160, height: 160 } });
                const result = await page.evaluate(async data => {
                    const picture = await createImageBitmap(await (await fetch("data:image/png;base64," + data)).blob());
                    const ctx = new OffscreenCanvas(picture.width, picture.height).getContext("2d")!;
                    ctx.drawImage(picture, 0, 0);
                    const pixels = ctx.getImageData(0, 0, picture.width, picture.height).data;
                    const bins = new Uint32Array(256);
                    for (let i = 0; i < pixels.length; i += 4) bins[pixels[i]]++;
                    const base = bins.indexOf(Math.max(...bins));
                    const count = bins.reduce((n, count, tone) => n + (Math.abs(tone - base) >= 7 ? count : 0), 0);
                    return { base, count, width: picture.width };
                }, png.toString("base64"));
                expect(result.width).toBe(160 * dpr);
                expect(result.base).toBe(theme === "dark" ? 14 : 240);
                expect(result.count).toBeGreaterThan(200);
                expect(result.count).toBeLessThan(1500);
            }
        } finally { await page.close(); }
    }
});

test("default dots follow the camera and fade at low zoom", async () => {
    await mount("theme=dark&scale=0.85");
    const result = await page.evaluate(() => {
        const grid = document.querySelector<HTMLElement>("[data-canvas-grid-layer]")!;
        const read = () => {
            const style = getComputedStyle(grid);
            const spacing = Number.parseFloat(style.backgroundSize);
            const [left, top] = style.backgroundPosition.split(" ").map(Number.parseFloat);
            return {
                pitch: spacing, x: left + spacing / 2, y: top + spacing / 2, opacity: Number(style.opacity),
                diameter: Number(style.backgroundImage.match(/rgba\(0, 0, 0, 0\) ([0-9.]+)px\)$/)?.[1]) * 2,
            };
        };
        const viewport = (window as any).viewportStyle;
        const initial = read();
        const panned = { x: 27.25, y: -8.5, k: 0.85 };
        viewport.preview(panned, false);
        const pan = read();
        viewport.preview({ ...panned, k: 0.35 }, false);
        const out = read();
        const wide = { ...panned, k: 1.7 };
        viewport.preview(wide, false);
        const zoom = read();
        viewport.commit(wide);
        return { initial, pan, out, zoom, commit: read() };
    });
    expect(result.initial.pitch).toBeCloseTo(18, 0);
    expect(result.pan.pitch).toBeCloseTo(result.initial.pitch, 4);
    expect((result.pan.x - result.initial.x - 10) / result.pan.pitch).toBeCloseTo(-1, 3);
    expect(result.pan.y - result.initial.y).toBeCloseTo(5, 3);
    expect(result.out.pitch).toBeLessThan(result.pan.pitch);
    expect(result.out.opacity).toBeLessThan(result.pan.opacity);
    expect(result.zoom.pitch).toBeGreaterThan(result.pan.pitch);
    expect(result.pan.diameter).toBeGreaterThan(1.3);
    expect(result.out.diameter).toBeLessThan(result.pan.diameter);
    expect(result.zoom.diameter).toBeLessThanOrEqual(1.65);
    expect(result.commit).toEqual(result.zoom);
});
