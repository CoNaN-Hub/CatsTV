import { MediaComposerContext } from "./media-editor-shell";
import { CanvasDocumentCopy } from "./canvas-document-copy";
import "./canvas-document-view.css";
import "./text-document.css";
import { App, Button, ColorPicker, Dropdown, Input, Popover } from "antd";
import { AppModal } from "@/components/ui/product/app-modal";
import { Tooltip } from "@/components/ui/base/tooltip";
import { useContext, useRef, useEffect, useMemo, useState, type ReactNode } from "react";

import type { Editor, JSONContent } from "@tiptap/core";
import { EditorContent, useEditor } from "@tiptap/react";
import {
    AlignCenter,
    AlignJustify,
    AlignLeft,
    AlignRight,
    Bold,
    ChevronDown,
    Code2,
    Eraser,
    Highlighter,
    Italic,
    Link2,
    List,
    ListOrdered,
    Minus,
    MoreHorizontal,
    Quote,
    Redo2,
    Search,
    History,
    Download,
    ChevronLeft,
    ChevronUp,
    Type,
    Strikethrough,
    Underline,
    Undo2,
    X,
} from "lucide-react";

import { canvasThemes } from "@/lib/canvas-theme";
import { canvasDocumentHTML } from "@/lib/canvas/canvas-text-document";
import { isSafeCanvasRichTextLink } from "@/lib/canvas/canvas-rich-text";
import { createCanvasRichTextExtensions } from "@/lib/canvas/canvas-rich-text-extensions";
import { useActiveTheme } from "@/stores/canvas/use-canvas-theme-store";
import type { CanvasNodeData } from "@/types/canvas";

type CanvasTextEditorModalProps = {
    node: CanvasNodeData | null;
    open: boolean;
    onClose: () => void;
    onSave: (nodeId: string, title: string, content: string, richText?: Record<string, unknown>) => Promise<void> | void;
};

