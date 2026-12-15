import { App, Button, Checkbox, Select } from "antd";
import { useState } from "react";
import { AppModal } from "@/components/ui/product/app-modal";
import { scopedStorageKey } from "@/lib/user-scope";
import type { AssistantTurn } from "@/services/api/agent-assistant";
import { getResourceBlob } from "@/services/api/resources";
import { listLocalSkills } from "@/services/api/skills";
import type { CanvasNodeData } from "@/types/canvas";
import type { Library } from "../inspiration/catalog";

export function SaveSkillImage({ turn, node }: { turn: AssistantTurn; node: CanvasNodeData }) {
    const { message } = App.useApp();
    const [open, show] = useState(false);
    const [busy, setBusy] = useState(false);
    const [target, choose] = useState<string>();
    const [cover, setCover] = useState(false);
    const [example, setExample] = useState(false);
    const pins = [...new Map([...(turn.skills || []), ...(turn.supplementInputs || []).flatMap(i => i.skills || [])]
        .map(s => [s.skillId, s])).values()];
    const storage = node.metadata?.storageKey;
    if (!pins.length || !storage) return null;
    const skillId = target || (pins.length === 1 ? pins[0].skillId : undefined);
    async function save() {
        if (busy || !skillId || !storage || (!cover && !example)) return;
        setBusy(true);
        try {
            const key = scopedStorageKey("inspiration-v1");
            const [{ db }, { collectIdeas, emptyLibrary, installedSkill }, { resizeCover }, skills, blob] = await Promise.all([
                import("../inspiration/use-library"), import("../inspiration/catalog"), import("../inspiration/cover"),
                listLocalSkills(), getResourceBlob(storage),
            ]);
            if (!blob) throw Error("无法读取生成的图片");
            const image = await resizeCover(blob);
            const library = await db.getItem<Library>(key) || emptyLibrary;
            const skill = skills.find(s => s.skillId === skillId && s.isInstalled !== false);
            if (!skill) throw Error("这个 Skill 已卸载，请先重新安装");
            const item = collectIdeas(library, skills).find(i => installedSkill(i, [skill]));
            const id = item?.id || "local/" + skillId;
            const next = { ...library };
            if (!item) next.imports = [...new Set([...library.imports, skillId])];
            if (cover) next.covers = { ...library.covers, [id]: image };
            if (example) {
                const prompt = node.metadata?.prompt || turn.userText;
                const entry = { id: storage, title: node.title || "创作示例", image, prompt };
                next.examples = { ...library.examples, [id]: [entry, ...(library.examples?.[id] || []).filter(e => e.id !== storage)] };
            }
            await db.setItem(key, next);
            show(false);
            message.success("已保存到「" + skill.skillName + "」");
        } catch (e) {
            message.error(e instanceof Error ? e.message : "保存失败，请检查浏览器存储");
        } finally { setBusy(false); }
    }
    return <>
        <button type="button" onClick={() => { choose(undefined); setCover(false); setExample(false); show(true); }}>保存到 Skill</button>
        {open && <AppModal open title="保存到 Skill" width={420} onCancel={() => show(false)} closable={!busy} maskClosable={!busy} keyboard={!busy}
            footer={<><Button disabled={busy} onClick={() => show(false)}>取消</Button>
                <Button type="primary" loading={busy} disabled={!skillId || (!cover && !example)} onClick={save}>保存</Button></>}>
            <div style={{ display: "grid", gap: 16 }}>
                <Select aria-label="目标 Skill" disabled={busy} placeholder="选择本轮使用的 Skill" value={skillId} onChange={choose}
                    options={pins.map(s => ({ value: s.skillId, label: s.skillName || s.skillId }))}/>
                <Checkbox disabled={busy} checked={cover} onChange={e => setCover(e.target.checked)}>设为 Skill 封面（替换当前封面）</Checkbox>
                <Checkbox disabled={busy} checked={example} onChange={e => setExample(e.target.checked)}>保存为创作示例（图片和提示词）</Checkbox>
                <small>保存在当前浏览器的灵感库中，不修改技能正文。</small>
            </div>
        </AppModal>}
    </>;
}
