import { useEffect, useRef, useState } from "react";
import localforage from "localforage";
import { useNavigate } from "react-router";
import { scopedStorageKey } from "@/lib/user-scope";
import { addSkill, discoverGitHubSkills, getSkill, installGitHubSkill, installSkillUpload, listLocalSkills, type Skill } from "@/services/api/skills";
import { http } from "@/services/api/request";
import { createWorkspaceCanvasProject } from "@/services/workspace-project-repository";
import { saveAssistantInputDraft } from "@/services/assistant-attachments";
import { collectIdeas, emptyLibrary, installedSkill, type Attribution, type Idea, type Library, type Source } from "./catalog";

export const db = localforage.createInstance({ name: "cats-inspiration", storeName: "libraries" });
const urls = import.meta.glob<string>("./packs/*.zip", { query: "?url&no-inline", import: "default", eager: true });

export async function getPack(item: Idea) {
    const url = urls["./packs/" + item.pack + ".zip"];
    if (!url) throw new Error("本机技能包缺失");
    const { data } = await http.raw<Blob>({ method: "get", baseURL: "", url, responseType: "blob" });
    return data;
}

async function install(item: Idea) {
    if (item.pack) {
        const data = await getPack(item);
        return installSkillUpload({ file: new File([data], item.pack + ".zip", { type: "application/zip" }),
            sourceType: "zip", name: item.title, description: item.description, tag: "creative", isPrivate: true });
    }
    if (item.localId) throw new Error("本机技能已移除");
    return installGitHubSkill({ url: "https://github.com/" + item.repo, ref: item.commit, subdir: item.path,
        tag: "creative", isPrivate: true, autoUpdate: false });
}

function describe(error: unknown) { return error instanceof Error ? error.message : "操作失败，请重试"; }

