import { Button, Tooltip, type MenuProps } from "antd";
import { ArrowUp, Mic, Square } from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";

import { resolveAssistantModel } from "@/lib/assistant-model";
import { useConfigStore } from "@/stores/use-config-store";
import { CanvasResourceMentionTextarea } from "@/components/canvas/canvas-resource-mention-textarea";
import type { CanvasResourceReference } from "@/lib/canvas/canvas-resource-references";
import { CanvasAssistantModelPicker } from "./canvas-assistant-model-picker";

import { SuperAgentAvatar } from "./super-agent-avatar";
import { useCanvasAssistantDictation } from "./use-canvas-assistant-dictation";
import { useAssistantCapture } from "./use-assistant-capture";
import { AssistantAddMenu } from "./assistant-add-menu";
import "./assistant-composer.css";

const EXAMPLES = ["做一条 15 秒的产品短片", "帮我把创意整理成分镜", "用这些素材写一版脚本"];

function AssistantHint() {
    const [index, setIndex] = useState(0);
    useEffect(() => {
        if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
        const timer = window.setInterval(() => setIndex(i => (i + 1) % EXAMPLES.length), 5300);
        return () => window.clearInterval(timer);
    }, []);
    return <span key={index} className="assistant-example" aria-hidden="true">{EXAMPLES[index]}</span>;
}

const LINE_HEIGHT = 21;
const MIN_LINES = 1;
const MAX_LINES = 8;

type Props = {
    onCaptureBusyChange?: (busy: boolean) => void;
    revisionTitle?: string;
    value: string;
    onChange: (value: string) => void;
    onKeyDown?: (event: KeyboardEvent<HTMLTextAreaElement>) => void;
    onSend: () => void;
    onStop: () => void;
    streaming: boolean;
    disabled: boolean;
    disabledReason?: string;
    references: CanvasResourceReference[];
    modelBusy?: boolean;
    canSupplement?: boolean;
    supplementBusy?: boolean;
    hasAttachments?: boolean;
    inputBusy?: boolean;
    onFiles?: (files: File[]) => void;
    onOpenSkills?: () => void;
    skillsOpen?: boolean;
    onManageModels?: () => void;
    onOpenReferences?: () => void;
    welcome?: boolean;
    capacity?: number;
    applications?: MenuProps["items"];
    inputContent?: React.ReactNode;
    directorControl?: React.ReactNode;
    caretRequest?: { key: number; offset: number };
    chatControls?: React.ReactNode;
};

