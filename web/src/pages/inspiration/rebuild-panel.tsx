import { Button, Checkbox, Select } from "antd";
import { useEffect, useRef, useState } from "react";
import { useRebuildModel } from "@/pages/inspiration/rebuild-runtime";
import { readRebuild, rebuildPrompt, type RebuildInput } from "./rebuild";
import type { LibraryState } from "./use-library";

export function RebuildPanel({ source, image, state, accept }: {
    source: RebuildInput; image?: string; state: LibraryState; accept: (value: ReturnType<typeof readRebuild>, modelLabel: string) => void;
}) {
    const { models, preferred, options, generate, loading } = useRebuildModel();
    const [chosen, choose] = useState("");
    const [visual, setVisual] = useState(false);
    const model = chosen || (models.includes(preferred) ? preferred : loading ? "" : models[0]);
    const textOnly = model?.startsWith("local-antigravity::");
    const busy = !!state.busy;
    const full = !source.body;
    const [phase, setPhase] = useState("");
    const [elapsed, setElapsed] = useState(0);
    const pending = useRef<AbortController | null>(null);
    const rebuilding = state.busy === "重建";
    useEffect(() => {
        if (!rebuilding) return;
        const start = Date.now();
        const timer = window.setInterval(() => setElapsed(Math.floor((Date.now() - start) / 1000)), 1000);
        return () => window.clearInterval(timer);
    }, [rebuilding]);
    function rebuild() {
        if (busy || !models.includes(model)) return;
        setElapsed(0);
        setPhase("等待模型返回文档");
        void state.run("重建", async () => {
            const controller = new AbortController();
            pending.current = controller;
            try {
                const text = await generate(model, rebuildPrompt(source), visual && !textOnly ? image : undefined, setPhase, controller.signal);
                controller.signal.throwIfAborted();
                accept(readRebuild(text, source), options.find(o => o.value === model)?.label || model);
            } catch (error) {
                if (controller.signal.aborted) throw new Error("已停止等待重建结果，未安装新内容。");
                throw error;
            } finally { pending.current = null; }
        });
    }
    return <section aria-label="智能重建" style={{ padding: 16, border: "1px solid #8885", borderRadius: 14, display: "grid", gap: 12 }}>
        <strong>{full ? "网页未提供技能正文" : "缺少 " + source.paths.length + " 份参考文件"}</strong>
        <p>{full ? "可根据简介和输入要求独立编写正文与参考文件。" : "保留已读取的正文和文件，仅重建缺失的参考文件。"}
            点击后将把所示材料提交给选中的模型，可能消耗额度。重建结果会标记来源，预览后再决定是否安装。</p>
        {image && textOnly && <p>本机反重力仅接收文字，本次不会发送示例图。</p>}
        {image && !textOnly && <Checkbox checked={visual} disabled={busy || !model} onChange={e => setVisual(e.target.checked)}>同时发送示例图（需模型支持图片）</Checkbox>}
        {loading && <p>正在读取本机模型，也可以直接选择列表中的模型。</p>}
        {!loading && !models.length && <p>请连接本机 Codex、Antigravity 或配置对话模型。</p>}
        {rebuilding && <p><span role="status">{phase}</span> · 已用 {Math.floor(elapsed / 60)} 分 {elapsed % 60} 秒{elapsed >= 300 && " · 仍在等待文档，请勿重复提交"}</p>}
        <div className="inspiration-source flex-wrap">
            <Select aria-label="重建模型" showSearch={{ optionFilterProp: "label" }} virtual={false} style={{ flex: 1, minWidth: 160 }} disabled={busy} loading={loading} value={model || undefined} placeholder="选择对话模型"
                options={options} onChange={value => { choose(value); setVisual(false); }}/>
            {rebuilding && <Button onClick={() => pending.current?.abort()}>停止等待</Button>}
            <Button type="primary" loading={state.busy === "重建"} disabled={busy || !models.includes(model) || !source.name.trim()}
                onClick={rebuild}>{full ? "重建 Skill" : "重建缺失文件"}</Button>
        </div>
    </section>;
}
