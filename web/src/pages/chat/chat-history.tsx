import { App, Input, Spin } from "antd";
import { History, Search } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import { AppModal } from "@/components/ui/product/app-modal";
import { listAssistantSessions, type AssistantSessionSummary } from "@/services/api/agent-assistant";
import { useCanvasStore } from "@/stores/canvas/use-canvas-store";
import type { CanvasAssistantController } from "../canvas/use-canvas-assistant";

type Row = AssistantSessionSummary & { canvasId: string; project: string };

export function ChatHistory({ assistant, disabled }: { assistant: CanvasAssistantController; disabled: boolean }) {
    const [open, setOpen] = useState(false);
    const [query, setQuery] = useState("");
    const [rows, setRows] = useState<Row[]>([]);
    const [failed, setFailed] = useState(0);
    const [loading, setLoading] = useState(false);
    const navigate = useNavigate();
    const location = useLocation();
    const { message } = App.useApp();
    const handled = useRef("");
    const requested = location.state?.chatSession;

    // Switch through the destination canvas controller, including when its history is cached.
    useEffect(() => {
        if (!requested || requested.canvasId !== assistant.canvasId || !assistant.historyLoaded || handled.current === location.key) return;
        handled.current = location.key;
        navigate({ pathname: location.pathname, search: location.search }, { replace: true, state: null });
        if (assistant.sessionId !== requested.sessionId) {
            void assistant.activateSession(requested.sessionId).then(ok => {
                if (!ok) message.error("没能打开所选对话，请在历史对话中重试");
            });
        }
    }, [assistant, location, message, navigate, requested]);

    useEffect(() => {
        if (!open) return;
        const controller = new AbortController();
        const { signal } = controller;
        const queue = [...useCanvasStore.getState().projects];
        setLoading(true);
        setRows([]);
        setFailed(0);
        setQuery("");
        async function readNext() {
            while (!signal.aborted && queue.length) {
                const canvas = queue.pop()!;
                try {
                    const { sessions } = await listAssistantSessions(canvas.id, signal);
                    if (signal.aborted) return;
                    const project = [canvas.title, canvas.canvasTitle].filter(Boolean).join(" · ");
                    const items = sessions.filter(s => s.turnCount > 0).map(s => ({ ...s, project, canvasId: canvas.id }));
                    if (items.length) setRows(prev => [...prev, ...items].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)));
                } catch {
                    if (!signal.aborted) setFailed(count => count + 1);
                }
            }
        }
        void Promise.all(Array.from({ length: 4 }, readNext)).then(() => {
            if (!signal.aborted) setLoading(false);
        });
        return () => controller.abort();
    }, [open]);

    const select = (row: Row) => {
        setOpen(false);
        if (row.canvasId !== assistant.canvasId) {
            navigate("/chat/" + encodeURIComponent(row.canvasId), { state: { chatSession: { canvasId: row.canvasId, sessionId: row.sessionId } } });
        } else if (row.sessionId !== assistant.sessionId) {
            void assistant.activateSession(row.sessionId);
        }
    };
    const term = query.trim().toLowerCase();
    const matches = rows.filter(row => [row.title, row.project].join(" ").toLowerCase().includes(term));
    return <>
        <button type="button" className="chat-history-trigger" aria-label="历史对话" title="历史对话" disabled={disabled} onClick={() => setOpen(true)}>
            <History size={16}/><span>历史对话</span>
        </button>
        <AppModal open={open} title="历史对话" width={580} footer={null} onCancel={() => setOpen(false)}>
            <Input autoFocus allowClear value={query} onChange={e => setQuery(e.target.value)} prefix={<Search size={15}/>} placeholder="搜索对话标题或项目"/>
            <div className="chat-history-list">
                {matches.map(row => <button key={row.canvasId + ":" + row.sessionId} type="button" onClick={() => select(row)}
                    disabled={disabled} aria-current={row.canvasId === assistant.canvasId && row.sessionId === assistant.sessionId || undefined}>
                    <span className="min-w-0">
                        <span className="block truncate">{row.title || "未命名对话"}</span>
                        <span className="block truncate text-xs text-muted-foreground">{row.project} · {row.turnCount} 轮</span>
                    </span>
                    <time dateTime={row.updatedAt}>{new Date(row.updatedAt).toLocaleString("zh-CN", {dateStyle:"short", timeStyle:"short"})}</time>
                </button>)}
                {loading && <Spin size="small" />}
                {failed > 0 && <p role="status">{failed} 个画布的对话读取失败，请稍后再试。</p>}
                {!loading && !matches.length && !failed && <p>{term ? "没有匹配的对话" : "还没有历史对话"}</p>}
            </div>
        </AppModal>
    </>;
}
