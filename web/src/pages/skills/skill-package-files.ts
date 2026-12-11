import { createZip } from "@/lib/zip";
import type { SkillPackageBundle } from "@/services/api/skills";

export type EditableSkillFile = { path: string; data: Blob; text?: string };

export async function editableSkillFile(path: string, data: Blob): Promise<EditableSkillFile> {
    if (!/\.(md|markdown|txt|json|ya?ml|csv|tsv|xml|html|css|js|ts|py)$/iu.test(path)) return { path, data };
    if (data.size > 1024 * 1024) return { path, data };
    try {
        return { path, data, text: new TextDecoder("utf-8", { fatal: true }).decode(await data.arrayBuffer()) };
    } catch {
        return { path, data };
    }
}

export function skillPackageFiles(bundle: SkillPackageBundle) {
    return Promise.all(bundle.files.map(file => editableSkillFile(file.path, new Blob([
        Uint8Array.from(atob(file.contentBase64), character => character.charCodeAt(0)),
    ], { type: file.mimeType }))));
}

function portableEntry(bundle: SkillPackageBundle, text: string) {
    if (!text.trim()) throw new Error("请填写 SKILL.md");
    const opening = /^---\s*\n([\s\S]*?)\n---(?:\n|$)/u.exec(text);
    if (opening) {
        const { 0: block, 1: metadata } = opening;
        const additions = [
            /^name:\s*\S/mu.test(metadata) ? "" : `name: ${JSON.stringify(bundle.name)}\n`,
            /^description:\s*\S/mu.test(metadata) ? "" : `description: ${JSON.stringify(bundle.description || bundle.name)}\n`,
        ].join("");
        return additions ? `---\n${additions}${block.slice(4)}${text.slice(block.length)}` : text;
    }
    if (/^\s*#\s+\S.*\n\s*\S/mu.test(text)) return text;
    return `---\nname: ${JSON.stringify(bundle.name)}\ndescription: ${JSON.stringify(bundle.description || bundle.name)}\n---\n\n${text}`;
}

export function buildSkillPackageZip(bundle: SkillPackageBundle, files: EditableSkillFile[]) {
    return createZip(files.map(file => ({
        name: file.path,
        data: file.path === "SKILL.md" && file.text !== undefined ? portableEntry(bundle, file.text) : file.data,
    })));
}

export function skillPackageDownloadName(name: string) {
    return `${name.replace(/[/\\:*?"<>|]/gu, "_").trim() || "技能"}.zip`;
}
