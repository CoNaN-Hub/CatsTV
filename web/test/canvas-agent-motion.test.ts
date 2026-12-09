import { expect, test } from "bun:test";

import {
    agentFlightFrame, collectCanvasAgentWork, layoutCanvasAgentPlaceholders,
} from "@/components/canvas/canvas-agent-motion";
import type { AssistantGoalCollaborationEvent } from "@/services/api/assistant-goal-collaboration";

const draft = {
    type: "goal.node_placeholder", projectId: "project", taskId: "draft",
    agentId: "writer", role: "writer", title: "方案 A", dependsOn: [],
} satisfies AssistantGoalCollaborationEvent;
const writing = {
    type: "task.presence", projectId: "project", taskId: "draft",
    agentIconKey: "writer", phase: "writing", bubbleText: "先写第一份然后写下一份方案",
} satisfies AssistantGoalCollaborationEvent;

test("keeps simultaneous task IDs in separate projects and leaves repository nodes alone", () => {
    const events = [draft, writing, { ...draft, projectId: "other" }, { ...writing, projectId: "other" }];
    const nodes = new Map();
    const work = collectCanvasAgentWork(events, new Map(), nodes);
    expect(work.map((item) => item.projectId)).toEqual(["project", "other"]);
    expect(new Set(work.map(item => item.key)).size).toBe(2);
    expect(work[0].placeholder?.title).toBe("方案 A");
    const layout = layoutCanvasAgentPlaceholders(work, new Map(), nodes, { x: 500, y: 400 });
    expect(layout.get(work[0].key)?.position).not.toEqual(layout.get(work[1].key)?.position);
    expect(layoutCanvasAgentPlaceholders([work[1]], layout, nodes, { x: 999, y: 999 }).get(work[1].key))
        .toEqual(layout.get(work[1].key));
    expect(nodes.size).toBe(0);
});

test("replaces a placeholder by node ID and allows a later presence to hop", () => {
    const nodes = new Map([["a", { position: { x: 0, y: 0 }, width: 100, height: 100 }]]);
    const [real] = collectCanvasAgentWork([draft, { ...writing, targetNodeId: "a" }], new Map(), nodes);
    expect(real.placeholder).toBeUndefined();
    expect(real.targetNodeId).toBe("a");
    const [hop] = collectCanvasAgentWork([draft, { ...writing, targetNodeId: "b" }], new Map(), nodes);
    expect(hop.targetNodeId).toBe("b");
});

test("clears terminal placeholders, suppresses reviewer presence, and keeps bubble text short", () => {
    const [first] = collectCanvasAgentWork([draft, writing, {
        ...writing, taskId: "review", agentIconKey: "reviewer",
    }], new Map(), new Map());
    expect(Array.from(first.bubbleText)).toHaveLength(12);
    const [finished] = collectCanvasAgentWork([draft, { ...writing, phase: "done" }], new Map(), new Map());
    expect(finished.placeholder).toBeUndefined();
    expect(finished.phase).toBe("done");
    expect(collectCanvasAgentWork([draft, { ...writing, agentIconKey: "reviewer" }], new Map(), new Map())).toEqual([]);
    const [polishing] = collectCanvasAgentWork([draft, { ...writing, phase: "polishing", bubbleText: "审片员打回批注" }], new Map(), new Map());
    expect(polishing.bubbleText).toBe("核对细节中…");
});

test("the arc rises and lands exactly on the current screen-space anchor", () => {
    const start = { x: 80, y: 350 };
    const target = { x: 680, y: 350 };
    expect(agentFlightFrame(start, target, 0)).toEqual({ ...start, scale: 1 });
    expect(agentFlightFrame(start, target, 0.5)).toMatchObject({ x: expect.any(Number), y: expect.any(Number) });
    expect(agentFlightFrame(start, target, 0.2).y).toBeLessThan(320);
    expect(agentFlightFrame(start, target, 0.5).scale).toBe(1.28);
    expect(agentFlightFrame(start, { x: 620, y: 310 }, 1)).toEqual({ x: 620, y: 310, scale: 1 });
});
