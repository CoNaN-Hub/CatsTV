import { useState } from "react";
import { createRoot } from "react-dom/client";
import { CanvasAudioPlayer } from "@/components/canvas/canvas-audio-player";
import { CanvasNodeActionContext } from "@/components/canvas/canvas-node-action-context";
import { CanvasNodeGraphContext } from "@/components/canvas/canvas-node-graph-context";
import { SequenceNodeContent } from "@/components/canvas/nodes/sequence-node";
import { encodeAudioBufferToWav } from "@/lib/canvas/extract-video-audio";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

const sampleRate = 12000;
const samples = Float32Array.from({ length: 53 * sampleRate }, (_, i) => {
    const amplitude = [0, 0.81, 0.0625, 0.81, 0.0625, 0][Math.floor(i / sampleRate / 2)] ?? 0.125;
    return amplitude * Math.sin((2 * Math.PI * 300 * i) / sampleRate);
});
const wav = encodeAudioBufferToWav({ length: samples.length, numberOfChannels: 1, sampleRate, getChannelData: () => samples });
const url = URL.createObjectURL(wav);
const box = { position: { x: 0, y: 0 }, width: 530, height: 180 };
const audio: CanvasNodeData = { ...box, type: CanvasNodeType.Audio, id: "audio", title: "合成音频", metadata: { content: url, durationMs: 53000, mimeType: wav.type, bytes: wav.size } };
const image: CanvasNodeData = { ...box, type: CanvasNodeType.Image, id: "a", title: "画面", metadata: { content: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=" } };
const graph = { getUpstreamNodes: () => [image, { ...image, id: "b" }, audio], setClip: () => {} };

function Harness() {
    const [node, setNode] = useState<CanvasNodeData>({ ...box, type: CanvasNodeType.Sequence, id: "sequence", title: "序列" });
    return (
        <CanvasNodeActionContext.Provider value={{ updateMetadata: (_, patch) => setNode((n) => ({ ...n, metadata: { ...n.metadata, ...patch } })) }}>
            <CanvasNodeGraphContext.Provider value={graph}>
                <section style={{ width: 530, height: 180 }}>
                    <CanvasAudioPlayer node={audio} />
                </section>
                <section style={{ width: 740, height: 140 }}>
                    <SequenceNodeContent node={node} />
                </section>
            </CanvasNodeGraphContext.Provider>
        </CanvasNodeActionContext.Provider>
    );
}

createRoot(document.getElementById("root")!).render(<Harness />);
