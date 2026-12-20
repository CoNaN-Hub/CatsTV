import { expect, test } from "bun:test";
import { sequenceFromInputs } from "../src/lib/canvas/canvas-sequence";
import { CanvasNodeType, type CanvasNodeData } from "../src/types/canvas";
import { exportJianyingDraft } from "../src/services/sequence-draft";

test("native draft export passes only owned ids and cut metadata to the local save dialog", async () => {
    const original = Object.getOwnPropertyDescriptor(globalThis, "window");
    const calls: Array<[string, string[], string]> = [];
    Object.defineProperty(globalThis, "window", { configurable: true, value: { location: { protocol: "wails:", origin: "wails://wails" }, go: { main: { DesktopApp: {
        SaveOwnedJianyingDraft: async (name: string, resources: string[], options: string) => {
            calls.push([name, resources, options]);
            return calls.length === 1;
        },
    } } } } });
    try {
        const sources: CanvasNodeData[] = [CanvasNodeType.Video, CanvasNodeType.Audio].map((type, i) => ({
            type, id: "node-" + i, title: "片段", position: { x: 0, y: 0 }, height: 100, width: 160,
            metadata: { storageKey: "resource:asset-" + i, durationMs: 2000, mimeType: i ? "audio/mpeg" : "video/mp4" },
        }));
        const project = sequenceFromInputs(sources);
        expect(await exportJianyingDraft("短片", project, sources)).toBe("saved");
        expect(calls[0][0]).toBe("短片-剪映草稿.zip");
        expect(calls[0][1]).toEqual(["asset-0", "asset-1"]);
        const options = JSON.parse(calls[0][2]);
        expect(options.formats).toEqual(["mp4", "mp3"]);
        expect(options.tracks.map((track: { audio: boolean }) => track.audio)).toEqual([false, true]);
        expect(await exportJianyingDraft("短片", project, sources)).toBe("cancelled");
        sources[1].metadata!.storageKey = "/not-an-owned-resource.mp3";
        await expect(exportJianyingDraft("短片", project, sources)).rejects.toThrow("本地素材库");
        expect(calls).toHaveLength(2);
    } finally {
        if (original) Object.defineProperty(globalThis, "window", original);
        else Reflect.deleteProperty(globalThis, "window");
    }
});
