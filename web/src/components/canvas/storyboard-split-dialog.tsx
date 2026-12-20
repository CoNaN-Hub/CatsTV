import { App, Button, Select } from "antd";
import { Send, Upload } from "lucide-react";
import { useMemo, useRef, useState, type CSSProperties } from "react";

import { CanvasResourceMentionTextarea } from "@/components/canvas/canvas-resource-mention-textarea";
import { ModelPicker } from "@/components/model-picker";
import { Tooltip } from "@/components/ui/base/tooltip";
import { AppModal } from "@/components/ui/product/app-modal";
import { hasConnectedStoryboardSourceText } from "@/lib/canvas/canvas-project-domain";
import { buildGenerationConfig } from "@/lib/canvas/canvas-project-generation";
import { extractScriptDocumentText, SCRIPT_DOCUMENT_ACCEPT } from "@/lib/canvas/script-document-import";
import { canvasThemes } from "@/lib/canvas-theme";
import { navigateToSettings } from "@/lib/settings-navigation";
import { useEffectiveConfig } from "@/stores/use-config-store";
import { useActiveTheme } from "@/stores/canvas/use-canvas-theme-store";
import type { StoryboardShotCount, StoryboardShotDuration } from "@/types/canvas";
import type { ScriptNodeProps } from "./canvas-script-node";

type SplitProps = Pick<ScriptNodeProps, "node" | "nodes" | "mentionReferences" | "onPromptChange" | "onGenerateScript" | "onModelChange" | "onShotDurationChange" | "onShotCountChange" | "workspaceMode"> & { onClose: () => void };

