import { useEffect, useRef, useState, type ComponentProps } from "react";

import type { CanvasCatalogModelPicker } from "@/components/canvas/canvas-catalog-model-picker";
import { CatsTVConnectionChangedError } from "@/services/api/catstv-connection";
import { getTranscriptionModels, type TimelineTranscriptionCreateRequest } from "@/services/api/timeline-tasks";

const defaultModel = "base";
const cloudPrefix = "cloud:";
const localOptions = [
    { value: defaultModel, label: "Whisper base", provider: "local" },
    { value: "small", label: "Whisper small", provider: "local" },
];

export function useTranscriptionModelPicker() {
    const [selection, setSelection] = useState(defaultModel);
    const [models, setModels] = useState<Awaited<ReturnType<typeof getTranscriptionModels>>>([]);
    const [loading, setLoading] = useState(false);
    const [status, setStatus] = useState<{ message: string; error: boolean }>();
    const request = useRef<AbortController | null>(null);

    useEffect(() => () => request.current?.abort(), []);

    const refresh = async () => {
        if (request.current) return;
        const controller = new AbortController();
        request.current = controller;
        setLoading(true);
        setStatus(undefined);
        try {
            const available = await getTranscriptionModels({ signal: controller.signal });
            if (controller.signal.aborted) return;
            setModels(available);
            setSelection(current => !current.startsWith(cloudPrefix) || available.some(({ id }) => `${cloudPrefix}${id}` === current) ? current : defaultModel);
            if (!available.length) setStatus({ message: "当前连接没有可用的云端转写模型。", error: false });
        } catch (error) {
            if (controller.signal.aborted) return;
            setModels([]);
            setSelection(current => current.startsWith(cloudPrefix) ? defaultModel : current);
            if (!(error instanceof CatsTVConnectionChangedError)) {
                setStatus({ message: error instanceof Error ? error.message : "读取转写模型失败。", error: true });
            }
        } finally {
            request.current = null;
            if (!controller.signal.aborted) setLoading(false);
        }
    };

    const modelRequest: Pick<TimelineTranscriptionCreateRequest, "model" | "localModel"> = selection.startsWith(cloudPrefix)
        ? { model: selection.slice(cloudPrefix.length) }
        : { localModel: selection === "small" ? "small" : defaultModel };
    const picker: ComponentProps<typeof CanvasCatalogModelPicker> = {
        label: "转写模型",
        capability: "audio",
        preferenceKey: "transcription",
        value: selection,
        onChange: setSelection,
        options: [
            ...localOptions,
            ...models.map(({ id, displayName }) => ({ value: `${cloudPrefix}${id}`, label: displayName || id, provider: "catstv" })),
        ],
    };
    return { picker, modelRequest, loading, status, refresh };
}
