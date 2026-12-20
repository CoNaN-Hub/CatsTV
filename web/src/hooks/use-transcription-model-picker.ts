import { useEffect, useRef, useState, type ComponentProps } from "react";
import { useQuery } from "@tanstack/react-query";

import type { CanvasCatalogModelPicker } from "@/components/canvas/canvas-catalog-model-picker";
import { CatsTVConnectionChangedError } from "@/services/api/catstv-connection";
import { getLocalTranscriptionTools } from "@/services/api/local-creation";
import { getTranscriptionModels, type TimelineTranscriptionCreateRequest } from "@/services/api/timeline-tasks";

const defaultModel = "large-v3-turbo";
const cloudPrefix = "cloud:";
const localOptions = [
    { value: defaultModel, label: "Whisper large-v3-turbo", provider: "local" },
    { value: "base", label: "Whisper base", provider: "local" },
    { value: "small", label: "Whisper small", provider: "local" },
];

export function useTranscriptionModelPicker() {
    const local = useQuery({
        queryKey: ["local-transcription-tools"],
        queryFn: ({ signal }) => getLocalTranscriptionTools(signal),
        staleTime: 30_000,
        retry: false,
    });
    const [selection, setSelection] = useState(defaultModel);
    const [models, setModels] = useState<Awaited<ReturnType<typeof getTranscriptionModels>>>([]);
    const [loading, setLoading] = useState(false);
    const [status, setStatus] = useState<{ message: string; error: boolean }>();
    const request = useRef<AbortController | null>(null);

    useEffect(() => () => request.current?.abort(), []);

    const refresh = async () => {
        if (request.current) return;
        void local.refetch();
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

    const configured = localOptions.filter(item => local.data?.configured?.includes(item.value));
    const cloud = selection.startsWith(cloudPrefix) && models.some(item => cloudPrefix + item.id === selection);
    // A missing local service must never opt the user into metered cloud transcription.
    const value = cloud || configured.some(item => item.value === selection) ? selection : configured[0]?.value;
    const modelRequest: Pick<TimelineTranscriptionCreateRequest, "model" | "localModel"> = !value ? {} : cloud
        ? { model: value.slice(cloudPrefix.length) }
        : { localModel: value === "small" || value === "base" ? value : defaultModel };
    const unavailable = value ? "" : local.isFetching ? "正在检查本机转写配置…" :
        models.length ? "请选择云端转写模型，确认后才会上传音频。" :
        local.isError ? "无法读取本机转写配置，请刷新模型。" :
        "可一键安装本机转写组件，或读取云端模型。";
    const picker: ComponentProps<typeof CanvasCatalogModelPicker> = {
        label: "转写模型",
        capability: "audio",
        preferenceKey: "transcription",
        value,
        placeholder: unavailable && !models.length ? "暂无转写模型" : "选择转写模型",
        onChange: setSelection,
        options: [
            ...configured,
            ...models.map(({ id, displayName }) => ({ value: `${cloudPrefix}${id}`, label: displayName || id, provider: "catstv" })),
        ],
    };
    return { picker, modelRequest, loading, status, refresh, unavailable, offerInstall: !!local.data && !local.data.configured.includes(defaultModel) };
}