export function CanvasAssistantComposer({
    onCaptureBusyChange,
    revisionTitle,
    value,
    onChange,
    onKeyDown,
    onSend,
    onStop,
    streaming,
    disabled,
    disabledReason,
    references,
    modelBusy,
    canSupplement,
    supplementBusy,
    hasAttachments,
    inputBusy,
    onFiles,
    onOpenSkills,
    skillsOpen,
    onManageModels,
    onOpenReferences,
    inputContent, directorControl, chatControls, caretRequest, welcome, capacity = 8, applications,
}: Props) {
    const textOnly = useConfigStore(state => resolveAssistantModel(state.config).startsWith("local-gemini-web::"));
    const [contentHeight, setContentHeight] = useState(LINE_HEIGHT);
    const footer = useRef<HTMLElement>(null);
    const capture = useAssistantCapture(onFiles, disabled);
    useEffect(() => {
        onCaptureBusyChange?.(capture.busy);
        return () => onCaptureBusyChange?.(false);
    }, [capture.busy, onCaptureBusyChange]);
    const voice = useCanvasAssistantDictation(footer, !disabled && !capture.busy, [], text => onChange(value + text));
    const idle = welcome && !disabled && !value && !revisionTitle && !streaming && voice.state === "idle";
    const height = Math.min(MAX_LINES * LINE_HEIGHT, Math.max(MIN_LINES * LINE_HEIGHT, contentHeight));
    const canSend = !capture.busy && voice.state === "idle" && !disabled && (!streaming || canSupplement) && !supplementBusy && !inputBusy && Boolean(value.trim() || hasAttachments);

    return (
        <footer ref={footer} className="canvas-assistant-composer" onDragOver={event => { if (onFiles && !disabled && event.dataTransfer.types.includes("Files")) { event.preventDefault(); event.stopPropagation(); } }}
            onDrop={event => { if (onFiles && !disabled && event.dataTransfer.files.length) { event.preventDefault(); event.stopPropagation(); onFiles([...event.dataTransfer.files]); } }}
            onPasteCapture={event => { const files = [...event.clipboardData.files]; if (onFiles && !disabled && files.length) { event.preventDefault(); event.stopPropagation(); onFiles(files); const text = event.clipboardData.getData("text/plain"); if (text) onChange(value + text); } }}>
            {welcome && <div className="assistant-greeting"><SuperAgentAvatar size={32}/>想做什么，跟我说就行</div>}
            <div className="assistant-message-box">
                {textOnly && <p className="canvas-assistant-meta">Gemini 网页仅接收当前文字。要使用画布素材或生成作品，请切换到 Codex 或支持工具调用的模型。</p>}
                {!textOnly && voice.state === "idle" && !capture.busy && directorControl}
                {inputContent}
                {capture.busy && <div className="assistant-capture" role="status">
                    {capture.recording ? <>正在录屏<button type="button" onClick={capture.stopRecording}><Square size={12} fill="currentColor"/>停止录屏</button></> : "正在准备屏幕素材…"}
                </div>}
                {voice.notice ? <span role="status" className="canvas-assistant-meta">{voice.notice}</span> : null}
                <div className="assistant-write-row">
                    <div className="canvas-assistant-input" style={{ height: height + 8 }}>
                        {idle && <AssistantHint/>}
                        <CanvasResourceMentionTextarea
                            caretRequest={caretRequest}
                            value={value + voice.preview}
                            readOnly={voice.state !== "idle"}
                            references={references}
                            onChange={onChange}
                            onKeyDown={onKeyDown}
                            onSubmit={() => { if (canSend) onSend(); }}
                            includeAssetLibrary
                            containerClassName="h-full min-h-0"
                            className="thin-scrollbar h-full w-full resize-none overflow-y-auto border-none bg-transparent px-0.5 py-1 text-[var(--fs-body)] leading-[21px] shadow-none outline-none"
                            onContentSizeChange={setContentHeight}
                            disabled={disabled}
                            placeholder={idle ? "" : voice.state === "listening" ? "正在听写…" : voice.state === "transcribing" ? "正在转写…" : streaming ? "补充这次创作的要求" : revisionTitle ? "希望怎样修改「" + revisionTitle + "」？" : chatControls ? "描述你的创意，输入 @ 引用画布素材" : "随心输入"}
                            aria-label="给助手的消息"
                        />
                    </div>
                </div>
                {disabled && disabledReason ? <span className="canvas-assistant-meta">{disabledReason}</span> : null}
            </div>
            <div className="canvas-assistant-composer-footer">
                <AssistantAddMenu disabled={disabled || voice.state !== "idle"} capture={capture} onFiles={onFiles} capacity={capacity}
                    onOpenSkills={onOpenSkills} skillsOpen={skillsOpen} applications={applications} onOpenReferences={onOpenReferences}/>
                <div className="canvas-assistant-composer-settings">
                    {chatControls}
                    <CanvasAssistantModelPicker busy={disabled || streaming || Boolean(modelBusy)} onManage={onManageModels}/>
                    <div className="canvas-assistant-composer-actions">
                        {streaming && <Button size="small" disabled={!canSend} loading={supplementBusy} onClick={onSend}>补充</Button>}
                        <button type="button" className="canvas-assistant-tool" disabled={disabled || !voice.supported || capture.busy || voice.state === "transcribing"}
                            aria-label={voice.state === "listening" ? "停止听写" : "听写"} title={voice.supported ? "语音输入" : "当前环境不支持听写"}
                            onClick={() => void voice.toggle()}>
                            {voice.state === "listening" ? <Square size={14} fill="currentColor"/> : <Mic size={16}/>}
                        </button>
                        {streaming ?
                            <button className="canvas-assistant-send" type="button" aria-label="停止" onClick={onStop}><Square size={12} fill="currentColor"/></button>
                        : <Tooltip title="Enter 发送 · Shift + Enter 换行" placement="topRight">
                            <button className="canvas-assistant-send" type="button" aria-label="发送" disabled={!canSend} onClick={onSend}><ArrowUp size={16}/></button>
                        </Tooltip>}
                    </div>
                </div>
            </div>
        </footer>
    );
}
