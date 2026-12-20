import { expect, setSystemTime, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ThinkingStatusTicker } from "../src/pages/canvas/canvas-assistant-dialogue";
import { applyHistoryActiveTurn, createCanvasRun } from "../src/pages/canvas/canvas-assistant-recovery";
import type { AgentProgressStep, AssistantHistory, AssistantTurn } from "../src/services/api/agent-assistant";

const start = Date.parse("2026-12-18T08:00:00Z");
const read: AgentProgressStep = { phase: "tool_end", toolName: "canvas_get", success: true, elapsedMs: 1200 };
const reason: AgentProgressStep = { phase: "model", stage: "reasoning", elapsedMs: 1400 };
const plan = { goal: "短片", items: [
    { id: "a", title: "确认画幅", status: "done" as const },
    { id: "b", title: "拆解镜头", status: "doing" as const },
    { id: "c", title: "核对总时长", status: "todo" as const },
], done: 1, total: 3, updatedAt: new Date(start + 1000).toISOString() };
const active: NonNullable<AssistantHistory["active"]> = { turnId: "this", agentMode: "super", userText: "写分镜", selectedNodeIds: [],
    status: "running", createdAt: new Date(start).toISOString(), plan };
const props = { open: false, onOpenChange() {}, segments: [] };

test("重开会话时，按实际事件恢复完成项、当前步骤与下一步。重复轮询不重置等待时长", () => {
    const run = createCanvasRun();
    const render = (seconds: number, updatedAt: number, steps: AgentProgressStep[], note?: string) => {
        setSystemTime(start + seconds * 1000);
        applyHistoryActiveTurn(run, { sessionId: "s", turns: [], active: { ...active,
            progress: { steps, updatedAt: start + updatedAt * 1000, note } } }, "s");
        return renderToStaticMarkup(createElement(ThinkingStatusTicker, { ...props, activity: run.activity }));
    };
    try {
        const busy = render(4, 3, [read, reason], "我在核对可用镜头。");
        for (const text of ["已读取画布", "正在思考", "拆解镜头", "核对总时长", "我在核对可用镜头。", 'data-state="thinking"']) expect(busy).toContain(text);
        const waiting = render(23, 3, [read, reason]);
        expect(waiting).toContain("20 秒未收到新进展");
        expect(waiting).toContain('data-state="waiting"');
        expect(render(24, 24, [read, reason])).not.toContain("未收到新进展");
        const retry = render(25, 25, [...[read, reason], { phase: "model", stage: "retrying", elapsedMs: 25000 }]);
        expect(retry).toContain("重试");
        expect(retry).toContain('data-state="waiting"');
        const failed = render(26, 26, [{ ...read, success: false, elapsedMs: 26000 }]);
        expect(failed).toContain("操作未成功");
        expect(failed).toContain("读取画布");
        expect(failed).not.toContain("正在核对结果");
        expect(failed).not.toContain("已读取画布");
        expect(failed).toContain('data-state="attention"');
        expect(failed).not.toContain("我在核对可用镜头");
        const working = render(27, 27, [{ phase: "tool", toolName: "canvas_nodes_create", elapsedMs: 27000 }]);
        expect(working).toContain('data-state="working"');
        expect(working).toContain("正在创建画布节点");
        const unknown = render(28, 28, [{ ...read, toolName: "other_private_tool", success: false, elapsedMs: 28000 }]);
        expect(unknown).toContain("操作未成功");
        expect(unknown).not.toContain("other_private_tool");
    } finally {
        setSystemTime();
    }
});

test("写入比计划更早返回时不再预告已经执行的操作，计划追上后再恢复，并区分收尾", () => {
    const write: AgentProgressStep = { phase: "tool_end", toolName: "canvas_nodes_create", success: true, elapsedMs: 2500 };
    const updated: AgentProgressStep = { ...write, toolName: "plan_update", elapsedMs: 4100 };
    const working = { ...reason, elapsedMs: 4500 };
    const show = (steps: AgentProgressStep[], nextPlan = plan) => {
        const run = createCanvasRun();
        applyHistoryActiveTurn(run, { sessionId: "s", turns: [], active: { ...active, plan: nextPlan,
            progress: { steps, updatedAt: Date.now() } } }, "s");
        return renderToStaticMarkup(createElement(ThinkingStatusTicker, { ...props, activity: run.activity }));
    };
    const earlier = { ...plan, items: plan.items.map((item, i) => i === 2 ? { ...item, title: "创建文本卡" } : item) };
    const after = show([read, write, working], earlier);
    expect(after).toContain("已创建画布节点");
    expect(after).not.toContain("创建文本卡");
    expect(after).not.toContain("当前 ·");
    expect(show([read, { ...write, toolName: "canvas.nodes.get" }, working], earlier)).toContain("创建文本卡");
    const revised = show([read, write, updated, working], { ...plan, updatedAt: new Date(start + 4000).toISOString() });
    expect(revised).toContain("核对总时长");
    expect(revised).toContain("已创建画布节点");
    const complete = { ...plan, updatedAt: new Date(start + 4000).toISOString(),
        items: plan.items.map(item => ({ ...item, status: "done" as const })) };
    const finished = show([read, write, updated, working], complete);
    expect(finished).toContain("计划已执行完，等待最终回复");
    expect(finished).toContain('data-state="waiting"');
    expect(finished).not.toContain("下一步");
    const responding = show([read, write, updated, { ...working, stage: "output" }], complete);
    expect(responding).toContain("模型正在输出");
    expect(responding).toContain('data-state="working"');
    expect(responding).not.toContain("等待最终回复");
    expect(show([working], { ...plan, updatedAt: new Date(start - 5000).toISOString() })).not.toContain("拆解镜头");
});

test("完成、失败、停止、等待用户的记录保留可核实步骤，不再播放工作动画", () => {
    const turn: AssistantTurn = { ...active, reply: "", toolCalls: [], change: null, proposals: [], error: null, cancelled: false,
        metrics: { totalMs: 6500, firstTokenMs: null, activitySteps: [read, reason] } };
    for (const [item, text] of [[turn, "本轮处理结束"], [{ ...turn, cancelled: true }, "已停止"],
        [{ ...turn, error: "中断" }, "本轮未完成"], [{ ...turn, clarification: { questions: [] } }, "等待确认"]] as const) {
        const html = renderToStaticMarkup(createElement(ThinkingStatusTicker, { ...props, turn: item, open: true }));
        expect(html).toContain(text);
        expect(html).toContain("已读取画布");
        expect(html).not.toContain("canvas_get");
        expect(html).not.toContain("assistant-dot-matrix");
    }
});
