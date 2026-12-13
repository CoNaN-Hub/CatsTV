import { useEffect, useState } from "react";

export const FRAME_COUNT = 14;

export function useVideoFilmstrip(videoUrl: string, durationMs = 0) {
    const [measuredMs, setMeasuredMs] = useState(0);
    const [frames, setFrames] = useState<string[]>([]);
    const [frameStatus, setFrameStatus] = useState<"loading" | "ready" | "unavailable">("loading");
    useEffect(() => {
        setFrames([]);
        setMeasuredMs(0);
        setFrameStatus(videoUrl ? "loading" : "unavailable");
        if (!videoUrl || typeof document === "undefined") return;
        let cancelled = false;
        const source = document.createElement("video");
        source.muted = true;
        source.playsInline = true;
        source.preload = "auto";
        source.src = videoUrl;
        const capture = async () => {
            await waitForMediaEvent(source, "loadedmetadata");
            if (cancelled) return;
            const seconds = Number.isFinite(source.duration) && source.duration > 0 ? source.duration : durationMs / 1000;
            if (seconds > 0) setMeasuredMs(Math.round(seconds * 1000));
            const canvas = document.createElement("canvas");
            canvas.width = Math.max(1, Math.min(256, Math.round((82 * source.videoWidth) / Math.max(1, source.videoHeight))));
            canvas.height = 82;
            const context = canvas.getContext("2d");
            if (!context || !seconds) {
                setFrameStatus("unavailable");
                return;
            }
            const captured: string[] = [];
            for (let index = 0; index < FRAME_COUNT && !cancelled; index += 1) {
                source.currentTime = Math.min(Math.max(0, seconds - 0.04), (seconds * (index + 0.5)) / FRAME_COUNT);
                await waitForMediaEvent(source, "seeked");
                if (cancelled) return;
                context.drawImage(source, 0, 0, canvas.width, canvas.height);
                captured.push(canvas.toDataURL("image/jpeg", 0.72));
                setFrames([...captured]);
                setFrameStatus("ready");
            }
        };
        void capture().catch(() => {
            if (!cancelled) setFrameStatus("unavailable");
        });
        return () => {
            cancelled = true;
            source.removeAttribute("src");
            source.load();
        };
    }, [durationMs, videoUrl]);

    return { frames, frameStatus, measuredMs };
}

function waitForMediaEvent(element: HTMLMediaElement, eventName: "loadedmetadata" | "seeked") {
    if (eventName === "loadedmetadata" && element.readyState >= 1) return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
        const onReady = () => {
            cleanup();
            resolve();
        };
        const onError = () => {
            cleanup();
            reject(new Error("视频帧读取失败"));
        };
        const cleanup = () => {
            element.removeEventListener(eventName, onReady);
            element.removeEventListener("error", onError);
        };
        element.addEventListener(eventName, onReady, { once: true });
        element.addEventListener("error", onError, { once: true });
    });
}
