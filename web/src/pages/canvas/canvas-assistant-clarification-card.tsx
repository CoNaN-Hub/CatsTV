import { Button } from "antd";
import { createClientId } from "@/lib/client-id";
import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";

import { CanvasResourceMentionTextarea } from "@/components/canvas/canvas-resource-mention-textarea";
import type { CanvasResourceReference } from "@/lib/canvas/canvas-resource-references";
import type { AssistantAttachment, AssistantClarification } from "@/services/api/agent-assistant";
import { clarificationNodeIds, type ClarificationAnswer } from "./canvas-assistant-clarification";

type Choice = { kind: "option"; label: string } | { kind: "custom" } | { kind: "skip" };
type Upload = { id: string; name: string; question: number; attachment?: AssistantAttachment; error?: string };
export type ClarificationSubmit = (answers: ClarificationAnswer[], attachments: AssistantAttachment[]) => Promise<void | false>;

type Props = {
    questions: AssistantClarification["questions"];
    references: CanvasResourceReference[];
    disabled?: boolean;
    onSubmit: ClarificationSubmit;
    uploadFile?: (file: File, id: string) => Promise<AssistantAttachment>;
};

export function ClarificationCard({ questions, references, disabled, onSubmit, uploadFile }: Props) {
    const [step, setStep] = useState(0);
    const [choices, setChoices] = useState<Record<number, Choice>>({});
    const [customText, setCustomText] = useState<Record<number, string>>({});
    const [uploads, setUploads] = useState<Upload[]>([]);
    const [uploadNotice, setUploadNotice] = useState("");
    const [submitting, setSubmitting] = useState(false);
    const submitLock = useRef(false);
    const headingRef = useRef<HTMLHeadingElement>(null);
    const editorRef = useRef<HTMLDivElement>(null);
    const fileInput = useRef<HTMLInputElement>(null);
    const uploadCount = useRef(0);
    const focus = useRef<"heading" | "editor">(null);
    const headingId = useId();
    const question = questions[step];
    const choice = choices[step];
    const custom = choice?.kind === "custom";
    const last = step === questions.length - 1;
    const stepUploads = uploads.filter(item => item.question === step);
    const customUploads = uploads.filter(item => choices[item.question]?.kind === "custom");
    const selected = Boolean(choice && (!custom || ((customText[step]?.trim() || stepUploads.some(item => item.attachment)) &&
        stepUploads.every(item => item.attachment))));
    const blocked = disabled || submitting;

    useLayoutEffect(() => {
        if (focus.current === "heading") headingRef.current?.focus();
        if (focus.current === "editor") editorRef.current?.querySelector<HTMLElement>('[role="textbox"], textarea')?.focus();
        focus.current = null;
    }, [step, custom]);

    const select = (value: Choice) => setChoices(current => ({ ...current, [step]: value }));
    const go = (next: number) => {
        focus.current = "heading";
        setUploadNotice("");
        setStep(next);
    };
    const chooseCustom = () => {
        if (custom) {
            editorRef.current?.querySelector<HTMLElement>('[role="textbox"], textarea')?.focus();
            return;
        }
        focus.current = "editor";
        select({ kind: "custom" });
    };
    const skip = () => {
        select({ kind: "skip" });
        if (!last) go(step + 1);
        else headingRef.current?.focus();
    };
    const advance = async () => {
        if (blocked || submitLock.current || !selected) return;
        if (!last) {
            go(step + 1);
            return;
        }
        if (customUploads.some(item => !item.attachment)) return;
        const answers = questions.map(({ question }, index): ClarificationAnswer => {
            const value = choices[index];
            if (!value || value.kind === "skip") return { question, skipped: true };
            if (value.kind === "option") return { question, answer: value.label };
            const answer = customText[index]?.trim() || (customUploads.some(item => item.question === index) ? "请参考随答复附上的素材" : "");
            const nodeIds = clarificationNodeIds(answer, references);
            return { question, ...(answer ? { answer } : {}), ...(nodeIds.length ? { nodeIds } : {}) };
        });
        submitLock.current = true;
        setSubmitting(true);
        const attachments = customUploads.flatMap(item => item.attachment ? [item.attachment] : []);
        try {
            await onSubmit(answers, attachments);
        } finally {
            submitLock.current = false;
            setSubmitting(false);
        }
    };
    const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
        if (blocked || event.defaultPrevented || event.nativeEvent.isComposing || event.ctrlKey || event.altKey || event.metaKey ||
            !(event.target instanceof HTMLElement) || event.target.closest('input, textarea, [contenteditable], [role="textbox"]')) return;
        if (!/^[1-3]$/.test(event.key)) return;
        const option = question.options[Number(event.key) - 1];
        if (!option) return;
        event.preventDefault();
        event.stopPropagation();
        select({ kind: "option", label: option.label });
    };
    const addFiles = (files: File[]) => {
        if (!uploadFile || blocked || !question.allowCustom) return;
        if (uploadCount.current + files.length > 8) {
            setUploadNotice("一次最多添加 8 份参考素材。");
            return;
        }
        uploadCount.current += files.length;
        setUploadNotice("");
        chooseCustom();
        for (const file of files) {
            const id = createClientId();
            setUploads(items => [...items, { id, name: file.name, question: step }]);
            void uploadFile(file, id).then(attachment => setUploads(items => items.map(item => item.id === id ? { ...item, attachment } : item)),
                (error: unknown) => setUploads(items => items.map(item => item.id === id ? { ...item, error: error instanceof Error ? error.message : "上传没有完成" } : item)));
        }
    };

    return <section className="canvas-assistant-card canvas-assistant-clarification" aria-labelledby={headingId} data-canvas-no-zoom data-canvas-wheel-scroll
        onKeyDown={onKeyDown}
        onDragOver={event => {
            if (!uploadFile || blocked || !question.allowCustom || !event.dataTransfer.types.includes("Files")) return;
            event.preventDefault();
            event.stopPropagation();
        }}
        onDrop={event => {
            if (!uploadFile || blocked || !question.allowCustom || !event.dataTransfer.files.length) return;
            event.preventDefault();
            event.stopPropagation();
            addFiles([...event.dataTransfer.files]);
        }}>
        <header className="canvas-assistant-clarification-header">
            <h3 ref={headingRef} id={headingId} tabIndex={0}>{question.question}</h3>
            {questions.length > 1 ? <span className="canvas-assistant-clarification-steps" role="img" aria-label={`第 ${step + 1} 题，共 ${questions.length} 题`}>
                {questions.map((_, index) => <span key={index} data-current={index === step} />)}
            </span> : null}
        </header>
        {submitting ? <p className="canvas-assistant-meta" role="status">正在发送答复…</p> : <>
            {question.options.map((option, index) => <button type="button" key={index} className="canvas-assistant-clarification-option"
                aria-pressed={choice?.kind === "option" && choice.label === option.label} disabled={blocked}
                onClick={() => select({ kind: "option", label: option.label })}>
                <kbd aria-hidden="true">{index + 1}</kbd>
                <span>{option.label}{option.desc ? <small>{option.desc}</small> : null}</span>
            </button>)}
            {question.allowCustom ? <button type="button" className="canvas-assistant-clarification-option"
                aria-pressed={custom} disabled={blocked} onClick={chooseCustom}>
                <span>其他<small>{uploadFile ? "直接写、@画布上的卡，或拖入参考文件" : "直接写，或 @画布上的卡"}</small></span>
            </button> : null}
            {custom ? <div className="canvas-assistant-clarification-editor" ref={editorRef} data-canvas-no-zoom data-canvas-wheel-scroll>
                <CanvasResourceMentionTextarea key={step} aria-label="自定义答复" placeholder="输入答复，或键入 @ 引用画布节点"
                    value={customText[step] || ""} references={references} disabled={blocked} sendOnEnter={false}
                    className="canvas-assistant-clarification-input" onChange={value => setCustomText(current => ({ ...current, [step]: value }))} />
                {uploadFile ? <>
                    <input ref={fileInput} type="file" hidden multiple accept="image/*,video/*,audio/*" onChange={event => {
                        addFiles([...event.target.files || []]);
                        event.target.value = "";
                    }} />
                    <Button size="small" type="text" autoInsertSpace={false} disabled={blocked} onClick={() => fileInput.current?.click()}>添加文件</Button>
                </> : null}
                {stepUploads.map(item => <div key={item.id} className="canvas-assistant-clarification-file">
                    <span role="status">{item.name}{item.error ? ` · ${item.error}` : item.attachment ? "" : " · 正在添加…"}</span>
                    {item.attachment || item.error ? <Button size="small" type="text" disabled={blocked} aria-label={`移除 ${item.name}`} onClick={() => {
                        uploadCount.current--;
                        setUploads(items => items.filter(upload => upload.id !== item.id));
                    }}>移除</Button> : null}
                </div>)}
            </div> : null}
            {uploadNotice ? <p className="canvas-assistant-meta" role="status">{uploadNotice}</p> : null}
            <div className="canvas-assistant-card-actions">
                {questions.length > 1 ? <Button type="text" size="small" disabled={blocked || step === 0} onClick={() => go(step - 1)}>上一题</Button> : null}
                <Button type="text" autoInsertSpace={false} size="small" aria-pressed={choice?.kind === "skip"} disabled={blocked || choice?.kind === "skip"} onClick={skip}>跳过</Button>
                <Button type="primary" autoInsertSpace={false} size="small" disabled={blocked || !selected || (last && customUploads.some(item => !item.attachment))}
                    onClick={() => void advance()}>{last ? "提交" : "下一题"}</Button>
            </div>
        </>}
    </section>;
}
