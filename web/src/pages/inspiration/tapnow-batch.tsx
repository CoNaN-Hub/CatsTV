import { useState } from "react";
import { Button } from "antd";
import { AppModal } from "@/components/ui/product/app-modal";
import { installSkillUpload } from "@/services/api/skills";
import { pastedFile } from "./pasted-files";
import type { LibraryState } from "./use-library";
import type { parseTapNow } from "./tapnow-library";

export function TapNowBatch({ entries, state, back, done }: {
    entries: ReturnType<typeof parseTapNow>; state: LibraryState; back: () => void; done: () => void;
}) {
    const [current, setCurrent] = useState("");
    const stored = new Set(state.stored.map(s => s.skillName));
    const pending = entries.filter(e => !stored.has(e.name));
    function submit() {
        void state.run("安装", async () => {
            for (const entry of pending) {
                setCurrent(entry.name);
                const { skill } = await installSkillUpload({
                    file: await pastedFile(entry.body, entry.refs), sourceType: entry.refs.length ? "zip" : "markdown",
                    name: entry.name, description: entry.description, tag: "creative", isPrivate: true,
                });
                await state.addLocal(skill, { provider: "tapnow", author: "TapNow", tags: entry.refs.length ? ["适配版"] : ["网页正文"] });
            }
            done();
        });
    }
    return <AppModal open title="核对 TapNow 技能" width={760} scrollBody onCancel={back}
        closable={!state.busy} keyboard={!state.busy} maskClosable={!state.busy} footer={<>
            <Button disabled={!!state.busy} onClick={back}>返回</Button>
            {pending.length ? <Button type="primary" disabled={!state.canInstall || !!state.busy} onClick={submit}>安装 {pending.length} 个技能</Button>
                : <Button onClick={done}>查看本机技能</Button>}
        </>}>
        <p>网页正文 {entries.length} 份 · Cat’s TV 适配参考文档 {entries.reduce((sum, e) => sum + e.refs.length, 0)} 份</p>
        <p>仅安装到私人技能库。跳过已保存的同名技能，保留本机修改。</p>
        <div style={{ maxHeight: "50dvh", overflow: "auto" }}>
            {entries.map(e => <details key={e.name} style={{ padding: "7px 0" }}>
                <summary style={{ cursor: "pointer" }}>{e.name} · {e.refs.length} 份参考文档 {stored.has(e.name) && "· 已保存"}</summary>
                {[{ path: "SKILL.md", body: e.body }, ...e.refs].map(f => <details key={f.path}>
                    <summary>{f.path}</summary><pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{f.body}</pre>
                </details>)}
            </details>)}
        </div>
        {entries.some(e => e.omitted.length > 0) && <p>未包含平台文件 {[...new Set(entries.flatMap(e => e.omitted))].join("、")}</p>}
        {current && <p role="status">{current}</p>}
        {state.notice && <p role="alert">{state.notice}</p>}
    </AppModal>;
}
