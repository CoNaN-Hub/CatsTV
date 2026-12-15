import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";

import { framesAtInterval } from "@/pages/tools/video-frame-selection";

test("range sampling merges marks, keeps their order and refuses oversized batches", () => {
    expect(framesAtInterval(0, 1000, 500, 1500, [500, 1250])).toEqual({ times: [0, 500, 1000, 1250] });
    expect(framesAtInterval(200, 100, 500, 1500, [])).toHaveProperty("error");
    expect(framesAtInterval(0, 5000, 50, 5500, [])).toHaveProperty("error");
});

test.skipIf(spawnSync("ffmpeg", ["-version"]).status !== 0)("marking first and last on the video timeline exports their actual frames", async () => {
    const dir = mkdtempSync(join(tmpdir(), "catstv-tools-frame-"));
    try {
        const clip = join(dir, "fixture.webm");
        const ffmpeg = spawnSync("ffmpeg", [
            "-f", "lavfi", "-i", "color=red:size=64x48:rate=12:duration=1",
            "-f", "lavfi", "-i", "color=blue:size=64x48:rate=12:duration=1",
            "-filter_complex", "[0:v][1:v]concat=n=2:v=1:a=0[out]", "-map", "[out]", "-c:v", "libvpx", clip,
        ], { encoding: "utf8" });
        if (ffmpeg.status !== 0) throw new Error(ffmpeg.stderr);
        const build = await Bun.build({
            entrypoints: [import.meta.dir + "/fixtures/tools-video-frames-harness.tsx"],
            target: "browser",
            external: ["@ffmpeg/core?url", "@ffmpeg/core/wasm?url"],
            define: { "import.meta.env": "{}", "process.env.NODE_ENV": '"production"' },
            plugins: [{ name: "source-alias", setup(builder) {
                builder.onResolve({ filter: /^@\// }, (args) => ({ path: Bun.resolveSync("../src/" + args.path.slice(2), import.meta.dir) }));
            } }],
        });
        const script = await build.outputs[0].text();
        const server = Bun.serve({ port: 0, fetch(request) {
            const path = new URL(request.url).pathname;
            if (path === "/harness.js") return new Response(script, { headers: { "Content-Type": "text/javascript" } });
            if (path === "/fixture.webm") return new Response(Bun.file(clip), { headers: { "Content-Type": "video/webm" } });
            return new Response('<div id="root"></div><script type="module" src="/harness.js"></script>', { headers: { "Content-Type": "text/html" } });
        } });
        try {
            const browser = await chromium.launch({ headless: true });
            try {
                const page = await browser.newPage();
                page.setDefaultTimeout(8500);
                await page.goto(server.url.toString());
                await page.getByRole("button", { name: "添加首帧" }).click();
                await page.getByRole("button", { name: "添加尾帧" }).click();
                await page.getByRole("button", { name: "截取 2 帧" }).click();
                const images = page.getByRole("img", { name: /镜头-取帧-/ });
                await images.nth(1).waitFor();
                const pixels = await images.evaluateAll((items) => Promise.all(items.map(async (item) => {
                    const image = item as HTMLImageElement;
                    await image.decode();
                    const canvas = document.createElement("canvas");
                    canvas.width = canvas.height = 1;
                    const ctx = canvas.getContext("2d")!;
                    ctx.drawImage(image, 0, 0, 1, 1);
                    return [...ctx.getImageData(0, 0, 1, 1).data.slice(0, 3)];
                })));
                expect(pixels).toHaveLength(2);
                expect(pixels[0][0]).toBeGreaterThan(220);
                expect(pixels[1][2]).toBeGreaterThan(220);
                expect(pixels[0][2]).toBeLessThan(35);
                expect(pixels[1][0]).toBeLessThan(35);
            } finally { await browser.close(); }
        } finally { server.stop(true); }
    } finally { rmSync(dir, { force: true, recursive: true }); }
}, 20_000);
