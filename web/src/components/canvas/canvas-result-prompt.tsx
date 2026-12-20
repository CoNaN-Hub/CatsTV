import { useQuery } from "@tanstack/react-query";
import { NativeRunCredits } from "@/pages/canvas/native-generation-cost";
import { getLocalCreation } from "@/services/api/local-creation";
import { useContext, useState, type SyntheticEvent } from "react";
import { ChevronRight, Copy, X } from "lucide-react";
import { CanvasNodeType, type CanvasNodeData, type CanvasNodeMetadata } from "@/types/canvas";
import { hasResultSettings, resultSettings } from "@/lib/canvas/canvas-result-settings";
import { useCopyText } from "@/hooks/use-copy-text";
import { useCanvasNodeActions } from "./canvas-node-action-context";
import { CanvasNodeGraphContext } from "./canvas-node-graph-context";
import { SequenceThumb } from "./nodes/sequence-assets";
import { SmartImageEditor } from "./smart-image-editor";
import { MediaEditorShell, MediaFrame } from "./media-editor-shell";
import "./canvas-result-prompt.css";

const stop = (e: SyntheticEvent) => e.stopPropagation();

export function ResultSettings({ node, close, readOnly, recall }: { node: CanvasNodeData; recall?: (patch: Partial<CanvasNodeMetadata>) => void; close: () => void; readOnly?: boolean }) {
    const graph = useContext(CanvasNodeGraphContext);
    const actions = useCanvasNodeActions();
    const copy = useCopyText();
    const [reopen, editAgain] = useState(false);
    const record = resultSettings(node);
    const canvasId = graph.canvas?.id,
        runId = record.external?.runId;
    const archive = useQuery({
        queryKey: ["canvas-result-settings", canvasId, runId],
        enabled: !!canvasId && !!runId && !record.settings?.model,
        queryFn: async ({ signal }) => {
            const job = await getLocalCreation(canvasId!, runId!, signal);
            return job.id === runId && job.provider === record.external?.provider && job.kind === node.type ? (job.settings ?? null) : null;
        },
        retry: false,
        staleTime: Infinity,
    });
    const { details, parameters, prompt, sourceId, edit, engine, tool, external, settings, active } = archive.data ? resultSettings(node, archive.data) : record;
    const parents = new Set(graph.canvas?.connections.filter((edge) => edge.toNodeId === node.id).map((edge) => edge.fromNodeId));
    const inputs = parents.size ? Array.from(parents).flatMap((id) => graph.getNode?.(id) ?? []) : graph.getUpstreamNodes?.(node.id) || [];
    const source = sourceId ? graph.getNode?.(sourceId) : inputs[0];
    const upstream = source && !inputs.some((n) => n.id === source.id) ? [source, ...inputs] : inputs;
    const changed = node.metadata?.imageOperation?.sourceKey && node.metadata.imageOperation.sourceKey !== source?.metadata?.storageKey;
    const writable = !readOnly && !node.metadata?.locked && !source?.metadata?.locked;
    const run = graph.runImageEdit;
    if (reopen && source && run && tool && writable && !changed)
        return (
            <SmartImageEditor
                initial={edit}
                initialEngine={engine}
                node={source}
                tool={tool}
                run={run}
                back={() => editAgain(false)}
                close={close}
                render={(preview, panel, ratio, busy) => (
                    <MediaEditorShell
                        title={tool}
                        node={source}
                        index={0}
                        count={1}
                        sidebar={panel}
                        download={graph.downloadMedia && (()=>graph.downloadMedia?.(source))}
                        close={close}
                        escape={() => {
                            if (!busy) editAgain(false);
                        }}
                    >
                        {(view) => (
                            <MediaFrame view={view} node={source} ratio={ratio} interactive>
                                {preview}
                            </MediaFrame>
                        )}
                    </MediaEditorShell>
                )}
            />
        );
    return (
        <section
            className="canvas-result-settings"
            role="region"
            aria-label="生成设置"
            data-canvas-no-drag
            data-canvas-no-zoom
            data-canvas-keyboard-scope
            onPointerDown={stop}
            onMouseDown={stop}
            onDoubleClick={stop}
            onClick={stop}
            onWheel={stop}
            onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === "Escape") close();
            }}
        >
            <header>
                <strong>生成设置</strong>
                <button aria-label="复制生成设置" onClick={() => copy([prompt, ...details.map((row) => row.join("  "))].filter(Boolean).join("\n"), "已复制生成设置")}>
                    <Copy />
                </button>
                <button aria-label="关闭生成设置" onClick={close}>
                    <X />
                </button>
            </header>
            {!!upstream.length && (
                <div className="result-inputs">
                    {upstream.map((n) => (
                        <button
                            key={n.id}
                            title={n.title}
                            aria-label={"定位来源 " + n.title}
                            disabled={!actions.focusNode}
                            onClick={() => {
                                close();
                                actions.focusNode?.(n.id);
                            }}
                        >
                            <SequenceThumb source={n} />
                            <span>{n.title}</span>
                        </button>
                    ))}
                </div>
            )}
            {!!prompt && <p>{prompt}</p>}
            {canvasId && runId && external?.provider === "pippit" && (
                <div className="result-pair">
                    <span>小云雀账单</span>
                    <NativeRunCredits canvasId={canvasId} id={runId} />
                </div>
            )}
            {details.map(([k, v]) => (
                <div className="result-pair" key={k}>
                    <span>{k}</span>
                    <span>{v}</span>
                </div>
            ))}
            {recall && writable && !tool && (prompt || settings || active?.model) && (
                <button
                    className="result-action"
                    onClick={() => {
                        recall({
                            composerContent: prompt,
                            ...(external
                                ? { creationModelSelection: { provider: external.provider, settings: settings || {} } }
                                : {
                                      ...parameters,
                                      creationModelSelection: null,
                                  }),
                        });
                        close();
                    }}
                >
                    使用这次的设置
                    <ChevronRight />
                </button>
            )}
            {tool && !edit && <small>旧结果未保存完整参数，缺失项会使用默认值。</small>}
            {changed && <small>来源已切换版本，请先切回生成时的原图。</small>}
            {!source && sourceId && <small>原节点已不在画布中</small>}
            {tool && source?.type === CanvasNodeType.Image && writable && run && (
                <button className="result-action" disabled={!!changed} onClick={() => editAgain(true)}>
                    重新编辑 · {tool}
                    <ChevronRight />
                </button>
            )}
            {!tool && source?.type === CanvasNodeType.Sequence && (
                <button
                    className="result-action"
                    onClick={() => {
                        close();
                        const open = () => graph.sequenceCommands?.get(source.id);
                        if (open()) open()?.("edit");
                        else {
                            actions.focusNode?.(source.id);
                            requestAnimationFrame(() => requestAnimationFrame(() => open()?.("edit")));
                        }
                    }}
                >
                    打开原序列
                    <ChevronRight />
                </button>
            )}
            {!recall && !tool && writable && source?.type !== CanvasNodeType.Sequence && node.metadata?.resultOrigin === "generated" && actions.canEditGenerationInput?.(node) && (
                <button
                    className="result-action"
                    onClick={() => {
                        close();
                        actions.editGenerationInput?.(node);
                    }}
                >
                    编辑生成设置
                    <ChevronRight />
                </button>
            )}
            {!tool && source && writable && actions.canEditGenerationInput?.(source) && (
                <button
                    className="result-action"
                    onClick={() => {
                        close();
                        actions.editGenerationInput?.(source);
                    }}
                >
                    查看来源设置
                    <ChevronRight />
                </button>
            )}
        </section>
    );
}

export function CanvasResultPrompt({ node, readOnly }: { node: CanvasNodeData; readOnly?: boolean }) {
    const [open, setOpen] = useState(false);
    const { editGenerationInput, canEditGenerationInput } = useCanvasNodeActions();
    if (!hasResultSettings(node)) return null;
    if (open) return <ResultSettings node={node} close={() => setOpen(false)} readOnly={readOnly} />;
    return (
        <button
            type="button"
            className="canvas-result-badge"
            title="查看生成设置"
            data-canvas-no-drag
            data-canvas-no-zoom
            onPointerDown={stop}
            onMouseDown={stop}
            onDoubleClick={stop}
            onClick={(e) => {
                e.stopPropagation();
                const fromNode = node.metadata?.generatedFromNodeId;
                const preferDetails = !!node.metadata?.imageOperation || !!node.metadata?.batchRootId || node.metadata?.resultOrigin === "derived" || (fromNode && !node.metadata?.externalCreation?.runId);
                if (!node.metadata?.locked && !readOnly && !preferDetails && editGenerationInput && canEditGenerationInput?.(node)) editGenerationInput(node);
                else setOpen(true);
            }}
        >
            提示词
        </button>
    );
}
