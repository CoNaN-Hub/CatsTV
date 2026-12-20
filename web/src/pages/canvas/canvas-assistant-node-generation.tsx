import { ArrowUpRight, Check, CircleAlert, CirclePause, Clock3, LoaderCircle, X } from "lucide-react";
import { useContext, useLayoutEffect, useState } from "react";
import { subscribeCanvasViewportPreview } from "@/lib/canvas/canvas-live-viewport";
import type { AssistantGenerationProposal } from "@/services/api/agent-assistant";
import type { CanvasNodeData } from "@/types/canvas";
import { assistantProductionProposalParts } from "./canvas-assistant-copy";
import { canvasGenerationAnchor, canvasGenerationOrderPosition } from "./canvas-assistant-node-generation-state";
import { CanvasCrewContext } from "./canvas-crew-context";
import { orderLabels } from "./canvas-crew-media";
import { CanvasCrewOverlay } from "./canvas-crew-overlay";
import type { CanvasAssistantController } from "./use-canvas-assistant";
import type { useCanvasViewportState } from "./use-canvas-viewport-state";
import "./canvas-assistant-node-generation.css";

const icons = {
    pending: ArrowUpRight, submitting: LoaderCircle, generating: LoaderCircle, completed: Check,
    failed: CircleAlert, checking: Clock3, stopped: CirclePause, retrieve: CircleAlert,
};

type Props = {
    assistant: CanvasAssistantController;
    nodes: CanvasNodeData[];
    viewportState: ReturnType<typeof useCanvasViewportState>;
    launcherVisible: boolean;
    feedback: Readonly<Record<string, string>>;
    onConfirm: (proposal: AssistantGenerationProposal, turnId: string) => void;
    onLocate: (ids: string[]) => void;
    onFitEmpty?: (nodes: CanvasNodeData[], maxScale: number) => void;
};

export function CanvasAssistantNodeGeneration({ assistant, nodes, viewportState, launcherVisible, feedback, onConfirm, onLocate, onFitEmpty }: Props) {
    const { historyLoaded, historyError, streaming, sessionBusy, awaitingReceipt } = assistant;
    const { size, viewport, viewportRef, containerRef } = viewportState;
    const [preview, setPreview] = useState(viewport);
    const [noticeBottom, setNoticeBottom] = useState(80);
    const [openProposal, setOpenProposal] = useState<string>();
    const crew = useContext(CanvasCrewContext);
    const rows = crew?.cards.filter(card => card.chip) ?? [];
    const hasRows = rows.length > 0;

    useLayoutEffect(() => {
        const container = containerRef.current;
        if (!container || !hasRows) return;
        setPreview(viewportRef.current);
        return subscribeCanvasViewportPreview(container, next => setPreview(next));
    }, [containerRef, hasRows, viewport, viewportRef]);

    useLayoutEffect(() => {
        const container = containerRef.current;
        const dock = launcherVisible && container?.parentElement?.querySelector(".canvas-workbench-create");
        if (!hasRows || !container || !dock) { setNoticeBottom(80); return; }
        const update = () => setNoticeBottom(Math.max(80, container.getBoundingClientRect().bottom - dock.getBoundingClientRect().top + 12));
        const observer = new ResizeObserver(update);
        observer.observe(container);
        observer.observe(dock);
        update();
        return () => observer.disconnect();
    }, [containerRef, hasRows, launcherVisible]);

    const cards = rows.map(row => ({ ...row, label: row.unavailable ? "状态暂不可用" : orderLabels[row.stage],
        anchor: canvasGenerationAnchor(row.node, preview, size) }));
    const selected = cards.find(card => card.proposal.proposalId === openProposal && (card.stage === "pending" || card.stage === "submitting"));
    const offscreen = cards.filter(card => !card.anchor && card.stage !== "generating" && card.stage !== "submitting" && card.stage !== "checking");
    const disabled = streaming || sessionBusy || awaitingReceipt || !historyLoaded || Boolean(historyError);
    const details = selected && assistantProductionProposalParts(selected.proposal);

    return <div className="canvas-agent-generation-layer">
        {crew?.state && <CanvasCrewOverlay key={assistant.sessionId ?? ""} crew={crew.state} nodes={nodes}
            viewportState={viewportState} cards={cards} onFitEmpty={onFitEmpty} />}
        {cards.map(({ node, proposal, stage, anchor, label, unavailable }) => {
            if (!anchor) return null;
            const Icon = unavailable ? CircleAlert : icons[stage];
            const text = <><Icon size={14} aria-hidden />{label}</>;
            return stage === "pending" || stage === "submitting" ? <button key={proposal.proposalId} type="button"
                className="canvas-agent-generation-chip" style={anchor} data-stage={stage} data-canvas-no-zoom
                disabled={stage === "submitting"} aria-expanded={openProposal === proposal.proposalId}
                aria-label={`${node.title}，${label}`} onClick={() => setOpenProposal(current => current === proposal.proposalId ? undefined : proposal.proposalId)}>{text}</button>
                : <span key={proposal.proposalId} className="canvas-agent-generation-chip" style={anchor} data-stage={stage} role="status"
                    aria-label={`${node.title}，${label}`}>{text}</span>;
        })}
        {selected?.anchor && details ? <section className="canvas-agent-generation-order" aria-label={`${selected.node.title}的生成确认`}
            data-canvas-keyboard-scope data-canvas-no-zoom data-canvas-wheel-scroll
            style={canvasGenerationOrderPosition(selected.node, preview, size)}
            onKeyDown={event => { if (event.key === "Escape") { event.stopPropagation(); setOpenProposal(undefined); } }}>
            <header>
                <strong>{details.header.split("\n")[0]}</strong>
                <button type="button" className="canvas-agent-generation-close" aria-label="关闭原卡生成方案" onClick={() => setOpenProposal(undefined)}><X size={16} aria-hidden /></button>
            </header>
            {details.header.split("\n").slice(1).map(line => <p className="canvas-agent-generation-cost" key={line}>{line}</p>)}
            <div className="canvas-agent-generation-parameters">{details.targetLines.join("\n")}</div>
            {details.footer ? <p className="canvas-agent-generation-cost">{details.footer}</p> : null}
            {feedback[selected.proposal.proposalId] ? <p role="status">{feedback[selected.proposal.proposalId]}</p> : null}
            <button type="button" className="canvas-agent-generation-confirm" disabled={disabled || selected.stage === "submitting"}
                onClick={() => onConfirm(selected.proposal, selected.turnId)}>{selected.stage === "submitting" ? "正在提交…" : details.confirmLabel}</button>
        </section> : null}
        {offscreen.length ? <ul className="canvas-agent-generation-notices" style={{ bottom: noticeBottom }} aria-label="画布外的生成任务" data-canvas-keyboard-scope data-canvas-wheel-scroll>
            {offscreen.map(({ node, label, proposal }) => <li key={proposal.proposalId}>
                <button type="button" aria-label={`定位${node.title}，${label}`} onClick={() => onLocate([node.id])}>
                    <span>{node.title}</span><small>{label}</small><ArrowUpRight size={14} aria-hidden />
                </button>
            </li>)}
        </ul> : null}
    </div>;
}
