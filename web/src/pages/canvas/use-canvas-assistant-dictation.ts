import { useEffect, useEffectEvent, useRef, useState, type RefObject } from "react";
import { useSpeechRecognition } from "@/hooks/use-speech-recognition";
import { hasCanvasKeyboardHost } from "@/lib/canvas/canvas-keyboard-scope";

type State = "idle" | "listening" | "transcribing";

function dictationNode(scope: HTMLElement | null, selectedNodeIds: readonly string[], focused: HTMLElement | null) {
    const pointer = focused ?? scope?.querySelector<HTMLElement>("[data-canvas-node-voice-target]:hover");
    if (pointer) return pointer.dataset.canvasNodeVoiceTarget;
    if (selectedNodeIds.length !== 1) return undefined;
    return scope?.querySelector<HTMLElement>(`[data-canvas-node-voice-target="${CSS.escape(selectedNodeIds[0])}"]`)?.dataset.canvasNodeVoiceTarget;
}

export function useCanvasAssistantDictation(scope: RefObject<HTMLElement | null>, enabled: boolean, selectedNodeIds: readonly string[], onTranscript: (text: string, nodeId?: string) => void) {
    const speech = useSpeechRecognition();
    const [state, setState] = useState<State>("idle");
    const [notice, setNotice] = useState("");
    const current = useRef<State>("idle");
    const sequence = useRef(0);
    const activeNodeId = useRef<string | undefined>(undefined);
    const held = useRef(false);
    const holdTimer = useRef<number | undefined>(undefined);
    const limitTimer = useRef<number | undefined>(undefined);
    const setPhase = (phase: State) => { current.current = phase; setState(phase); };
    const clearHold = () => { window.clearTimeout(holdTimer.current); holdTimer.current = undefined; };
    const cancel = () => {
        sequence.current += 1;
        clearHold();
        window.clearTimeout(limitTimer.current);
        held.current = false;
        activeNodeId.current = undefined;
        speech.cancel();
        setPhase("idle");
    };
    const finish = async () => {
        if (current.current !== "listening") return;
        const attempt = sequence.current;
        const nodeId = activeNodeId.current;
        setPhase("transcribing");
        window.clearTimeout(limitTimer.current);
        const text = (await speech.stop()).trim();
        if (attempt !== sequence.current) return;
        activeNodeId.current = undefined;
        setPhase("idle");
        if (text) onTranscript(text, nodeId);
        else setNotice("未识别到语音");
    };
    const start = (nodeId?: string) => {
        if (!enabled || current.current !== "idle") return;
        setNotice("");
        if (!speech.supported) { setNotice("当前浏览器不支持听写"); return; }
        try {
            sequence.current += 1;
            speech.start();
            activeNodeId.current = nodeId;
            setPhase("listening");
            limitTimer.current = window.setTimeout(() => void finish(), 60_000);
        } catch {
            setNotice("无法启动麦克风");
        }
    };
    const finishLatest = useEffectEvent(() => { void finish(); });
    const startLatest = useEffectEvent(start);
    const cancelLatest = useEffectEvent(cancel);
    const getNode = useEffectEvent((focused: HTMLElement | null) => dictationNode(scope.current, selectedNodeIds, focused));
    const showSpeechError = useEffectEvent((message: string) => {
        if (current.current === "idle") return;
        cancel();
        setNotice(message);
    });
    useEffect(() => { if (speech.error) showSpeechError(speech.error.message); }, [speech.error]);
    useEffect(() => {
        if (!enabled) { cancelLatest(); return; }
        const down = (event: KeyboardEvent) => {
            if (event.key === "Escape" && (held.current || current.current !== "idle")) {
                event.stopPropagation();
                event.preventDefault();
                cancelLatest();
                return;
            }
            const editor = scope.current?.matches("[data-media-editor]");
            if (!speech.supported || event.code !== "Space" || event.defaultPrevented || event.isComposing || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || (!editor && hasCanvasKeyboardHost())) return;
            const target = event.target;
            const voiceButton = target instanceof Element
                ? target.closest("[data-canvas-node-starter-action='agent']")?.closest<HTMLElement>("[data-canvas-node-voice-target]") ?? null
                : null;
            if (target instanceof Element && target !== document.body && target !== document.documentElement &&
                (!scope.current?.contains(target) || (!voiceButton && target.closest("input,textarea,select,button,[contenteditable],[role='menu']" + (editor ? "" : ",[data-canvas-keyboard-scope]"))))) return;
            if (voiceButton) event.preventDefault();
            if (event.repeat) return;
            if (current.current !== "idle") return;
            const nodeId = getNode(voiceButton);
            held.current = true;
            holdTimer.current = window.setTimeout(() => {
                holdTimer.current = undefined;
                startLatest(nodeId);
            }, 280);
        };
        const up = (event: KeyboardEvent) => {
            if (event.code !== "Space" || !held.current) return;
            held.current = false;
            clearHold();
            finishLatest();
        };
        const pointer = (event: PointerEvent) => {
            if (held.current && event.target instanceof Element && event.target.closest("[data-canvas-viewport]")) cancelLatest();
        };
        const blur = () => cancelLatest();
        window.addEventListener("keydown", down, true);
        window.addEventListener("keyup", up, true);
        window.addEventListener("pointerdown", pointer, true);
        window.addEventListener("blur", blur);
        return () => {
            sequence.current += 1;
            held.current = false;
            clearHold();
            window.clearTimeout(limitTimer.current);
            speech.cancel();
            window.removeEventListener("keydown", down, true);
            window.removeEventListener("keyup", up, true);
            window.removeEventListener("pointerdown", pointer, true);
            window.removeEventListener("blur", blur);
        };
    }, [enabled, scope, speech.cancel, speech.supported]);

    return { state, notice, preview: state === "idle" ? "" : speech.transcript, supported: speech.supported, cancel, toggle: state === "listening" ? finish : () => start() };
}
