import { expect, test } from "bun:test";

import { getAtelierInputFile } from "@/pages/tools/atelier/transfer";

const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aKTcAAAAASUVORK5CYII=";

test("material titles without an extension use the original format from asset metadata", async () => {
    const url = `data:application/octet-stream;base64,${png}`;
    const source = await getAtelierInputFile({ kind: "image", name: "原件", url, mimeType: "image/png" }, new AbortController().signal);
    expect(source.name).toBe("原件.png");
    expect(source.type).toBe("image/png");
    expect([...new Uint8Array(await source.arrayBuffer()).slice(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
});

test("input handoff fails visibly for a missing original instead of passing an empty file", async () => {
    await expect(getAtelierInputFile({ kind: "image", name: "原件", url: "data:image/png," }, new AbortController().signal))
        .rejects.toThrow("无法读取素材原件");
});