export function CanvasTextEditorModal({ node, open, onClose, onSave }: CanvasTextEditorModalProps) {
    const { message, modal } = App.useApp();
    const composer = useContext(MediaComposerContext);
    const root = useRef<HTMLElement>(null);
    const [tools, format] = useState(false);
    const [tab, show] = useState<"find" | "history">();
    const [query, search] = useState("");
    const [size, resize] = useState(15);
    const [revision, tick] = useState(0);
    const [hit, index] = useState(-1);
    const [title, setTitle] = useState("");
    const [dirty, setDirty] = useState(false);
    const [saving, setSaving] = useState(false);
    // Keep generated Markdown as source. Converting it to a Tiptap document
    // on save would discard GFM tables and the original whitespace.
    const [markdown, setMarkdown] = useState(() => !node?.metadata?.richText && !!canvasDocumentHTML(node?.metadata));
    const [preview, setPreview] = useState(markdown);
    const editor = useEditor({
        immediatelyRender: false,
        extensions: createCanvasRichTextExtensions("输入文本内容…"),
        enableInputRules: !markdown,
        enablePasteRules: !markdown,
        content: emptyTextDocument(),
        editorProps: {
            handlePaste: (view, event): boolean => {
                const text = markdown && event.clipboardData?.getData("text/plain");
                if (!text || !view.editable) return false;
                view.dispatch(view.state.tr.insertText(text.replace(/\r\n?/g, "\n")).scrollIntoView());
                return true;
            },
            attributes: {
                class: "min-h-full px-8 py-7 text-[var(--fs-body-lg)] leading-7 outline-none sm:px-12 lg:px-16",
                "aria-label": "文本节点富文本编辑区",
            },
        },
        onUpdate: () => {
            setDirty(true);
            tick((n) => n + 1);
            index(-1);
        },
    });

    useEffect(() => {
        if (!open || !node || !editor) return;
        editor.setEditable(!node.metadata?.locked);
        editor
            .chain()
            .setMeta("addToHistory", false)
            .setContent((node.metadata?.richText as JSONContent | undefined) || plainTextDocument(node.metadata?.content || ""), { emitUpdate: false })
            .run();
        setTitle(node.title || "文本");
        setDirty(false);
        setSaving(false);
        resize(node.metadata?.fontSize || 15);
        tick((n) => n + 1);
        if (markdown) return;
        const timeout = window.setTimeout(() => editor.commands.focus("start"), 0);
        return () => window.clearTimeout(timeout);
    }, [editor, node?.id, open]);

    const getDocument = () => ({
        content: editor?.getText({ blockSeparator: "\n" }) ?? node?.metadata?.content ?? "",
        richText: markdown ? undefined : editor?.getJSON(),
    });
    const rendered = useMemo(() => {
        if (!preview) return null;
        const doc = dirty ? getDocument() : node?.metadata;
        return { html: canvasDocumentHTML(doc), text: doc?.content };
    }, [preview, editor, revision, node?.metadata, dirty]);

    const hits: number[] = [];
    if (query && tab === "find")
        editor?.state.doc.descendants((block, pos) => {
            if (!block.isTextblock) return;
            const text = block.textBetween(0, block.content.size, "", " ").toLowerCase();
            for (let i = text.indexOf(query.toLowerCase()); i >= 0; i = text.indexOf(query.toLowerCase(), i + query.length)) hits.push(pos + 1 + i);
            return false;
        });
    function find(step: number) {
        if (!hits.length || !editor) return;
        const current = hit < 0 ? (step < 0 ? hits.length - 1 : 0) : (hit + step + hits.length) % hits.length;
        index(current);
        const from = hits[current];
        editor
            .chain()
            .focus()
            .setTextSelection({ from, to: from + query.length })
            .scrollIntoView()
            .run();
    }
    function download() {
        const url = URL.createObjectURL(new Blob([editor?.getText({ blockSeparator: "\n" }) || ""], { type: "text/plain;charset=utf-8" }));
        const a = document.createElement("a");
        a.href = url;
        a.download = (title || "文本") + ".txt";
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 30000);
    }

    const save = async () => {
        if (!node || !editor || saving || !dirty || node.metadata?.locked) return;
        setSaving(true);
        try {
            const doc = getDocument();
            await onSave(node.id, title.trim() || "文本", doc.content, doc.richText);
            setDirty(false);
            message.success("文本节点已保存");
        } catch (error) {
            message.error(error instanceof Error ? error.message : "文本保存失败");
        } finally {
            setSaving(false);
        }
    };

    const close = () => {
        if (!dirty || saving) return onClose();
        modal.confirm({
            title: "放弃未保存的修改？",
            content: "关闭后，本次修改不会写回画布节点。",
            okText: "放弃修改",
            cancelText: "继续编辑",
            onOk: onClose,
        });
    };

    useEffect(() => {
        if (!open) return;
        const handleKeyDown = (event: KeyboardEvent) => {
            if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "f") {
                event.preventDefault();
                setPreview(false);
                show("find");
                return;
            }
            if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "s") return;
            event.preventDefault();
            void save();
        };
        window.addEventListener("keydown", handleKeyDown);
        return () => window.removeEventListener("keydown", handleKeyDown);
    }, [dirty, editor, node?.id, open, saving, title]);

    return (
        <AppModal
            className="canvas-text-editor-modal"
            open={open && Boolean(node)}
            title={null}
            footer={null}
            closable={false}
            destroyOnHidden
            width="100vw"
            onCancel={() => (tab ? show(undefined) : close())}
            flush
            styles={{ container: { borderRadius: 0 } }}
        >
            <section ref={root} data-canvas-keyboard-scope className="canvas-document" style={{ "--doc-size": size + "px" } as React.CSSProperties}>
                <header>
                    <button aria-label="关闭文本编辑器" onClick={close}>
                        <ChevronLeft />
                    </button>
                    <input
                        value={title}
                        onChange={(e) => {
                            setTitle(e.target.value);
                            setDirty(true);
                        }}
                        readOnly={node?.metadata?.locked}
                        placeholder="文本节点标题"
                        aria-label="文本节点标题"
                    />
                    <div className="doc-commands">
                        {markdown ? <button className="doc-view-mode" onClick={() => {
                            show(undefined);
                            setPreview(!preview);
                            if (preview) editor?.commands.focus();
                        }}>
                            {preview ? (node?.metadata?.locked ? "查看原文" : "编辑原文") : "排版预览"}
                        </button> : <button aria-label="格式" aria-pressed={tools} onClick={() => format(!tools)}>
                            <Type />
                        </button>}
                        <CanvasDocumentCopy getDocument={getDocument} />
                        <button title="查找" aria-label="查找" onClick={() => { setPreview(false); show(tab === "find" ? undefined : "find"); }}>
                            <Search />
                        </button>
                        <button title="历史记录" aria-label="历史记录" onClick={() => show(tab === "history" ? undefined : "history")}>
                            <History />
                        </button>
                        <button aria-label="撤销" disabled={!!node?.metadata?.locked || !editor?.can().undo()} onClick={() => editor?.chain().undo().run()}>
                            <Undo2 />
                        </button>
                        <button aria-label="重做" disabled={!!node?.metadata?.locked || !editor?.can().redo()} onClick={() => editor?.chain().redo().run()}>
                            <Redo2 />
                        </button>
                        <button aria-label="下载文本" title="下载" onClick={download}>
                            <Download />
                        </button>
                    </div>
                    <button className="doc-save" aria-label="保存" disabled={!dirty || saving} onClick={() => void save()}>
                        {dirty ? "保存" : "已保存"}
                    </button>
                </header>
                {tab === "find" && (
                    <div className="doc-search">
                        <input
                            autoFocus
                            placeholder="查找"
                            aria-label="查找内容"
                            value={query}
                            onChange={(e) => {
                                search(e.target.value);
                                index(-1);
                            }}
                            onKeyDown={(e) => {
                                if (e.key === "Enter") find(e.shiftKey ? -1 : 1);
                            }}
                        />
                        <span>
                            {hit + 1}/{hits.length}
                        </span>
                        <button aria-label="上一个匹配" onClick={() => find(-1)}>
                            <ChevronUp />
                        </button>
                        <button aria-label="下一个匹配" onClick={() => find(1)}>
                            <ChevronDown />
                        </button>
                        <button aria-label="关闭查找" onClick={() => show(undefined)}>
                            <X />
                        </button>
                    </div>
                )}
                {tab === "history" && (
                    <aside>
                        <strong>历史记录</strong>
                        {!node?.metadata?.textRevisions?.length && <p>暂无历史版本</p>}
                        {node?.metadata?.textRevisions?.map((entry, i) => (
                            <button
                                disabled={node?.metadata?.locked}
                                key={entry.savedAt + i}
                                title="恢复到编辑区，保存后生效"
                                onClick={() => {
                                    const isMarkdown = !entry.richText && !!canvasDocumentHTML(entry);
                                    setMarkdown(isMarkdown);
                                    setPreview(isMarkdown);
                                    editor?.commands.setContent((entry.richText as JSONContent) || plainTextDocument(entry.content));
                                    setTitle(entry.title);
                                    setDirty(true);
                                    show(undefined);
                                }}
                            >
                                <small>{new Date(entry.savedAt).toLocaleString()} · 恢复到编辑区</small>
                                <p>{entry.content}</p>
                            </button>
                        ))}
                    </aside>
                )}
                {tools && !markdown && !node?.metadata?.locked && <TextEditorToolbar editor={editor} />}
                <div className="doc-page thin-scrollbar" data-canvas-wheel-scroll>
                    <div className="mx-auto min-h-full w-full max-w-[920px] [&_.ProseMirror]:min-h-[calc(min(88dvh,840px)-126px)] [&_.ProseMirror_a]:text-blue-600 [&_.ProseMirror_a]:underline [&_.ProseMirror_blockquote]:my-4 [&_.ProseMirror_blockquote]:border-l-2 [&_.ProseMirror_blockquote]:pl-4 [&_.ProseMirror_blockquote]:opacity-70 [&_.ProseMirror_code]:rounded [&_.ProseMirror_code]:bg-black/6 [&_.ProseMirror_code]:px-1 [&_.ProseMirror_code]:py-0.5 dark:[&_.ProseMirror_code]:bg-white/8 [&_.ProseMirror_h1]:mb-4 [&_.ProseMirror_h1]:mt-6 [&_.ProseMirror_h1]:text-3xl [&_.ProseMirror_h1]:font-semibold [&_.ProseMirror_h2]:mb-3 [&_.ProseMirror_h2]:mt-5 [&_.ProseMirror_h2]:text-2xl [&_.ProseMirror_h2]:font-semibold [&_.ProseMirror_h3]:mb-2 [&_.ProseMirror_h3]:mt-4 [&_.ProseMirror_h3]:text-xl [&_.ProseMirror_h3]:font-semibold [&_.ProseMirror_hr]:my-6 [&_.ProseMirror_li]:my-1 [&_.ProseMirror_ol]:my-3 [&_.ProseMirror_ol]:list-decimal [&_.ProseMirror_ol]:pl-6 [&_.ProseMirror_p]:my-2 [&_.ProseMirror_pre]:my-4 [&_.ProseMirror_pre]:overflow-x-auto [&_.ProseMirror_pre]:rounded-md [&_.ProseMirror_pre]:bg-black/90 [&_.ProseMirror_pre]:p-4 [&_.ProseMirror_pre]:text-white [&_.ProseMirror_ul]:my-3 [&_.ProseMirror_ul]:list-disc [&_.ProseMirror_ul]:pl-6 [&_.is-editor-empty:first-child]:before:pointer-events-none [&_.is-editor-empty:first-child]:before:float-left [&_.is-editor-empty:first-child]:before:h-0 [&_.is-editor-empty:first-child]:before:text-foreground/35 [&_.is-editor-empty:first-child]:before:content-[attr(data-placeholder)]">
                        {rendered && (
                            <article className="canvas-text-body doc-preview" aria-label="文档预览" data-rich-text={rendered.html ? "" : undefined}>
                                {rendered.html ? <div dangerouslySetInnerHTML={{ __html: rendered.html }} /> : rendered.text}
                            </article>
                        )}
                        <EditorContent editor={editor} hidden={preview} data-source={markdown || undefined} />
                    </div>
                </div>

                <select className="doc-size" aria-label="文字大小" value={size} onChange={(e) => resize(+e.target.value)}>
                    {[...new Set([12, 14, 15, 16, 18, 20, 24, 28, 32, size])]
                        .sort((a, b) => a - b)
                        .map((n) => (
                            <option key={n} value={n}>
                                {n}px
                            </option>
                        ))}
                </select>
                {node && !dirty && <footer className="mw-footer">{composer?.(node, root, close)}</footer>}
            </section>
        </AppModal>
    );
}

