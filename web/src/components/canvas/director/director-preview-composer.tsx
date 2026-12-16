import { Input } from "antd";
import { ArrowUp, ImagePlus, Square } from "lucide-react";

type Props = {
    prompt: string;
    onPromptChange: (prompt: string) => void;
    intent?: "shot" | "scene";
    onAddReference?: () => void;
    onSubmit?: () => void;
    onStop?: () => void;
    submitting?: boolean;
    submitUnavailable?: boolean;
};

export function DirectorPreviewComposer({ prompt, onPromptChange, intent = "shot", onAddReference, onSubmit, onStop, submitting = false, submitUnavailable = false }: Props) {
    const sceneIntent = intent === "scene";
    const disabled = submitUnavailable || !prompt.trim() || !onSubmit;
    return (
        <div className={`director-preview-composer${sceneIntent ? " director-scene-composer" : ""}`} role="group" aria-label={sceneIntent ? "场景描述" : "镜头意图"}>
            <Input.TextArea
                aria-label={sceneIntent ? "场景描述" : "当前镜头意图"}
                data-canvas-no-zoom
                autoSize={{ minRows: 1, maxRows: 3 }}
                value={prompt}
                readOnly={submitting}
                placeholder={sceneIntent ? "描述场景，让 Agent 搭建" : "选中一个元素或机位，描述当前镜头的动作与叙事意图…"}
                onChange={(event) => onPromptChange(event.target.value)}
                onKeyDown={(event) => {
                    if (!sceneIntent || event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing || event.keyCode === 229) return;
                    event.preventDefault();
                    if (!disabled && !submitting && !event.repeat) onSubmit?.();
                }}
            />
            {sceneIntent ? <div className="director-scene-composer-actions">
                <button type="button" data-canvas-no-zoom aria-label="添加场景参考图片" title="上传图片并作为场景参考立牌添加" disabled={submitting || !onAddReference} onMouseDown={(event) => event.preventDefault()} onClick={onAddReference}><ImagePlus aria-hidden /></button>
                <button type="button" data-canvas-no-zoom
                    aria-label={submitting ? "停止等待搭景" : "让 Agent 搭建场景"}
                    title={submitting ? "停止等待，后续结果不会应用到场景" : "按回车搭景，Shift + 回车换行"}
                    disabled={submitting ? !onStop : disabled}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={submitting ? onStop : onSubmit}
                >{submitting ? <Square aria-hidden fill="currentColor" /> : <ArrowUp aria-hidden />}</button>
            </div> : null}
        </div>
    );
}
