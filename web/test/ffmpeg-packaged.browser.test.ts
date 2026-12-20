import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { chromium } from "playwright";

test("the released browser media core stays compact and can encode frames offline", async () => {
    const out = mkdtempSync(join(tmpdir(), "catstv-ffmpeg-build-"));
    try {
        execFileSync("node", ["--input-type=module", "-e", `
            import { build, loadConfigFromFile } from "vite";
            const { config } = await loadConfigFromFile({command:"build", mode:"production"});
            await build({configFile:false,publicDir:false,base:"./",plugins:config.plugins.filter(p=>p.name==="catstv-compress-media"),
                define:{ __CATSTV_HEAVY_MEDIA_ENABLED__: "true" }, build:{outDir:process.env.QA_OUT,
                rolldownOptions:{input:"test/fixtures/ffmpeg-packaged.ts",output:{entryFileNames:"main.js"}}}});
        `], {cwd: join(import.meta.dir,".."),env:{ ...process.env, QA_OUT:out }});
        const files = readdirSync(join(out,"assets"));
        const packed = files.filter(f=>f.startsWith("ffmpeg-core-") && !f.endsWith(".js"));
        expect(packed).toHaveLength(1);
        const bytes = readFileSync(join(out,"assets",packed[0]));
        expect(bytes.length).toBeLessThan(11 * 1024 * 1024);
        expect(gunzipSync(bytes).equals(readFileSync(join(import.meta.dir, "../node_modules/@ffmpeg/core/dist/esm/ffmpeg-core.wasm")))).toBe(true);
        const browser = await chromium.launch({headless:true});
        const server = Bun.serve({hostname:"127.0.0.1",port:0,fetch(req) {
            const path = new URL(req.url).pathname;
            if (path === "/nested/") return new Response('<title>starting</title><script type="module" src="./main.js"></script>',{headers:{"Content-Type":"text/html"}});
            if (path==="/nested/main.js" || files.some(file=>path==="/nested/assets/"+file))
                return new Response(Bun.file(join(out,path.slice(8))));
            return new Response(null,{status:404});
        }});
        try {
            for (const native of [true, false]) {
                const page = await browser.newPage();
                if (!native) await page.addInitScript(() => {
                    Object.defineProperty(globalThis, "DecompressionStream", {value:undefined});
                });
                await page.goto(server.url.toString()+"nested/");
                await page.waitForFunction(()=>!["loading","starting"].includes(document.title),null,{timeout:18000});
                expect(await page.title()).toBe("64x32");
                await page.close();
            }
        } finally {
            await browser.close();
            server.stop(true);
        }
    } finally {
        rmSync(out,{recursive:true, force:true});
    }
},35000);
