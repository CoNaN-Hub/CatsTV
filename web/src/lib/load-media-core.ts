import type { FFmpeg } from "@ffmpeg/ffmpeg";

// The development server and alternate builds serve the uncompressed WASM.
// A temporary URL keeps the packaged worker independent of custom URL schemes.
export async function loadMediaCore(ffmpeg: FFmpeg, coreURL: string, wasmURL: string, signal?: AbortSignal) {
    if (!wasmURL.endsWith(".gzip")) return ffmpeg.load({ coreURL, wasmURL });
    const response = await fetch(wasmURL, { signal });
    if (!response.ok) throw new Error("无法读取本机媒体组件");
    const data = response.body && typeof DecompressionStream === "function"
        ? await new Response(response.body.pipeThrough(new DecompressionStream("gzip"))).blob()
        : new Uint8Array((await import("fflate")).gunzipSync(new Uint8Array(await response.arrayBuffer())));
    signal?.throwIfAborted();
    const url = URL.createObjectURL(new Blob([data], { type: "application/wasm" }));
    try {
        return await ffmpeg.load({ coreURL, wasmURL: url });
    } finally {
        URL.revokeObjectURL(url);
    }
}
