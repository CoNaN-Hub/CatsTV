import { useId, useMemo, useRef, useState, type ComponentRef, type ReactNode } from "react";
import { Button, Input, Segmented, Select } from "antd";
import { Brush, WandSparkles } from "lucide-react";

import { ImageMaskSelectionDialog } from "@/components/canvas/canvas-node-mask-edit-dialog";
import { ModelPicker } from "@/components/model-picker";
import { TRY_ON_BATCH_PROMPT } from "@/lib/canvas/canvas-batch-table";
import { resolveModelGenerationDefaults } from "@/lib/model-selection";
import { useVisualToolModels } from "@/services/tool-generation/visual-models";
import { useEffectiveToolConfig } from "@/services/tool-generation/model-policy";
import { imageToolModelConfig } from "./tools-ai-models";
import { ToolImageEditIngredients, type ToolImageReferenceDraft } from "./tool-image-ai-ingredients";
import { removeToolImageReferenceMention, runToolImageEdit, toolImageReferenceError, TOOL_IMAGE_REFERENCE_LIMIT } from "./tool-image-ai-runtime";
import type { AiToolControlsProps } from "./tools-ai-contract";
import "./tool-image-ai.css";

const productModes = {
    tryOn: { label: "虚拟试穿", primary: "人物图", reference: "服装图", limit: 1, prompt: TRY_ON_BATCH_PROMPT },
    multi: { label: "多图编辑", primary: "原图", reference: "参考图", limit: 3,
        prompt: "以 @图片1 为主体，按指令将参考素材中的商品融入画面，保持商品形状、材质、包装和文字一致。" },
    holding: { label: "手持产品", primary: "人物图", reference: "产品图", limit: 1,
        prompt: "让 @图片1 中的人物自然手持 @图片2 中的产品。保留人物身份和构图，保留商品的形状、包装、文字与材质，确保手与商品正确接触，统一光线和阴影。" },
};