export function useLibrary() {
    const [storageKey] = useState(() => scopedStorageKey("inspiration-v1"));
    const [library, setLibrary] = useState<Library>(emptyLibrary);
    const latest = useRef(library);
    const [ready, setReady] = useState(false);
    const [skills, setSkills] = useState<Skill[]>([]);
    const [skillError, setSkillError] = useState("");
    const [loaded, setLoaded] = useState(false);
    const [reload, setReload] = useState(0);
    const [busy, setBusy] = useState("");
    const active = useRef(false);
    const [notice, setNotice] = useState("");
    const stop = useRef(false);
    function stopBatch() { stop.current = true; setNotice("正在完成当前安装，之后将停止"); }
    const navigate = useNavigate();

    useEffect(() => {
        let live = true;
        db.getItem<Library>(storageKey).then(saved => {
            if (live) { latest.current = saved || emptyLibrary; setLibrary(latest.current); setReady(true); }
        }).catch(() => { if (live) setNotice("灵感库无法读取，请检查浏览器存储后重新打开"); });
        return () => { live = false; };
    }, [storageKey]);

    useEffect(() => {
        let live = true;
        listLocalSkills().then(data => {
            if (live) { setSkills(data); setLoaded(true); setSkillError(""); }
        }).catch(err => { if (live) setSkillError(describe(err)); });
        return () => { live = false; };
    }, [reload]);

    async function run(label: string, action: () => Promise<void>) {
        if (active.current || !ready) return;
        active.current = true;
        setBusy(label);
        setNotice("");
        stop.current = false;
        try { await action(); }
        catch (err) { setNotice(describe(err)); }
        finally { active.current = false; setBusy(""); }
    }

    async function change(next: Library) {
        await db.setItem(storageKey, next);
        latest.current = next;
        setLibrary(next);
    }

    function removeExample(id: string, exampleId: string) {
        return run("移除示例", async () => {
            const library = latest.current;
            const examples = { ...library.examples };
            examples[id] = (examples[id] || []).filter(item => item.id !== exampleId);
            await change({ ...library, examples });
        });
    }

    function editCover(id: string, read?: () => Promise<string>) {
        return run("封面", async () => {
            const covers = { ...library.covers };
            if (read) covers[id] = await read();
            else delete covers[id];
            await change({ ...library, covers });
        });
    }

    function favorite(id: string) {
        const ids = library.favorites;
        return run("收藏", () => change({ ...library, favorites: ids.includes(id) ? ids.filter(i => i !== id) : [...ids, id] }));
    }

    function record(skill: Skill) {
        setSkills(prev => [skill, ...prev.filter(s => s.skillId !== skill.skillId)]);
    }

    function addLocal(skill: Skill, credit?: Attribution) {
        record(skill);
        const library = latest.current;
        return change({ ...library, credits: credit ? { ...library.credits, [skill.skillId]: credit } : library.credits, imports: [...new Set([...library.imports, skill.skillId])] });
    }

    function saveSource(source: Source, done: () => void) {
        return run("添加来源", async () => {
            await change({ ...library, sources: [source, ...library.sources.filter(s => s.url !== source.url)] });
            done();
        });
    }

    function removeSource(url: string) {
        return run("移除", () => change({ ...library, sources: library.sources.filter(s => s.url !== url) }));
    }

    function sync() {
        return run("同步", async () => {
            const failures: string[] = [];
            const sources: Source[] = [];
            for (const source of library.sources) {
                try {
                    const catalog = await discoverGitHubSkills(source.url);
                    sources.push({ ...catalog, url: source.url, checked: Date.now() });
                } catch {
                    sources.push(source);
                    failures.push(source.repo);
                }
            }
            await change({ ...library, sources });
            if (failures.length) setNotice(failures.join("、") + " 同步失败，已保留上次目录");
            else setNotice("来源目录已同步，已安装版本保持不变");
        });
    }

    function installOrRestore(item: Idea) {
        const stored = installedSkill(item, skills);
        return stored ? addSkill(stored.skillId) : install(item);
    }

    function add(items: Idea[], done?: () => void) {
        return run("安装", async () => {
            let count = 0;
            let imports = library.imports;
            for (const item of items) {
                if (stop.current) break;
                if (installedSkill(item, installed)) continue;
                setNotice("正在安装 " + (count + 1) + " / " + items.length + " · " + item.title);
                try {
                    const { skill } = await installOrRestore(item);
                    record(skill);
                    count++;
                    if (!ideas.some(idea => installedSkill(idea, [skill]))) {
                        imports = [...imports, skill.skillId];
                        await change({ ...library, imports });
                    }
                } catch (error) {
                    throw new Error("已安装 " + count + " 个，处理「" + item.title + "」时遇到问题。" + describe(error));
                }
            }
            setNotice((stop.current ? "已停止。" : "") + count + " 个技能已添加到「我的 Skill」");
            done?.();
        });
    }

    function useInChat(item: Idea, text: string) {
        return run("创作", async () => {
            const existing = installedSkill(item, skills);
            const { skill } = existing?.isAdded ? await getSkill(existing.skillId) : await installOrRestore(item);
            if (!installedSkill(item, [skill])) throw new Error("本机版本已变更，请刷新后重试");
            record(skill);
            const { skillId, versionId, contentHash, skillName, version } = skill;
            const { id } = await createWorkspaceCanvasProject(item.title);
            await saveAssistantInputDraft(id, { text, agentMode: "super", attachments: [],
                skills: [{ skillId, versionId, contentHash, skillName, version }] });
            navigate("/chat/" + encodeURIComponent(id));
        });
    }

    const ideas = collectIdeas(library, skills);
    const installed = skills.filter(s => s.isInstalled !== false);
    function cleaned(skill: Skill, operation: "uninstall" | "delete") {
        if (operation === "uninstall" && skill.isOwner) {
            record({ ...skill, isAdded: false, isInstalled: false });
        } else {
            setSkills(prev => prev.filter(s => s.skillId !== skill.skillId));
        }
        if (operation === "delete") {
            const credits = { ...library.credits };
            delete credits[skill.skillId];
            const covers = { ...library.covers };
            delete covers["local/" + skill.skillId];
            const examples = { ...library.examples };
            delete examples["local/" + skill.skillId];
            return change({ ...library, examples, covers, credits, imports: library.imports.filter(id => id !== skill.skillId),
                favorites: library.favorites.filter(id => id !== "local/" + skill.skillId) }).catch(() => setNotice("已删除技能，收藏记录清理失败"));
        }
    }
    return { ideas, library, skills: installed, stored: skills, cleaned, ready, canInstall: ready && loaded && !skillError, skillError, retry: () => setReload(n => n + 1),
        busy, notice, stopBatch, clearNotice: () => setNotice(""), favorite, editCover, removeExample, addLocal, saveSource, removeSource, sync, add, useInChat, run };
}
export type LibraryState = ReturnType<typeof useLibrary>;
