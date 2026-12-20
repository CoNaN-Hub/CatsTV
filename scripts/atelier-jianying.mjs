import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const exporter = fileURLToPath(new URL("../backend/internal/imagetools/jianying.py", import.meta.url));
let exporting = false;

export async function serveJianyingDraft(req, res, origin, runtime) {
  const fail = (status, text) =>
    res
      .writeHead(status, { "Content-Type": "text/plain; charset=utf-8" })
      .end(text);
  if (req.method !== "POST" || !origin || req.headers.origin !== origin)
    return fail(403, "来源无效。");
  res.setHeader("Access-Control-Allow-Origin", origin);
  res.setHeader("Cache-Control", "no-store");
  if (!runtime) return fail(503, "剪映草稿工具尚未安装。");
  if (exporting) return fail(429, "另一个序列正在打包。");
  const controller = new AbortController();
  res.once("close", () => {
    if (!res.writableEnded) controller.abort();
  });
  let dir;
  exporting = true;
  try {
    const type = req.headers["content-type"];
    if (!type?.startsWith("multipart/form-data; boundary="))
      return fail(400, "序列包无效。");
    let size = 0;
    const chunks = [];
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 256 * 1024 * 1024)
        return fail(413, "草稿素材合计超过 256 MiB，请拆分序列。");
      chunks.push(chunk);
    }
    const form = await new Response(Buffer.concat(chunks), {
      headers: { "Content-Type": type },
    }).formData();
    const media = form.getAll("media");
    const options = form.get("options");
    if (
      typeof options !== "string" ||
      options.length > 256000 ||
      !media.length ||
      media.length > 128
    )
      return fail(400, "请检查片段数量及素材。");
    dir = await mkdtemp(join(tmpdir(), "catstv-draft-"));
    for (const [i, file] of media.entries()) {
      if (!(file instanceof Blob) || !file.size)
        return fail(400, "序列含有空素材。");
      await writeFile(
        join(dir, "media-" + i),
        new Uint8Array(await file.arrayBuffer()),
      );
    }
    await writeFile(join(dir, "options.json"), options);
    await run(resolve(runtime, "mflux-venv/bin/python"), [exporter], {
      cwd: dir,
      timeout: 120000,
      signal: controller.signal,
      env: {
        PATH: process.env.PATH,
        PYTHONPATH: resolve(runtime, "jianying-libs"),
        PYTHONDONTWRITEBYTECODE: "1",
      },
    });
    const zip = await readFile(join(dir, "draft.zip"));
    res
      .writeHead(200, {
        "Content-Type": "application/zip",
        "Content-Length": zip.length,
      })
      .end(zip);
  } catch {
    if (!res.destroyed)
      fail(422, "未能生成剪映草稿，请检查本机草稿工具、媒体格式和片段时长。");
  } finally {
    exporting = false;
    if (dir) await rm(dir, { recursive: true, force: true });
  }
}
