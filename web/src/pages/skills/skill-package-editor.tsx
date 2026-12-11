import { App, Button, Input, Spin } from "antd";
import { Download, FilePlus, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { AppModal } from "@/components/ui/product/app-modal";
import { reportOwnedMediaSave, saveOwnedOrBrowserBlob } from "@/services/desktop-media-save";
import { getSkillBundle, replaceSkillBundle, type Skill, type SkillPackageBundle } from "@/services/api/skills";
import { buildSkillPackageZip, editableSkillFile, skillPackageDownloadName, skillPackageFiles, type EditableSkillFile } from "./skill-package-files";
import "./skill-package-editor.css";

export function SkillPackageEditor({ skillId, onClose, onSaved }: { skillId: string; onClose: () => void; onSaved: (skill: Skill) => void }) {
    const { message, modal } = App.useApp();
    const [bundle, setBundle] = useState<SkillPackageBundle>();
    const [files, setFiles] = useState<EditableSkillFile[]>([]);
    const [path, setPath] = useState("SKILL.md");
    const [error, setError] = useState("");
    const [busy, setBusy] = useState(false);
    const [dirty, setDirty] = useState(false);
    const referenceInput = useRef<HTMLInputElement>(null);
    const templateInput = useRef<HTMLInputElement>(null);
    const active = files.find(file => file.path === path);

    useEffect(() => {
        let current = true;
        void getSkillBundle(skillId).then(async ({ bundle: loaded }) => {
            const entries = await skillPackageFiles(loaded);
            if (current) { setBundle(loaded); setFiles(entries); }
        }).catch(() => { if (current) setError("读取技能包失败，请重新打开。"); });
        return () => { current = false; };
    }, [skillId]);

    const addFiles = async (folder: "references" | "templates", inputs: File[]) => {
        if (!inputs.length) return;
        setBusy(true);
        try {
            const names = inputs.map(file => `${folder}/${file.name}`);
            if (new Set(names).size !== names.length || names.some(name => files.some(file => file.path === name))) {
                throw new Error("同一目录已有同名文件。可以先删除旧文件，再添加新文件。");
            }
            const additions = await Promise.all(inputs.map((file, index) => editableSkillFile(names[index], file)));
            setFiles(current => [...current, ...additions]);
            setPath(names[0]);
            setDirty(true);
        } catch (cause) {
            message.error(cause instanceof Error ? cause.message : "无法添加文件");
        } finally {
            setBusy(false);
        }
    };

    const finish = async (save: boolean) => {
        if (!bundle || busy) return;
        setBusy(true);
        setError("");
        try {
            const archive = await buildSkillPackageZip(bundle, files);
            if (save) {
                const { skill } = await replaceSkillBundle(skillId, bundle.versionId, archive);
                message.success("技能包已保存");
                onSaved(skill);
            } else {
                await reportOwnedMediaSave(message, saveOwnedOrBrowserBlob(skillPackageDownloadName(bundle.name), archive));
            }
        } catch (cause) {
            setError(cause instanceof Error ? cause.message : "技能包操作失败");
        } finally {
            setBusy(false);
        }
    };

    const close = () => {
        if (busy) return;
        if (!dirty) return onClose();
        modal.confirm({ title: "放弃这次编辑？", okText: "放弃编辑", cancelText: "继续编辑", onOk: onClose });
    };

    return <AppModal open title="编辑技能包" width={800} scrollBody onCancel={close}
        footer={<div className="canvas-assistant-skill-editor-footer">
            <Button disabled={!bundle || busy} icon={<Download size={15} />} onClick={() => void finish(false)}>导出当前技能包</Button>
            <Button onClick={close} disabled={busy}>关闭</Button>
            <Button type="primary" onClick={() => void finish(true)} disabled={!bundle || !dirty} loading={busy}>保存技能包</Button>
        </div>}>
        {bundle ? <>
            <div className="canvas-assistant-skill-editor-heading">
                <strong>{bundle.name}</strong>
                <Button disabled={busy} icon={<FilePlus size={15} />} onClick={() => referenceInput.current?.click()}>添加参考文件</Button>
                <Button disabled={busy} icon={<FilePlus size={15} />} onClick={() => templateInput.current?.click()}>添加模板</Button>
                <input ref={referenceInput} aria-label="选择参考文件" type="file" multiple hidden onChange={event => {
                    void addFiles("references", Array.from(event.target.files || [])); event.target.value = "";
                }} />
                <input ref={templateInput} aria-label="选择模板文件" type="file" multiple hidden onChange={event => {
                    void addFiles("templates", Array.from(event.target.files || [])); event.target.value = "";
                }} />
            </div>
            <div className="canvas-assistant-skill-editor-body">
                <nav aria-label="技能包文件">
                    {files.map(file => <button type="button" key={file.path} aria-current={path === file.path ? "true" : undefined}
                        disabled={busy} onClick={() => setPath(file.path)}>{file.path}</button>)}
                </nav>
                <div>
                    {active?.text === undefined ? <p>{active ? "此文件可随技能包导出。" : "请选择文件。"}</p> :
                        <Input.TextArea aria-label={`编辑 ${path}`} value={active.text} rows={12} disabled={busy}
                            onChange={event => {
                                const text = event.target.value;
                                setFiles(current => current.map(file => file.path === path ? { ...file, text, data: new Blob([text], { type: file.data.type }) } : file));
                                setDirty(true);
                            }} />}
                    {active && path !== "SKILL.md" ? <Button size="small" type="text" disabled={busy} icon={<Trash2 size={14} />} onClick={() => {
                        setFiles(current => current.filter(file => file.path !== path));
                        setPath("SKILL.md");
                        setDirty(true);
                    }}>从技能包移除</Button> : null}
                </div>
            </div>
        </> : !error ? <Spin aria-label="正在读取技能包" /> : null}
        {error ? <p role="alert">{error}</p> : null}
    </AppModal>;
}
