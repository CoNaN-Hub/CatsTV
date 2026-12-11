import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { chmod, mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";

const run = promisify(execFile);
const source = "https://github.com/xinntao/Real-ESRGAN/releases/download/v0.2.5.0/realesrgan-ncnn-vulkan-20220424-macos.zip";
const expectedSha256 = "e0ad05580abfeb25f8d8fb55aaf7bedf552c375b5b4d9bd3c8d59764d2cc333a";
const target = process.argv[2] && resolve(process.argv[2]);
if (process.platform !== "darwin" || !target) {
    throw new Error("Usage on macOS: node scripts/setup-atelier-upscale.mjs <new-directory>");
}
await mkdir(dirname(target), { recursive: true });
const temporary = await mkdtemp(join(dirname(target), ".beeftv-realesrgan-"));
try {
    const zip = join(temporary, "realesrgan.zip");
    const unpacked = join(temporary, "runtime");
    const response = await fetch(source, { signal: AbortSignal.timeout(180_000) });
    if (!response.ok || !response.body) throw new Error("Unable to download the pinned Real-ESRGAN archive.");
    await pipeline(Readable.fromWeb(response.body), createWriteStream(zip, { flags: "wx" }));
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(zip)) hash.update(chunk);
    if (hash.digest("hex") !== expectedSha256) throw new Error("The pinned Real-ESRGAN archive failed its SHA-256 integrity check.");
    await mkdir(unpacked);
    await run("unzip", ["-q", zip, "realesrgan-ncnn-vulkan", "models/*", "README_macos.md", "-d", unpacked]);
    await chmod(join(unpacked, "realesrgan-ncnn-vulkan"), 0o755);
    await rename(unpacked, target);
    process.stdout.write("Real-ESRGAN is installed. Set BEEFTV_ATELIER_REALESRGAN_DIR to " + target + "\n");
} finally {
    await rm(temporary, { recursive: true, force: true });
}