function TextEditorToolbar({ editor }: { editor: Editor | null }) {
    const { message } = App.useApp();
    const theme = canvasThemes[useActiveTheme()];
    const [, setToolbarVersion] = useState(0);
    const [linkOpen, setLinkOpen] = useState(false);
    const [linkValue, setLinkValue] = useState("");

    useEffect(() => {
        if (!editor) return;
        const update = () => setToolbarVersion((value) => value + 1);
        editor.on("selectionUpdate", update);
        editor.on("transaction", update);
        return () => {
            editor.off("selectionUpdate", update);
            editor.off("transaction", update);
        };
    }, [editor]);

    const blockLabel = editor?.isActive("heading", { level: 1 }) ? "标题 1" : editor?.isActive("heading", { level: 2 }) ? "标题 2" : editor?.isActive("heading", { level: 3 }) ? "标题 3" : "正文";
    const alignment = editor?.isActive({ textAlign: "center" }) ? "center" : editor?.isActive({ textAlign: "right" }) ? "right" : editor?.isActive({ textAlign: "justify" }) ? "justify" : "left";
    const alignmentIcon = alignment === "center" ? <AlignCenter /> : alignment === "right" ? <AlignRight /> : alignment === "justify" ? <AlignJustify /> : <AlignLeft />;
    const applyLink = () => {
        const href = linkValue.trim();
        if (!editor) return;
        if (href && !isSafeCanvasRichTextLink(href)) {
            message.error("链接仅支持 http、https、mailto 或 tel 协议");
            return;
        }
        if (href) editor.chain().focus().extendMarkRange("link").setLink({ href }).run();
        else editor.chain().focus().unsetLink().run();
        setLinkOpen(false);
    };

    return (
        <div className="hide-scrollbar flex h-11 shrink-0 items-center gap-0.5 overflow-x-auto border-b px-2" style={{ borderColor: theme.node.stroke, background: theme.node.panel }}>
            <EditorToolButton label="撤销" onClick={() => editor?.chain().focus().undo().run()}>
                <Undo2 />
            </EditorToolButton>
            <EditorToolButton label="重做" onClick={() => editor?.chain().focus().redo().run()}>
                <Redo2 />
            </EditorToolButton>
            <ToolbarDivider />
            <Dropdown
                trigger={["click"]}
                menu={{
                    selectedKeys: [blockLabel],
                    items: ["正文", "标题 1", "标题 2", "标题 3"].map((label) => ({ key: label, label })),
                    onClick: ({ key }) =>
                        key === "正文"
                            ? editor?.chain().focus().setParagraph().run()
                            : editor
                                  ?.chain()
                                  .focus()
                                  .toggleHeading({ level: Number(key.slice(-1)) as 1 | 2 | 3 })
                                  .run(),
                }}
            >
                <button type="button" className="inline-flex h-8 shrink-0 items-center gap-1 rounded-md px-2 text-xs font-medium outline-none hover:bg-black/5 focus-visible:ring-2 dark:hover:bg-white/8" aria-label="段落格式">
                    <span>{blockLabel}</span>
                    <ChevronDown className="size-3" />
                </button>
            </Dropdown>
            <EditorToolButton label="粗体" active={Boolean(editor?.isActive("bold"))} onClick={() => editor?.chain().focus().toggleBold().run()}>
                <Bold />
            </EditorToolButton>
            <EditorToolButton label="斜体" active={Boolean(editor?.isActive("italic"))} onClick={() => editor?.chain().focus().toggleItalic().run()}>
                <Italic />
            </EditorToolButton>
            <EditorToolButton label="下划线" active={Boolean(editor?.isActive("underline"))} onClick={() => editor?.chain().focus().toggleUnderline().run()}>
                <Underline />
            </EditorToolButton>
            <EditorToolButton label="删除线" active={Boolean(editor?.isActive("strike"))} onClick={() => editor?.chain().focus().toggleStrike().run()}>
                <Strikethrough />
            </EditorToolButton>
            <ToolbarDivider />
            <Dropdown
                trigger={["click"]}
                menu={{
                    selectedKeys: [alignment],
                    items: [
                        { key: "left", icon: <AlignLeft className="size-3.5" />, label: "左对齐" },
                        { key: "center", icon: <AlignCenter className="size-3.5" />, label: "居中" },
                        { key: "right", icon: <AlignRight className="size-3.5" />, label: "右对齐" },
                        { key: "justify", icon: <AlignJustify className="size-3.5" />, label: "两端对齐" },
                    ],
                    onClick: ({ key }) => editor?.chain().focus().setTextAlign(key).run(),
                }}
            >
                <button type="button" className="inline-flex size-8 shrink-0 items-center justify-center gap-0.5 rounded-md outline-none hover:bg-black/5 focus-visible:ring-2 dark:hover:bg-white/8" aria-label="文字对齐">
                    <span className="[&_svg]:size-3.5">{alignmentIcon}</span>
                    <ChevronDown className="size-2.5" />
                </button>
            </Dropdown>
            <EditorToolButton label="无序列表" active={Boolean(editor?.isActive("bulletList"))} onClick={() => editor?.chain().focus().toggleBulletList().run()}>
                <List />
            </EditorToolButton>
            <EditorToolButton label="有序列表" active={Boolean(editor?.isActive("orderedList"))} onClick={() => editor?.chain().focus().toggleOrderedList().run()}>
                <ListOrdered />
            </EditorToolButton>
            <EditorToolButton label="引用" active={Boolean(editor?.isActive("blockquote"))} onClick={() => editor?.chain().focus().toggleBlockquote().run()}>
                <Quote />
            </EditorToolButton>
            <Popover
                open={linkOpen}
                onOpenChange={(next) => {
                    setLinkOpen(next);
                    if (next) setLinkValue(String(editor?.getAttributes("link").href || ""));
                }}
                trigger="click"
                placement="bottom"
                content={
                    <div className="flex w-72 gap-2">
                        <Input size="small" value={linkValue} placeholder="https://example.com" onChange={(event) => setLinkValue(event.target.value)} onPressEnter={applyLink} />
                        <Button size="small" type="primary" onClick={applyLink}>
                            应用
                        </Button>
                    </div>
                }
            >
                <span>
                    <EditorToolButton label="插入链接" active={Boolean(editor?.isActive("link"))} onClick={() => setLinkOpen(true)}>
                        <Link2 />
                    </EditorToolButton>
                </span>
            </Popover>
            <ToolbarDivider />
            <Tooltip title="文字颜色">
                <ColorPicker value={String(editor?.getAttributes("textStyle").color || theme.node.text)} onChangeComplete={(color) => editor?.chain().focus().setColor(color.toHexString()).run()}>
                    <button type="button" className="grid size-8 shrink-0 place-items-center rounded-md text-xs font-bold outline-none hover:bg-black/5 focus-visible:ring-2 dark:hover:bg-white/8" aria-label="文字颜色">
                        <span className="border-b-2 px-0.5" style={{ borderColor: String(editor?.getAttributes("textStyle").color || theme.node.text) }}>
                            A
                        </span>
                    </button>
                </ColorPicker>
            </Tooltip>
            <Tooltip title="高亮颜色">
                <ColorPicker value={String(editor?.getAttributes("highlight").color || "#fde68a")} onChangeComplete={(color) => editor?.chain().focus().toggleHighlight({ color: color.toHexString() }).run()}>
                    <button type="button" className="grid size-8 shrink-0 place-items-center rounded-md outline-none hover:bg-black/5 focus-visible:ring-2 dark:hover:bg-white/8" aria-label="高亮颜色">
                        <Highlighter className="size-3.5" />
                    </button>
                </ColorPicker>
            </Tooltip>
            <Dropdown
                trigger={["click"]}
                placement="bottomRight"
                menu={{
                    items: [
                        { key: "code", icon: <Code2 className="size-3.5" />, label: "行内代码" },
                        { key: "codeBlock", icon: <span className="text-[var(--fs-tiny)] font-bold">{"<>"}</span>, label: "代码块" },
                        { key: "rule", icon: <Minus className="size-3.5" />, label: "插入分隔线" },
                        { type: "divider" },
                        { key: "clear", icon: <Eraser className="size-3.5" />, label: "清除格式" },
                    ],
                    onClick: ({ key }) => {
                        if (key === "code") editor?.chain().focus().toggleCode().run();
                        else if (key === "codeBlock") editor?.chain().focus().toggleCodeBlock().run();
                        else if (key === "rule") editor?.chain().focus().setHorizontalRule().run();
                        else if (key === "clear") editor?.chain().focus().clearNodes().unsetAllMarks().run();
                    },
                }}
            >
                <button type="button" className="grid size-8 shrink-0 place-items-center rounded-md outline-none hover:bg-black/5 focus-visible:ring-2 dark:hover:bg-white/8" aria-label="更多格式">
                    <MoreHorizontal className="size-4" />
                </button>
            </Dropdown>
        </div>
    );
}

function EditorToolButton({ label, active = false, children, onClick }: { label: string; active?: boolean; children: ReactNode; onClick: () => void }) {
    const theme = canvasThemes[useActiveTheme()];
    return (
        <Tooltip title={label}>
            <button
                type="button"
                aria-label={label}
                aria-pressed={active}
                className="grid size-8 shrink-0 place-items-center rounded-md outline-none transition hover:bg-black/5 focus-visible:ring-2 dark:hover:bg-white/8 [&_svg]:size-3.5"
                style={{ background: active ? theme.toolbar.activeBg : undefined, color: active ? theme.accent.primary : undefined }}
                onClick={onClick}
            >
                {children}
            </button>
        </Tooltip>
    );
}

function ToolbarDivider() {
    return <span className="mx-1 h-5 w-px shrink-0 bg-black/10 dark:bg-white/10" />;
}

function emptyTextDocument(): JSONContent {
    return { type: "doc", content: [{ type: "paragraph" }] };
}

function plainTextDocument(content: string): JSONContent {
    if (!content) return emptyTextDocument();
    return {
        type: "doc",
        content: content.split("\n").map((line) => ({ type: "paragraph", content: line ? [{ type: "text", text: line }] : undefined })),
    };
}
