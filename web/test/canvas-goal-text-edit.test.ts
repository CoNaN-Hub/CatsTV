import { expect, test } from "bun:test";
import { findGoalTextEdit, replacePendingEdit, resolvePendingEdit } from "../src/pages/canvas/canvas-goal-text-edit";
import type { AssistantTurn } from "../src/services/api/agent-assistant-turn";

const turn: AssistantTurn = {
    turnId: "goal-turn", agentMode: "super", userText: "写脚本", reply: "", selectedNodeIds: [], toolCalls: [], error: null, cancelled: false,
    proposals: [], createdAt: "now", change: { revisionBefore: 0, revisionAfter: 1, createdNodeIds: ["source"], updatedNodeIds: [], createdEdgeIds: [] },
    goalTeam: {
        goal: "短片", status: "completed", tasks: [{
            id: "script", title: "脚本", role: "writer", instruction: "写好故事", dependsOn: [], status: "completed", output: "旧稿",
            version: 2, reviewHistory: [{ version: 2, approved: true, feedback: "交付合格" }],
        }],
        nodeBindings: [{ nodeId: "source", taskId: "script", version: 2 }],
    },
};

test("user edits must match the acknowledged node, approved version and original content", () => {
    expect(findGoalTextEdit([turn], "canvas", "source", "旧稿")).toEqual({
        sourceTurnId: "goal-turn", taskIds: ["script"], editedNode: { nodeId: "source", taskId: "script" },
    });
    expect(findGoalTextEdit([turn], "canvas", "copy", "旧稿")).toBeNull();
    expect(findGoalTextEdit([turn], "canvas", "source", "其他文字")).toBeNull();
    const team = turn.goalTeam!;
    expect(findGoalTextEdit([{ ...turn, goalTeam: { ...team, nodeBindings: [] } }], "canvas", "source", "旧稿")).toBeNull();
    expect(findGoalTextEdit([{ ...turn, goalTeam: { ...team, nodeBindings: [{ nodeId: "source", taskId: "script", version: 1 }] } }], "canvas", "source", "旧稿")).toBeNull();
    expect(findGoalTextEdit([{ ...turn, goalTeam: { ...team, tasks: [{ ...team.tasks[0], reviewHistory: [] }] } }], "canvas", "source", "旧稿")).toBeNull();
    expect(findGoalTextEdit([turn, { ...turn, agentMode: undefined, goalTeam: undefined }], "canvas", "source", "旧稿")).toBeNull();
    expect(findGoalTextEdit([{ ...turn, undone: true }], "canvas", "source", "旧稿")).toBeNull();
});

test("pending manual edits coalesce and reverting to the approved text cancels the pending review", () => {
    const revision = findGoalTextEdit([turn], "canvas", "source", "旧稿")!;
    const first = { sessionId: "one", nodeId: "source", before: "旧稿", after: "第二版", revision };
    const other = { ...first, sessionId: "other" };
    const next = replacePendingEdit([first, other], { ...first, before: "第二版", after: "第三版" });
    expect(next).toEqual([other, { ...first, after: "第三版" }]);
    expect(replacePendingEdit(next, { ...first, before: "第三版", after: "旧稿" })).toEqual([other]);
});

test("a queued third edit uses the exact new receipt produced by the preceding review", () => {
    const original = turn.goalTeam!;
    const next: AssistantTurn = { ...turn, turnId: "second", goalTeam: { ...original, sourceTurnId: turn.turnId,
        tasks: [{ ...original.tasks[0], output: "第二版", version: 3, reviewHistory: [{ version: 3, approved: true, feedback: "通过" }] }],
        nodeBindings: [{ nodeId: "source", taskId: "script", version: 3 }],
    } };
    const revision = findGoalTextEdit([turn], "canvas", "source", "旧稿")!;
    const edit = { sessionId: "one", nodeId: "source", before: "第二版", after: "第三版", revision };
    expect(resolvePendingEdit([turn, next], "canvas", edit)).toEqual({ state: "ready", revision: { ...revision, sourceTurnId: "second" } });
    expect(resolvePendingEdit([turn, next], "canvas", { ...edit, after: "第二版" }).state).toBe("already_reviewed");
    const unrelated = { ...next, goalTeam: { ...next.goalTeam!, sourceTurnId: undefined } };
    expect(resolvePendingEdit([turn, unrelated], "canvas", edit).state).toBe("stale");
});
