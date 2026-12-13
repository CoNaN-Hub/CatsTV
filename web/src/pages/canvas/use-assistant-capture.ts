import { App } from "antd";
import { useLayoutEffect, useRef, useState } from "react";
import { captureAssistantScreen, screenRecordingFormat } from "./assistant-screen-capture";

type Capture = { controller: AbortController; stop?: () => void };

export function useAssistantCapture(onFiles: ((files: File[]) => void) | undefined, disabled: boolean) {
    const { message } = App.useApp();
    const current = useRef<Capture | null>(null);
    const [phase, setPhase] = useState<"idle" | "pending" | "recording">("idle");
    const enabled = !!onFiles && !disabled;
    const supported = typeof navigator !== "undefined" && typeof navigator.mediaDevices?.getDisplayMedia === "function";
    const recordingSupported = supported && !!screenRecordingFormat();

    useLayoutEffect(() => {
        if (!enabled) setPhase("idle");
        return () => {
            current.current?.controller.abort();
            current.current = null;
        };
    }, [enabled]);

    async function capture(video: boolean) {
        if (disabled || !onFiles || current.current) return;
        if (!(video ? recordingSupported : supported)) {
            void message.warning(video ? "当前浏览器不支持录屏" : "当前浏览器不支持截图");
            return;
        }
        const active: Capture = { controller: new AbortController() };
        current.current = active;
        setPhase("pending");
        try {
            const file = await captureAssistantScreen({
                signal: active.controller.signal,
                onRecording: video ? stop => {
                    active.stop = stop;
                    setPhase("recording");
                } : undefined,
                onLimit: reason => { void message.info(reason); },
            });
            if (current.current === active) onFiles([file]);
        } catch (error) {
            if (current.current !== active) return;
            if (error instanceof DOMException) {
                if (error.name === "AbortError") return;
                if (error.name === "NotAllowedError") {
                    void message.info("未共享屏幕，已取消采集");
                    return;
                }
                void message.error("无法获取共享画面，请检查浏览器或系统的屏幕录制权限");
            } else {
                void message.error(error instanceof Error ? error.message : "无法获取共享画面，请重试");
            }
        } finally {
            if (current.current === active) {
                current.current = null;
                setPhase("idle");
            }
        }
    }

    return {
        screenshot: () => { void capture(false); },
        startRecording: () => { void capture(true); },
        stopRecording: () => {
            if (!current.current?.stop) return;
            current.current.stop();
            setPhase("pending");
        },
        recording: phase === "recording",
        busy: phase !== "idle",
        supported,
        recordingSupported,
    };
}
