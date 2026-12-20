import { rankVisualModels } from "@/services/tool-generation/visual-routing";
import { useToolModels } from "@/services/tool-generation/tool-channels";
import { Button } from "antd";
import { useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { useEffectiveToolConfig } from "@/services/tool-generation/model-policy";
import { atelierModelOptions } from "@/services/tool-generation/bridge";
import { getAtelierInputFile } from "../atelier/transfer";
import type { ToolSource } from "../tools-ai-contract";

export function useLayeredModel(mode: "text" | "image", withReference: boolean, fixedSelection?: string) {
    const config = useEffectiveToolConfig();
    const [choice, setSelected] = useState("");
    const selected = fixedSelection ?? choice;
    const channels = useToolModels(mode, withReference ? 1 : 0);
    const apiModels = useMemo(() => atelierModelOptions(config, mode).filter(item =>
        !withReference || item.supportsImageReference === true), [config, mode, withReference]);
    const all = [...apiModels, ...channels.models];
    const models = mode === "image" ? rankVisualModels(all, "redraw", withReference ? 1 : 0) : all;
    const model = selected ? models.find(item => item.id === selected) : channels.loading ? undefined :
        (mode === "text" ? models.find(item => item.preferred) : undefined) ?? models[0];
    const label = mode === "text" ? (withReference ? "识图规划" : "规划") : (withReference ? "改图" : "绘制");
    return {
        model,
        picker: {
            value: model?.id,
            options: models.map((item) => ({ value: item.id, label: item.label })),
            onChange: setSelected,
            loading: channels.loading && !model,
            placeholder: selected && !model && !channels.loading ? "原模型不可用，请重新选择" : channels.loading ? "正在检测模型…" : `暂无可用的${label}模型`,
        },
    };
}

export function useBlobPreview(blob?: Blob) {
    const [url, setUrl] = useState("");
    useEffect(() => {
        if (!blob) { setUrl(""); return; }
        const preview = URL.createObjectURL(blob);
        setUrl(preview);
        return () => URL.revokeObjectURL(preview);
    }, [blob]);
    return url;
}

export function FileButton({ label, accept, disabled, primary, onFile }: {
    label: string;
    accept: string;
    disabled?: boolean;
    primary?: boolean;
    onFile: (file: File) => void;
}) {
    const input = useRef<HTMLInputElement>(null);
    return <>
        <input ref={input} type="file" accept={accept} hidden onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (file) onFile(file);
        }} />
        <Button type={primary ? "primary" : "default"} disabled={disabled} onClick={() => input.current?.click()}>{label}</Button>
    </>;
}

export function LayeredPreview({ image, alt, empty, children }: {
    image?: Blob; alt: string; empty: string; children?: ReactNode;
}) {
    const url = useBlobPreview(image);
    return <div className="atelier-native-preview">
        {url ? <img src={url} alt={alt} /> : <p>{empty}</p>}
        {children}
    </div>;
}

export function useLayeredToolOperation() {
    const active = useRef<AbortController | undefined>(undefined);
    const mounted = useRef(true);
    const [message, setMessage] = useState("");
    const [error, setError] = useState("");
    const [busy, setBusy] = useState(false);
    useEffect(() => {
        mounted.current = true;
        return () => { mounted.current = false; active.current?.abort(); };
    }, []);
    async function run(label: string, action: (signal: AbortSignal) => Promise<string | void>) {
        if (active.current) return;
        const controller = new AbortController();
        active.current = controller;
        setBusy(true);
        setError("");
        setMessage(label);
        try {
            const result = await action(controller.signal);
            if (mounted.current) setMessage(result || "");
        } catch (cause) {
            if (!mounted.current) return;
            setMessage("");
            if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "操作未完成。");
        } finally {
            active.current = undefined;
            if (mounted.current) setBusy(false);
        }
    }
    function clearFeedback() {
        setError("");
        setMessage("");
    }
    return { busy, error, message, setError, clearFeedback, run, cancel: () => active.current?.abort() };
}

export function useInitialLayeredImage(
    source: ToolSource | undefined,
    load: (file: File, signal: AbortSignal, source: ToolSource) => void | Promise<unknown>,
    setError: (message: string) => void,
) {
    const controller = useRef<AbortController | undefined>(undefined);
    const overridden = useRef(false);
    const handlers = useRef({ load, setError });
    useEffect(() => { handlers.current = { load, setError }; }, [load, setError]);
    useEffect(() => {
        if (!source || source.kind !== "image" || overridden.current) return;
        const pending = new AbortController();
        controller.current = pending;
        void getAtelierInputFile(source, pending.signal).then((file) => {
            pending.signal.throwIfAborted();
            return handlers.current.load(file, pending.signal, source);
        }).catch((error: unknown) => {
            if (!pending.signal.aborted) handlers.current.setError(error instanceof Error ? error.message : "无法读取画布原图。");
        });
        return () => {
            pending.abort();
            if (controller.current === pending) controller.current = undefined;
        };
    }, [source]);

    return () => {
        overridden.current = true;
        controller.current?.abort();
    };
}
