import { createClientId } from "@/lib/client-id";
import type { alignedPlane, ArtworkSource } from "./artwork-layers";
import { normalizeGeneratedCharacterLayer } from "./character-layers";
import type { RasterLayer } from "./psd-project";

export function completionPrompt(name: string, detail: string) {
    return [
        "目标为" + name + "。仅输出补全后的单个完整目标，去掉遮挡物和背景。",
        detail.trim(),
        "保持可见部分原有颜色、材质、角度、透视与位置。沿可见轮廓和结构延伸，补齐被遮挡的细节，细线必须连续，镂空处保持镂空。",
        "目标以外的全部区域（包括内部空隙）一律填充均匀纯绿色 #00ff00，不要阴影、渐变、文字、棋盘格或边框。不要缩放或重新居中。",
    ].filter(Boolean).join("\n");
}

export async function completedLayer(source: ArtworkSource, frame: Awaited<ReturnType<typeof alignedPlane>>,
    name: string): Promise<RasterLayer> {
    const { width, height } = source;
    const pixels = frame.context.getImageData(0, 0, width, height);
    const { data } = pixels;
    let clear = 0, solid = 0, green = 0, greenEdges = 0;
    for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3] < 24) clear++;
        if (data[i + 3] > 64) {
            solid++;
            if (data[i + 1] > 210 && data[i] < 45 && data[i + 2] < 45) {
                green++;
                const x = (i / 4) % width, y = Math.floor(i / 4 / width);
                if (x < width * 0.1) greenEdges |= 1;
                if (x >= width * 0.9) greenEdges |= 2;
                if (y < height * 0.1) greenEdges |= 4;
                if (y >= height * 0.9) greenEdges |= 8;
            }
        }
    }
    if (!solid) throw Error("补全结果为空，未加入图层。");
    // A thin transparent border may surround a full green-screen render.
    const greenScreen = greenEdges === 15 && green > solid * 0.5;
    const alpha = !greenScreen && clear >= width * height * 0.01;
    if (!alpha && green < width * height * 0.01) throw Error("补全结果没有透明区域或可分离的纯绿背景，未加入图层。");
    // A resized green-screen frame already mixes narrow lines with the screen.
    const input = frame.size[0] > width && frame.size[1] > height ? frame.blob : pixels;
    const result = await normalizeGeneratedCharacterLayer(input, width, height, alpha ? "alpha" : "green", greenScreen);
    return { id: createClientId(), name, visible: true, opacity: 1, ...result };
}
