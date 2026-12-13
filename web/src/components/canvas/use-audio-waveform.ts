import { useEffect, useMemo, useState } from "react";
import { audioEnvelope, type AudioEnvelope } from "@/lib/canvas/audio-peaks";
import { resolveAudioSource, type CanvasAudioSource } from "@/services/canvas-audio-playback";
import type { CanvasNodeData } from "@/types/canvas";

const cache = new Map<string, AudioEnvelope>();
const pending = new Map<string, { controller: AbortController; listeners: Set<(result: AudioEnvelope) => void> }>();
const maxBytes = 32_000_000;

async function decode(source: CanvasAudioSource, signal: AbortSignal) {
    const url = await resolveAudioSource(source);
    if (!url || signal.aborted) return;
    const response = await fetch(url, { signal });
    if (!response.ok || Number(response.headers.get("content-length")) > maxBytes) return;
    const data = await response.arrayBuffer();
    if (signal.aborted || data.byteLength > maxBytes) return;
    const ctx = new OfflineAudioContext(1, 1, 12000);
    const buffer = await ctx.decodeAudioData(data);
    if (signal.aborted || !buffer.length) return;
    // 10 ms buckets preserve short cuts within long clips, capped at 256 KiB per file.
    const count = Math.min(32768, buffer.length, Math.ceil(buffer.duration * 100));
    const envelope = audioEnvelope(
        Array.from({ length: buffer.numberOfChannels }, (_, i) => buffer.getChannelData(i)),
        count,
    );
    return { ...envelope, duration: Math.max(1, Math.round(buffer.duration * 1000)) };
}

// A node, its editor and multiple sequence cuts can all mount for one resource.
function subscribe(key: string, source: CanvasAudioSource, listener: (result: AudioEnvelope) => void) {
    let entry = pending.get(key);
    if (!entry) {
        const controller = new AbortController();
        const listeners = new Set<(result: AudioEnvelope) => void>();
        entry = { controller, listeners };
        pending.set(key, entry);
        void decode(source, controller.signal)
            .then((result) => {
                if (controller.signal.aborted || !result) return;
                if (key.length < 4096) {
                    if (cache.size >= 64) cache.delete(cache.keys().next().value!);
                    cache.set(key, result);
                }
                listeners.forEach((callback) => callback(result));
            })
            .catch(() => {
                // MediaElement playback still works when Web Audio cannot decode the file.
            })
            .finally(() => {
                if (pending.get(key) === entry) pending.delete(key);
            });
    }
    entry.listeners.add(listener);
    return () => {
        entry.listeners.delete(listener);
        if (!entry.listeners.size && pending.get(key) === entry) {
            pending.delete(key);
            entry.controller.abort();
        }
    };
}

export function useAudioWaveform(node: CanvasNodeData) {
    const m = node.metadata;
    const source = useMemo(() => ({ nodeId: node.id, content: m?.content || "", storageKey: m?.storageKey, mimeType: m?.mimeType, durationMs: m?.durationMs }), [node.id, m?.content, m?.storageKey, m?.mimeType, m?.durationMs]);
    const key = source.storageKey || source.content;
    const [result, setResult] = useState<{ key: string; data: AudioEnvelope }>();
    const decoded = result?.key === key ? result.data : cache.get(key);
    useEffect(() => {
        if (decoded || !key || typeof OfflineAudioContext === "undefined" || (source.durationMs || 0) > 900000 || (m?.bytes || 0) > maxBytes) return;
        const cached = cache.get(key);
        if (cached) {
            setResult({ key, data: cached });
            return;
        }
        return subscribe(key, source, (data) => setResult({ key, data }));
    }, [decoded, key, source, m?.bytes]);
    return { source, decoded };
}
