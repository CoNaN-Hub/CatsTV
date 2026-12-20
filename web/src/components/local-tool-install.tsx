import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "antd";
import { type ReactNode, useEffect } from "react";

import { getToolPack, setToolPackInstallation, type ToolPackID } from "@/services/api/local-creation";

const titles = {
    cutout: "BiRefNet 抠图",
    layers: "主体分层和背景修复",
    upscale: "Real-ESRGAN 超分",
    whisper: "Whisper 字幕",
    draft: "剪映草稿",
} satisfies Record<ToolPackID, string>;

function size(value: number) {
    return Math.ceil(value / 1_000_000) + " MB";
}

// Monitoring is scoped to the visible tool. Closing it never cancels the user's download.
export function LocalToolInstall({ id, disabled, children }: { id: ToolPackID; disabled?: boolean; children?: ReactNode }) {
    const client = useQueryClient();
    const queryKey = ["tool-pack", id];
    const query = useQuery({
        queryKey,
        queryFn: ({ signal }) => getToolPack(id, signal),
        retry: 1,
        refetchInterval: ({ state }) => ["installing", "busy"].includes(state.data?.state ?? "") ? 850 : false,
    });
    const change = useMutation({
        mutationFn: (action: "install" | "cancel") => setToolPackInstallation(id, action),
        retry: false,
        onSuccess: (status) => client.setQueryData(["tool-pack", status.id], status),
        onError: () => void query.refetch(),
    });
    const status = query.data;
    const state = status?.state;
    useEffect(() => {
        if (state !== "ready") return;
        if (id === "whisper") void client.invalidateQueries({ queryKey: ["local-transcription-tools"] });
        else if (id !== "draft") void client.invalidateQueries({ queryKey: ["local-image-tools"] });
    }, [client, id, state]);

    if (state === "ready") return children ?? <small role="status">{titles[id]}已就绪</small>;
    if (query.isError) return <span role="alert">
        无法检测{titles[id]}组件。
        <Button type="link" size="small" onClick={() => void query.refetch()}>重新检测</Button>
    </span>;
    if (!status) return <small role="status">正在检测{titles[id]}组件…</small>;
    const installing = state === "installing";
    const bytes = status.total > 0 ? (installing ? size(status.received) + " / " : "约 ") + size(status.total) : "";
    return <span className="inline-flex max-w-full flex-wrap items-center gap-1 text-xs" role="status">
        {status.detail && <span>{status.detail}</span>}
        {installing && <span>{status.stage} {bytes}</span>}
        {state !== "unsupported" && state !== "busy" && <Button size="small" disabled={disabled || change.isPending}
            onClick={() => change.mutate(installing ? "cancel" : "install")}>
            {installing ? "取消安装" : (state === "failed" ? "重试安装" : "一键安装") + titles[id] + (bytes ? " · " + bytes : "")}
        </Button>}
        {change.isError && !installing && <span role="alert">安装请求未确认，请重试。</span>}
    </span>;
}