export function ToolImageAi({ source, previewUrl, originCanvasId, sourceNodeId, busy, run, masked, product, previewError, sourceControls, onChooseFile, onClearSource, onBrowseSource }: AiToolControlsProps & {
    masked: boolean;
    product?: boolean;
    previewError?: string;
    sourceControls?: ReactNode;
    onChooseFile?: (file: File) => void;
    onClearSource?: () => void;
    onBrowseSource?: () => void;
}) {
    const config = useEffectiveToolConfig();
    const promptId = useId();
    const [prompt, setPrompt] = useState("");
    const composerRef = useRef<ComponentRef<typeof Input.TextArea>>(null);
    const [references, setReferences] = useState<ToolImageReferenceDraft[]>([]);
    const [productMode, setProductMode] = useState<keyof typeof productModes>("tryOn");
    const [preferredModel, setPreferredModel] = useState("");
    const [maskSession, setMaskSession] = useState<string>();
    const [selection, setSelection] = useState<{ sourceKey: string; dataUrl: string }>();
    const sourceKey = `${source?.resourceId ?? ""}\u0000${source?.url ?? ""}`;
    const maskDataUrl = masked && selection?.sourceKey === sourceKey ? selection.dataUrl : "";
    const mode = product ? productModes[productMode] : undefined;
    const limit = mode?.limit ?? TOOL_IMAGE_REFERENCE_LIMIT;
    const imageCount = 1 + (masked ? 0 : Math.max(mode ? 1 : 0, references.length));
    const { pickerConfig, requirements } = useMemo(() => imageToolModelConfig(config, imageCount, masked), [config, imageCount, masked]);
    const { models, loading } = useVisualToolModels(masked ? "mask" : "redraw", imageCount);
    const choices = models.filter(item => item.id.startsWith("tool-local:") || (masked && !item.supportsMask) || pickerConfig.models.includes(item.id));
    const selected = preferredModel ? choices.find(item => item.id === preferredModel) : loading ? undefined : choices[0];
    const model = selected?.id ?? "";
    const guided = masked && selected && !selected.supportsMask;
    const validSource = source?.kind === "image" && Boolean(previewUrl);
    const missingReference = !masked && toolImageReferenceError(prompt, imageCount);
    const productInputError = mode && (references.length < 1 ? `请添加${mode.reference}` : references.length > limit ? `当前模式最多使用 ${limit} 张${mode.reference}` : "");
    const canRun = validSource && model && (mode || prompt.trim()) && !productInputError && !missingReference && (!masked || maskDataUrl) && !busy;

    const submit = () => {
        if (!source || !canRun) return;
        const generationConfig = {
            ...config,
            ...(guided || model.startsWith("tool-local:") ? {} : resolveModelGenerationDefaults(config, model, "image", { count: "1" }, config)),
            model,
            imageModel: model,
        };
        run((context) => runToolImageEdit({
            source, prompt: mode ? [mode.prompt, prompt.trim()].filter(Boolean).join("\n") : prompt,
            config: generationConfig, toolModel: selected, maskDataUrl, originCanvasId, sourceNodeId, taskSource: mode ? "tool-product-composite" : undefined,
            references: masked ? [] : references.map((reference) => reference.source),
        }, context));
    };

    const modelPicker = (
        <div className="tools-number-field">
            <span className={masked ? undefined : "tools-instruction-model-label"}>图片模型</span>
            {choices.some(item => !pickerConfig.models.includes(item.id)) ? <Select showSearch optionFilterProp="label" style={{ width: "100%" }}
                value={model || undefined} placeholder="选择图片模型" disabled={busy} onChange={setPreferredModel}
                options={choices.map(item => ({ value:item.id, label:item.label }))} /> : <ModelPicker config={pickerConfig} showConfiguredModelName value={model} onChange={setPreferredModel} capability="image"
                requirements={requirements} fullWidth placeholder="选择图片模型" />}
            {guided && <small>选区将标注在参考图上，完成后还原选区外的像素。</small>}
            {!model ? <small role="status">{loading ? "正在检测可用的改图模型…" : preferredModel && choices.length ? "原模型不适用于当前输入，请重新选择。"
                : imageCount > 1 ? `当前没有支持 ${imageCount} 张输入图片的模型，请检查模型设置。` : "请接入支持参考图编辑的模型。"}</small> : null}
        </div>
    );
    const promptField = (
        <label className="tools-number-field" htmlFor={promptId}>
            <span className={masked ? undefined : "sr-only"}>修改要求</span>
            <Input.TextArea ref={composerRef} id={promptId} value={prompt} onChange={(event) => setPrompt(event.target.value)}
                placeholder={masked ? "描述选区需要如何修改" : mode ? "补充合图要求（可选）" : "描述修改要求，点击编号或输入 @ 引用图片"}
                autoSize={{ minRows: 3, maxRows: 6 }} disabled={busy}
                aria-invalid={Boolean(missingReference)} />
        </label>
    );
    const submitButton = (
        <Button type="primary" icon={<WandSparkles size={16} aria-hidden="true" />} loading={busy} disabled={!canRun} onClick={submit}>
            {masked ? "开始重绘" : mode ? "开始商品合图" : "开始改图"}
        </Button>
    );
    const insertReference = (slot: number) => {
        const field = composerRef.current?.resizableTextArea?.textArea;
        const from = field?.selectionStart ?? prompt.length;
        const to = field?.selectionEnd ?? from;
        const prefix = from > 0 && !/\s/u.test(prompt[from - 1]) ? " " : "";
        const addition = `${prefix}@图片${slot} `;
        setPrompt(`${prompt.slice(0, from)}${addition}${prompt.slice(to)}`);
        requestAnimationFrame(() => {
            if (!field?.isConnected) return;
            field.focus();
            field.setSelectionRange(from + addition.length, from + addition.length);
        });
    };

    if (!masked) return <div className="tools-instruction-workspace">
        <ToolImageEditIngredients source={source} previewUrl={previewUrl} previewError={previewError} sourceControls={sourceControls}
            primaryLabel={mode?.primary} referenceLabel={mode?.reference} limit={limit}
            intro={mode && <Segmented aria-label="创作模式" disabled={busy} value={productMode} onChange={setProductMode}
                options={Object.entries(productModes).map(([value, item]) => ({ value: value as keyof typeof productModes, label: item.label }))} />}
            onChooseFile={onChooseFile} onClearSource={onClearSource} onBrowseSource={onBrowseSource} references={references} busy={busy}
            onAdd={(items) => setReferences((previous) => [...previous, ...items.slice(0, Math.max(0, limit - previous.length))])}
            onRemove={(index) => {
                setReferences((previous) => previous.filter((_, i) => i !== index));
                setPrompt((previous) => removeToolImageReferenceMention(previous, index + 2));
            }}
            onInsert={insertReference} />
        <section className="tools-instruction-composer" aria-label="改图指令">
            {promptField}
            {missingReference ? <p className="tools-error" role="status">{missingReference}</p> : null}
            {mode && source && productInputError ? <p className="tools-error" role="status">{productInputError}</p> : null}
            <div className="tools-instruction-composer-actions">
                {modelPicker}
                {submitButton}
            </div>
        </section>
    </div>;

    return <>
        {modelPicker}
        {promptField}
        {masked ? <Button icon={<Brush size={16} aria-hidden="true" />} disabled={!validSource || busy}
            onClick={() => setMaskSession(sourceKey)}>{maskDataUrl ? "编辑已涂抹区域" : "涂抹重绘区域"}</Button> : null}
        {submitButton}
        {masked && validSource && maskSession === sourceKey ? <ImageMaskSelectionDialog key={previewUrl} imageUrl={previewUrl}
            initialMask={maskDataUrl} onCancel={() => setMaskSession(undefined)} onConfirm={(dataUrl) => {
                setSelection({ sourceKey, dataUrl });
                setMaskSession(undefined);
            }} /> : null}
    </>;
}
