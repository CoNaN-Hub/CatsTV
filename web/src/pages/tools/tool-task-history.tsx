import { useEffect, useState } from "react";
import { Button } from "antd";

import { AppDrawer } from "@/components/ui/product/app-drawer";
import { generationTaskStatusLabel } from "@/lib/generation-task-display";
import { readTaskOutcome, taskOutcomeCopy, canRecoverTaskOutcome } from "@/lib/task-outcome";
import { isActiveGenerationTask, queryGenerationTask, recoverTask, waitForGenerationTask, type GenerationTask } from "@/services/api/task-center";

export type ToolTaskReceipt = { id: string; sourceName?: string; createdAt: string };

export function readToolTaskReceipts(key: string): ToolTaskReceipt[] {
    try {
        const decoded: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
        if (!Array.isArray(decoded)) return [];
        return decoded.filter((entry): entry is ToolTaskReceipt => typeof entry?.id === "string" && typeof entry?.createdAt === "string");
    } catch {
        return [];
    }
}

export function rememberToolTask(key: string, receipt: ToolTaskReceipt) {
    const next = [receipt, ...readToolTaskReceipts(key).filter(({ id }) => id !== receipt.id)].slice(0, 12);
    try { localStorage.setItem(key, JSON.stringify(next)); } catch { /* The current workbench still shows the receipt. */ }
    return next;
}

export async function readToolTaskResult(id: string, signal: AbortSignal, report: (message: string) => void) {
    let task = await queryGenerationTask(id, { signal });
    if (canRecoverTaskOutcome(readTaskOutcome(task))) {
        report("正在取回原任务结果…");
        task = await recoverTask(id, { signal });
    }
    return waitForGenerationTask(id, {
        signal,
        initialTask: task,
        onTaskUpdate: (update) => report(generationTaskStatusLabel(update)),
    });
}

export function ToolTaskHistory({ open, receipts, busy, onClose, onSelect }: {
    open: boolean;
    receipts: readonly ToolTaskReceipt[];
    busy: boolean;
    onClose: () => void;
    onSelect: (receipt: ToolTaskReceipt) => void;
}) {
    const [tasks, setTasks] = useState<Map<string, GenerationTask | null>>(new Map());

    useEffect(() => {
        if (!open || busy || !receipts.length) return;
        const controller = new AbortController();
        void Promise.all(receipts.map(async ({ id }) => {
            const task = await queryGenerationTask(id, { signal: controller.signal }).catch(() => null);
            return [id, task] as const;
        })).then((entries) => {
            if (!controller.signal.aborted) setTasks(new Map(entries));
        });
        return () => controller.abort();
    }, [open, busy, receipts]);

    return <AppDrawer open={open} onClose={onClose} title="任务历史" size="min(460px, 100vw)" className="tools-history-drawer">
        {receipts.length ? <ul className="tools-history-list">
            {receipts.map((receipt) => {
                const task = tasks.get(receipt.id);
                const outcome = task && readTaskOutcome(task);
                const active = task && isActiveGenerationTask(task);
                const available = !task || task.status === "succeeded" || active || canRecoverTaskOutcome(outcome);
                const status = task ? generationTaskStatusLabel(task) : task === null ? "暂时无法读取状态" : "正在读取状态";
                const time = new Date(receipt.createdAt);
                const failed = outcome?.phase === "failed" ? taskOutcomeCopy(outcome).reason : task?.error;
                return <li key={receipt.id}>
                    <div>
                        <strong>{receipt.sourceName || task?.model || "工具任务"}</strong>
                        <span>{Number.isFinite(time.getTime()) ? `${time.toLocaleString()} · ` : ""}{status}{failed ? ` · ${failed}` : ""}</span>
                    </div>
                    {available ? <Button disabled={busy} onClick={() => onSelect(receipt)}>{active ? "继续查看" : "查看结果"}</Button> : null}
                </li>;
            })}
        </ul> : <p className="tools-history-empty">开始处理后，任务会显示在这里。</p>}
    </AppDrawer>;
}
