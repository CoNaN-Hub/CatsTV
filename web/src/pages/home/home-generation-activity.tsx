import { useQuery } from "@tanstack/react-query";
import { ArrowRight } from "lucide-react";
import { useEffect, useState } from "react";
import { Link } from "react-router";

import { isNativeCanvasCreationActive, nativeCreationStage } from "@/lib/canvas/canvas-node-task-state";
import { canvasWorkspaceProjectId } from "@/lib/canvas/canvas-workspace-project";
import { externalProviderLabel, localCreationModelLabel } from "@/lib/creation-channels";
import { formatGenerationElapsed } from "@/lib/generation-task-display";
import { syncHomeCreation } from "@/services/api/local-creation-history";
import type { CanvasProject } from "@/stores/canvas/use-canvas-store";

type PendingCreation = Omit<NonNullable<CanvasProject["summaryPendingCreations"]>[number], "nodeId">;
type State = PendingCreation["state"] | "unavailable" | "checking";
export type HomeActivity = {
    canvasId: string;
    nodeId: string;
    projectTitle: string;
    canvasTitle?: string;
    run: PendingCreation;
};

// Read all pending hints before the recent-project carousel groups sibling
// canvases. A busy canvas can be older than the project's visible cover.
export function pendingCanvasCreations(projects: readonly CanvasProject[]) {
    const titles = new Map(projects.map(project => [project.id, project.title]));
    const items: HomeActivity[] = [];
    for (const canvas of projects) {
        const seen = new Set<string>();
        const add = (nodeId: string, run?: PendingCreation) => {
            if (!nodeId || !run?.id || seen.has(run.id) || !Object.hasOwn(externalProviderLabel, run.provider)) return;
            if (!isNativeCanvasCreationActive(run) && !run.needsConfirmation && run.state !== "awaiting_confirmation") return;
            seen.add(run.id);
            const projectTitle = titles.get(canvasWorkspaceProjectId(canvas)) || canvas.title;
            items.push({ canvasId: canvas.id, nodeId, projectTitle, canvasTitle: canvas.canvasTitle || canvas.title, run });
        };
        if (canvas.summaryOnly) canvas.summaryPendingCreations?.forEach(run => add(run.nodeId, run));
        else for (const node of canvas.nodes) add(node.id, node.metadata?.nativeCreation);
    }
    return items.sort((a, b) => (b.run.startedAt || 0) - (a.run.startedAt || 0));
}

const englishStage: Record<State, string> = {
    submitting: "Submitting", running: "Waiting for result", pending: "Waiting for result",
    awaiting_confirmation: "Awaiting confirmation", completed: "Completed", failed: "Failed",
    interrupted: "Interrupted", unavailable: "Status unavailable", checking: "Checking status",
};

function statusText(state: State, english: boolean) {
    if (english) return englishStage[state];
    if (state === "unavailable") return "暂时无法读取进度";
    if (state === "checking") return "正在核对状态";
    if (state === "pending" || state === "running") return "等待渠道结果";
    return nativeCreationStage({ state });
}

export function homeCreationPath({ canvasId, nodeId }: HomeActivity) {
    return `/canvas/${encodeURIComponent(canvasId)}?chatResult=${encodeURIComponent(nodeId)}`;
}

export function homeCreationKind({ run }: HomeActivity, english: boolean) {
    const media = english ? { text: "Text", image: "Image", video: "Video", audio: "Audio" }
        : { text: "文本", image: "图片", video: "视频", audio: "音频" };
    return media[run.kind];
}

export function HomeCreationLink({ activity, state, now, english }: {
    activity: HomeActivity; state: State; now: number; english: boolean;
}) {
    const { projectTitle, canvasTitle, run } = activity;
    const model = run.modelLabel || (run.model && localCreationModelLabel(run.model));
    const title = [projectTitle, canvasTitle !== projectTitle && canvasTitle].filter(Boolean).join(" / ");
    const wait = state === "pending" || state === "running" || state === "submitting";
    const elapsed = wait && run.startedAt && run.startedAt > 0 && run.startedAt <= now ? now - run.startedAt : undefined;
    const sync = state === "pending" || state === "completed";
    return <Link to={homeCreationPath(activity)}>
        <span>{title}</span>
        <span>{[externalProviderLabel[run.provider], model, homeCreationKind(activity, english)].filter(Boolean).join(" · ")}</span>
        <span>{statusText(state, english)}{elapsed !== undefined && (english
            ? ` · ${Math.floor(elapsed / 1000)}s elapsed` : ` · 已等 ${formatGenerationElapsed(elapsed)}`)}</span>
        <span>{sync ? (english ? "Open to sync" : "进入画布同步") : (english ? "Open canvas" : "进入画布")}</span>
        <ArrowRight size={14} aria-hidden="true" />
    </Link>;
}

function LiveCreation({ activity, english, visible }: { activity: HomeActivity; english: boolean; visible: boolean }) {
    const { canvasId, run } = activity;
    const query = useQuery({
        queryKey: ["home-local-creation", canvasId, run.id],
        queryFn: ({ signal }) => syncHomeCreation(canvasId, run, signal),
        retry: false,
        // The server can query a waiting CLI receipt. It will not retry
        // failed runs or approve generation from the dashboard.
        refetchInterval: query => query.state.status === "error" || query.state.data === "unavailable" ? 15_000
            : query.state.data === "running" ? 4_000 : query.state.data === "pending" ? 10_000 : false,
    });
    const state = query.isError ? "unavailable" : query.data ?? (run.needsConfirmation ? "checking" : run.state);
    const [now, setNow] = useState(Date.now);
    useEffect(() => {
        if (!visible || !run.startedAt || (state !== "pending" && state !== "running" && state !== "submitting")) return;
        const timer = window.setInterval(() => setNow(Date.now()), 1000);
        return () => window.clearInterval(timer);
    }, [visible, run.startedAt, state]);
    if (!visible) return null;
    return <HomeCreationLink activity={activity} state={state} now={now} english={english} />;
}

export function HomeGenerationActivity({ activity, selected, english }: { activity: HomeActivity[]; selected: string; english: boolean }) {
    const [expanded, setExpanded] = useState(false);
    const first = activity.find(item => item.canvasId === selected) ?? activity[0];
    return <div className="catstv-home-activity" role="group" aria-label={english ? "Generation activity" : "生成进度"}>
        {activity.map(item => <LiveCreation key={`${item.canvasId}:${item.run.id}`}
            activity={item} english={english} visible={expanded || first === item} />)}
        {activity.length > 1 && <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
            {expanded ? (english ? "Show less" : "收起") : (english ? `Show all ${activity.length}` : `查看全部 ${activity.length} 项`)}
        </button>}
    </div>;
}
