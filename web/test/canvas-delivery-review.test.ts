import { expect, test } from "bun:test";
import type { AssistantTurn } from "@/services/api/agent-assistant-turn";
import { canvasDeliveryReviews, reviewForDelivery } from "@/pages/canvas/canvas-delivery-reviews";

function reviewedTurn(turnId: string, version: number, output: string): AssistantTurn & { undone?: boolean } {
    return {
        turnId,
        userText: "为短片写分镜",
        selectedNodeIds: [],
        agentMode: "super",
        reply: "",
        toolCalls: [],
        change: { revisionBefore: version, revisionAfter: version + 1, createdNodeIds: [], updatedNodeIds: ["storyboard"], createdEdgeIds: [] },
        proposals: [],
        error: null,
        cancelled: false,
        createdAt: "2026-11-23T00:00:00Z",
        goalTeam: {
            goal: "准备短片",
            status: "completed",
            nodeBindings: [{ nodeId: "storyboard", taskId: "director", version }],
            tasks: [{ id: "director", title: "短片分镜", role: "director", instruction: "", dependsOn: [], status: "completed", output, version,
                reviewHistory: [{ version, approved: true, feedback: `第 ${version} 稿质检意见` }] }],
        },
    };
}

test("uses the exact review for the current canvas delivery and never applies it to edited text", () => {
    const first = reviewedTurn("first", 1, "初稿");
    const second = reviewedTurn("second", 2, "现稿");
    const reviews = canvasDeliveryReviews([first, second], "canvas");
    expect(reviewForDelivery(reviews, "storyboard", "现稿")?.task.reviewHistory?.at(-1)?.feedback).toBe("第 2 稿质检意见");
    expect(reviewForDelivery(reviews, "storyboard", "初稿")).toBeUndefined();
    expect(reviewForDelivery(reviews, "other", "现稿")).toBeUndefined();
});

test("ignores foreign changes and undone revisions, and invalidates a replaced delivery", () => {
    const first = reviewedTurn("first", 1, "初稿");
    const foreign = reviewedTurn("foreign", 2, "其他画布");
    foreign.change!.canvasChanges = [{ ...foreign.change!, canvasId: "foreign", operationIds: [] }];
    const undone = { ...reviewedTurn("undone", 3, "已撤销"), undone: true };
    const invalidated = { ...reviewedTurn("replacement", 4, "未完成质检") };
    invalidated.goalTeam!.nodeBindings![0]!.version = 3;
    const reviews = canvasDeliveryReviews([first, foreign, undone], "canvas");
    expect(reviewForDelivery(reviews, "storyboard", "初稿")).toBeDefined();
    expect(reviewForDelivery(canvasDeliveryReviews([first, invalidated], "canvas"), "storyboard", "初稿")).toBeUndefined();
});

test("moving a reviewed node keeps its receipt attached to the same text", () => {
    const first = reviewedTurn("first", 1, "初稿");
    const moved = { ...reviewedTurn("moved", 2, ""), agentMode: undefined, goalTeam: undefined };
    expect(reviewForDelivery(canvasDeliveryReviews([first, moved], "canvas"), "storyboard", "初稿")).toBeDefined();
});
