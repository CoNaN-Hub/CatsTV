import { useState } from "react";
import { useVisualToolModels } from "@/services/tool-generation/visual-models";
// The later submit goes through the ordinary canvas node. A tool-only adapter
// (e.g. an edit-only CLI endpoint) isn't necessarily offered by that node.
export function useReferenceEditModel() {
    const catalog = useVisualToolModels("redraw");
    const [choice, select] = useState("");
    const models = catalog.models.filter(model => !("provider" in model) || model.canvasReference);
    const current = choice ? models.find(item => item.id === choice) : catalog.loading ? undefined : models[0];
    const detail = catalog.loading ? "正在检查参考图支持…" : choice ? "原模型不可用，请重新选择" : "请连接支持参考图的模型";
    const picker = <span className="flex min-w-0 items-center gap-1 text-xs">
        <select aria-label="图片编辑模型" className="min-w-0 max-w-full truncate" value={current?.id ?? ""}
            disabled={!models.length} onChange={e => select(e.target.value)}>
            {!current && <option value="" disabled>{detail}</option>}
            {models.map(model => <option key={model.id} value={model.id}>{model.label}</option>)}
        </select>
        {!catalog.loading && (!models.length || catalog.issue) && <button type="button" className="shrink-0" onClick={catalog.refresh}>刷新</button>}
    </span>;
    return { current, picker };
}
