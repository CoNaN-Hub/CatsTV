import { expect, test } from "bun:test";
import { applyHistoryActiveTurn, createCanvasRun, findRecoveredAssistantTurn } from "../src/pages/canvas/canvas-assistant-recovery";
import type { AssistantHistory, AssistantTurn } from "../src/services/api/agent-assistant";

const turn = (id: string): AssistantTurn => ({ turnId: id, userText: "创建一次", selectedNodeIds: ["a"], reply: "完成", toolCalls: [], change: null, proposals: [], error: null, cancelled: false, createdAt: "2026-09-30" });
const pending = { sessionId: "s1", knownTurnIds: ["old"], text: "创建一次", selectedNodeIds: ["a"] };
const history = (turns: AssistantTurn[], sessionId = "s1"): AssistantHistory => ({ sessionId, turns });

test("lost turn_end settles from one new durable receipt, not an old identical message", () => {
    expect(findRecoveredAssistantTurn(pending, history([turn("old")]))).toBeUndefined();
    expect(findRecoveredAssistantTurn(pending, history([turn("old"), turn("new")]))?.turnId).toBe("new");
});
test("another session, different selection, and ambiguous new turns cannot hide uncertainty", () => {
    expect(findRecoveredAssistantTurn(pending, history([turn("new")], "s2"))).toBeUndefined();
    expect(findRecoveredAssistantTurn(pending, history([{ ...turn("new"), selectedNodeIds: ["b"] }]))).toBeUndefined();
    expect(findRecoveredAssistantTurn(pending, history([turn("new"), turn("other")]))).toBeUndefined();
    expect(findRecoveredAssistantTurn({ ...pending, sessionId: null }, history([turn("new")]))).toBeUndefined();
});
test("an automatic goal summary cannot settle or obscure a lost foreground turn", () => {
    const summary = { ...turn("summary"), goalSummaryId: "goal" };
    expect(findRecoveredAssistantTurn(pending, history([summary]))).toBeUndefined();
    expect(findRecoveredAssistantTurn(pending, history([turn("new"), summary]))?.turnId).toBe("new");
});
test("a lost project adjustment can only settle from a receipt for the selected project", () => {
    const run = createCanvasRun();
    const active: NonNullable<AssistantHistory["active"]> = { ...turn("adjust"), goalAdjustmentId: "goal1", status: "running" };
    applyHistoryActiveTurn(run, { sessionId: "s1", active, turns: [] }, "s1");
    expect(findRecoveredAssistantTurn(run.recovery, history([{ ...turn("adjust"), goalAdjustmentId: "goal2" }]))).toBeUndefined();
    expect(findRecoveredAssistantTurn(run.recovery, history([{ ...turn("adjust"), goalAdjustmentId: "goal1" }]))?.turnId).toBe("adjust");
});
test("a recovered failed receipt retains its business failure", () => {
    const failed = { ...turn("new"), error: "部分完成" };
    expect(findRecoveredAssistantTurn(pending, history([failed]))?.error).toBe("部分完成");
});

test("reconnecting to a Super Agent turn restores the worker snapshot even after other tools ran", () => {
    const run = createCanvasRun();
    const active: NonNullable<AssistantHistory["active"]> = {
        turnId: "goal-busy", agentMode: "super", userText: "做短片", selectedNodeIds: [], createdAt: "now", status: "running",
        goalTeam: { goal: "做短片", status: "running", tasks: [{ id: "draft", role: "writer", title: "开场", instruction: "写开场", dependsOn: [], status: "running" }] },
        lifecycle: { type: "lifecycle", phase: "tool", toolName: "canvas_get" },
    };
    applyHistoryActiveTurn(run, { sessionId: "s1", active, turns: [] }, "s1");
    expect(run.goalTeam).toEqual(active.goalTeam);
    expect(run.pendingAgentMode).toBe("super");
    const receipt = { ...turn("goal-busy"), userText: "做短片", selectedNodeIds: [] };
    expect(findRecoveredAssistantTurn(run.recovery, history([receipt]))).toBeUndefined();
    expect(findRecoveredAssistantTurn(run.recovery, history([{ ...receipt, agentMode: "super" }]))?.turnId).toBe("goal-busy");
});
