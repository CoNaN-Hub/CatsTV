import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

test("media downloads use advertised formats and return a file to the isolated workbench", async () => {
    const directory = await mkdtemp(join(tmpdir(), "beeftv-media-test-"));
    const binary = join(directory, "yt-dlp");
    await writeFile(binary, `#!/bin/sh
case "$*" in
    *--version*) printf '%s\n' 'fixture.1' ;;
    *--dump-single-json*) printf '%s\n' '{"title":"测试媒体","duration":2,"formats":[{"format_id":"v720","ext":"mp4","height":720,"vcodec":"h264","acodec":"aac"}]}' ;;
    *) printf '%s' 'recording-bytes' > media.mp4 ;;
esac
`, { mode: 0o755 });
    const temporary = createServer();
    temporary.listen(0, "127.0.0.1");
    await once(temporary, "listening");
    const { port } = temporary.address();
    await new Promise((resolve) => temporary.close(resolve));
    const child = spawn(process.execPath, [fileURLToPath(new URL("./serve-atelier-tools.mjs", import.meta.url)), directory, "http://127.0.0.1:18862", String(port)], {
        env: { ...process.env, BEEFTV_ATELIER_YTDLP: binary }, stdio: ["ignore", "pipe", "pipe"],
    });
    const origin = `http://127.0.0.1:${port}`;
    const endpoint = `${origin}/atelier-tools/local-media`;
    const call = (body, headerOrigin = origin) => fetch(endpoint, { method: "POST", headers: { Origin: headerOrigin, "Content-Type": "application/json" }, body: JSON.stringify(body) });
    try {
        await Promise.race([once(child.stdout, "data"), once(child, "exit").then(([code]) => { throw new Error(`Local tool server exited with ${code}`); })]);
        const requestId = "01111111-1111-1111-1111-111111111111";
        const raw = "分享视频 https://www.bilibili.com/video/BVfixture";
        assert.equal((await call({ operation: "health" }, "http://127.0.0.1:18862")).status, 403);
        assert.equal((await call({ operation: "parse", requestId, raw: "http://127.0.0.1/video.mp4" })).status, 422);
        assert.equal((await (await call({ operation: "health" })).json()).version, "fixture.1");
        assert.deepEqual((await (await call({ operation: "parse", requestId, raw })).json()).formats.map(({ id, quality }) => ({ id, quality })), [{ id: "v720", quality: "720p" }]);
        assert.equal((await call({ operation: "download", requestId, raw, formatId: "unlisted" })).status, 422);
        const result = await call({ operation: "download", requestId, raw, formatId: "v720" });
        assert.equal(result.headers.get("content-type"), "video/mp4");
        assert.equal(await result.text(), "recording-bytes");
    } finally {
        if (child.exitCode === null) { child.kill(); await once(child, "exit"); }
        await rm(directory, { recursive: true, force: true });
    }
});
