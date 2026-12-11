import { reconstructDualBackground, type DualBackgroundOptions } from "./tool-dual-background-pixels";

self.onmessage = ({ data }: MessageEvent<{ black: ImageData; white: ImageData; options: DualBackgroundOptions }>) => {
    try {
        reconstructDualBackground(data.black.data, data.white.data, data.black, data.options);
        self.postMessage({ image: data.black }, { transfer: [data.black.data.buffer] });
    } catch (error) {
        self.postMessage({ error: error instanceof Error ? error.message : "黑白图抠图失败。" });
    }
};