export function StoryboardSplitDialog({ node, nodes, mentionReferences, onPromptChange, onGenerateScript, onModelChange, onShotDurationChange, onShotCountChange, workspaceMode, onClose }: SplitProps) {
    const { message } = App.useApp();
    const theme = canvasThemes[useActiveTheme()];
    const generationConfig = buildGenerationConfig(useEffectiveConfig(), node, "text");
    const simpleMode = workspaceMode === "simple";
    const [prompt, setPrompt] = useState(node.metadata?.composerContent || "");
    const shotDuration = node.metadata?.storyboardShotDuration || "auto";
    const shotCount = node.metadata?.storyboardShotCount || "auto";
    const scriptFileInputRef = useRef<HTMLInputElement>(null);
    const openScriptFilePicker = () => scriptFileInputRef.current?.click();
    const handleScriptFileChange = async (file?: File | null) => {
        if (!file) return;
        try {
            const result = await extractScriptDocumentText(file);
            setPrompt(result.content);
            onPromptChange(result.content);
            message?.success?.(`已导入剧本「${result.title}」`);
        } catch (error) {
            message?.error?.(error instanceof Error ? error.message : "导入剧本文件失败");
        }
    };
    const hasConnectedSourceText = useMemo(
        () => hasConnectedStoryboardSourceText(mentionReferences, nodes),
        [mentionReferences, nodes],
    );
    const canSubmitPrompt = Boolean(prompt.trim() || hasConnectedSourceText) && node.metadata?.status !== "loading";
    const submitPrompt = () => {
        if (!canSubmitPrompt) return;
        onGenerateScript(prompt.trim());
        onClose();
    };
    return (
        <AppModal open title="按剧本拆镜" onCancel={onClose} footer={null} width={650} scrollBody>
            <div className="grid gap-3" data-canvas-keyboard-scope>
                <input ref={scriptFileInputRef} type="file" accept={SCRIPT_DOCUMENT_ACCEPT} hidden onChange={event => {
                    const file = event.currentTarget.files?.[0];
                    event.currentTarget.value = "";
                    void handleScriptFileChange(file);
                }} />
                <div className="flex flex-wrap gap-2 items-center">
                    <Button icon={<Upload size={14} />} onClick={openScriptFilePicker}>导入剧本</Button>
                    <span className="text-xs text-[var(--user-ink-muted)]">支持 .docx、.txt 和 .md</span>
                </div>
                <CanvasResourceMentionTextarea
                    rows={6}
                    references={mentionReferences}
                    aria-label="分镜剧情与项目设定"
                    containerClassName="h-40"
                    className="thin-scrollbar h-full min-h-0 w-full touch-pan-y resize-none overflow-y-auto overflow-x-hidden overscroll-contain rounded-md border bg-transparent px-3 py-2 text-sm leading-5 outline-none transition placeholder:opacity-45 focus:ring-1"
                    style={{ borderColor: theme.node.stroke, color: theme.node.text, "--tw-ring-color": theme.node.muted } as CSSProperties}
                    value={prompt}
                    placeholder="输入剧本或剧情，以及总时长等要求，自动拆分为镜头"
                    onChange={(value) => {
                        setPrompt(value);
                        onPromptChange(value);
                    }}
                    onKeyDown={(event) => {
                        if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                            event.preventDefault();
                            submitPrompt();
                        }
                    }}
                    onMouseDown={(event) => event.stopPropagation()}
                    onPointerDown={(event) => event.stopPropagation()}
                    onWheel={(event) => event.stopPropagation()}
                />
                <div className="flex min-w-0 flex-wrap items-center justify-end gap-2" onMouseDown={(event) => event.stopPropagation()} onPointerDown={(event) => event.stopPropagation()}>
                    <Tooltip title="脚本生成需要文本理解与结构化输出能力，仅展示文本模型；视频/图片模型无法生成分镜表" placement="topLeft">
                        <div className="mr-auto min-w-36 max-w-56 flex-1">
                            <ModelPicker variant="canvas"
                                className="!h-7 !w-full !min-w-0 !text-[var(--fs-tiny)] !font-normal [&_img]:!size-3 [&_.lucide]:!size-3"
                                fullWidth
                                config={generationConfig}
                                value={generationConfig.model}
                                capability="text"
                                placeholder="选择文本模型"

                                onChange={onModelChange}
                                onMissingConfig={() => navigateToSettings({ continueCreation: true })}
                            />
                        </div>
                    </Tooltip>
                    {simpleMode ? (
                        <span className="text-[var(--fs-label)]" style={{ color: theme.node.muted }}>
                            自动拆分 · 时长自动
                        </span>
                    ) : (
                        <Select<StoryboardShotCount>
                            className="min-w-24"
                            size="small"
                            value={shotCount}
                            disabled={node.metadata?.status === "loading"}
                            options={[{ value: "auto", label: "自动拆分" }, ...Array.from({ length: 10 }, (_, index) => ({ value: String(index + 1) as StoryboardShotCount, label: `${index + 1} 镜` }))]}
                            popupMatchSelectWidth={false}
                            onChange={onShotCountChange}
                        />
                    )}
                    {simpleMode ? null : (
                        <Select<StoryboardShotDuration>
                            className="min-w-24"
                            size="small"
                            value={shotDuration}
                            disabled={node.metadata?.status === "loading"}
                            options={[
                                { value: "auto", label: "单镜时长自动" },
                                { value: "5", label: "每镜 5 秒" },
                                { value: "10", label: "每镜 10 秒" },
                                { value: "15", label: "每镜 15 秒" },
                                { value: "30", label: "每镜 30 秒" },
                            ]}
                            popupMatchSelectWidth={false}
                            onChange={onShotDurationChange}
                        />
                    )}
                    <Button
                        shape="circle"
                        aria-label="生成分镜"
                        icon={<Send className="size-4" />}
                        disabled={!canSubmitPrompt}
                        loading={node.metadata?.status === "loading"}
                        style={{ background: theme.toolbar.itemHover, borderColor: theme.node.stroke, color: theme.node.text }}
                        onMouseDown={(event) => event.stopPropagation()}
                        onClick={submitPrompt}
                    />
                </div>
                {node.metadata?.storyboard?.rows.length ? <p className="text-xs text-[var(--user-ink-muted)]">生成后将替换表内镜头，保留已有媒体。</p> : null}
            </div>
        </AppModal>
    );
}
