import type { StreamHandlers } from "@/services/api/agent-assistant";
import { applyActivityPlan, applyProgress, noteActivity, noteLifecycle, planActivity, reasoningActivity } from "./canvas-assistant-activity";
import { assistantLifecycleText } from "./canvas-assistant-copy";
import type { CanvasRun } from "./canvas-assistant-recovery";

/** Each handler belongs to a single send. An old reader must never update a newer turn. */
export function assistantProgressEvents(run: CanvasRun, isCurrent: () => boolean, refresh: () => void, refreshCanvas: () => void): StreamHandlers {
    function textChanged(text: string) {
        if (!isCurrent() || text === run.streamed) return;
        if (text.trim() && text.trim() !== run.streamed.trim() && run.activity) {
            run.activity = { ...run.activity, lastProgressAt: Date.now(), note: undefined };
            noteActivity(run, "正在组织回复", "working");
        }
        run.streamed = text;
        refresh();
    }
    return {
        onDelta: delta => textChanged(run.streamed + delta),
        onText: textChanged,
        onReasoning(segments) {
            if (!isCurrent()) return;
            if (run.activity && segments.at(-1)?.text !== run.reasoning.at(-1)?.text) {
                run.activity = { ...run.activity, lastProgressAt: Date.now() };
            }
            run.reasoning = segments;
            noteActivity(run, reasoningActivity(segments));
            refresh();
        },
        onProgress(progress) {
            if (!isCurrent()) return;
            applyProgress(run, progress, run.goalTeam ? { type: "lifecycle", phase: "business", goalTeam: run.goalTeam } : undefined);
            refresh();
        },
        onPlan(plan) {
            if (!isCurrent()) return;
            run.plan = plan;
            if (run.activity) {
                // A session may already have a plan from a previous turn.
                run.activity = applyActivityPlan(run.activity, plan);
                if (run.activity.plan === plan) noteActivity(run, planActivity(plan), "working");
            }
            refresh();
        },
        onLifecycle(event) {
            if (!isCurrent()) return;
            if (event.phase === "business" && event.stage === "delegating" && event.goalTeam) {
                run.goalTeam = event.goalTeam;
                if (event.toolName === "goal_delivery_bind" || event.toolName === "goal_media_sync") refreshCanvas();
            }
            run.lifecycleNotice = assistantLifecycleText(event);
            noteLifecycle(run, event);
            refresh();
        },
    };
}
