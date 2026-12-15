import { sitePrefix, skillSite, sitePreview } from "./site-import";
import { discoverGitHubSkills, readSkillPage } from "@/services/api/skills";
import { checkReferences, type TextReference } from "./pasted-files";

const marker = /^(?:#{1,6}\s*)?(?:(?:Skill|Reference file|参考文件|文件)\s*[:：]?\s+)?(skill\.md|[\p{L}\p{N}_./-]+\.(?:md|txt|markdown|json|yaml|yml|csv))$/iu;
const isMain = (path: string) => path.toLowerCase() === "skill.md";

// Parse in an inert template. Only plain text leaves this function.
function pageText(html: string) {
    const template = document.createElement("template");
    template.innerHTML = html;
    const doc = template.content;
    doc.querySelectorAll("script,style,noscript,nav,footer,form,iframe,svg,template,[hidden],[aria-hidden=true]").forEach(el => el.remove());
    const root = doc.querySelector('[role="dialog"],dialog,article') || doc.querySelector("main") || doc;
    const title = (root.querySelector("h1,h2") || doc.querySelector("title"))?.textContent?.trim() || "";
    for (const link of root.querySelectorAll("a[href]")) {
        const path = link.getAttribute("href") || "";
        if (marker.test(path) && link.textContent?.trim() !== path) link.textContent = "[" + link.textContent + "](" + path + ")";
    }
    for (const node of root.querySelectorAll("br,p,pre,div,li,h1,h2,h3,h4,h5,h6,section,button,tr,td")) {
        node.before("\n");
        node.after("\n");
        if (node.tagName === "LI") node.prepend("- ");
    }
    const text = root.textContent || "";
    if (!/^\s*(?:skill\s+)?skill\.md\s*$/im.test(text) && !/^---\s*\nname:/im.test(text)) {
        throw new Error("没有读到 SKILL.md。若页面需要登录或动态加载，请复制详情页正文，改用粘贴内容。");
    }
    return { text, title };
}

export function splitPage(text: string, title = "") {
    const lines = text.replace(/\r\n?/g, "\n").split("\n");
    const sections = new Map<string, string[]>();
    let path = "";
    let fenced = false;
    const header: string[] = [];
    for (const line of lines) {
        const t = line.trim();
        if (/^(```|~~~)/.test(t)) fenced = !fenced;
        const file = !fenced && marker.exec(t)?.[1];
        if (file) {
            path = isMain(file) ? "SKILL.md" : file;
            if (!sections.has(path)) sections.set(path, []);
        } else if (!path) header.push(line);
        else if (fenced || !/^(Skill|Reference file|参考文件|Share|Saved|Use Skill|Add Skill to Project|Last updated .*)$/i.test(t)) {
            sections.get(path)?.push(line);
        }
    }
    const body = (sections.get("SKILL.md") || header).join("\n").trim();
    const name = body.match(/^name:\s*["']?([^"'\n]+)/im)?.[1]?.trim()
        || title || header.find(l => l.trim() && !/^(@|Skill$|\d)/i.test(l.trim()))?.replace(/^#+\s*/, "").trim().slice(0, 80) || "";
    const refs: TextReference[] = [];
    for (const [key, content] of sections) {
        if (!isMain(key)) refs.push({ path: key, body: content.join("\n").trim() });
    }
    return { name, body, refs };
}

export async function extractPage(input: string, copyFlova = false) {
    if (input.startsWith(sitePrefix)) return sitePreview(JSON.parse(input.slice(sitePrefix.length)));
    const url = /^https:\/\/\S+$/i.test(input) ? new URL(input) : undefined;
    if (url?.hostname === "app.tapnow.ai" || input.startsWith("# Seedance 2.5 Prompt Copilot")) {
        const { tapNowPreview } = await import("./tapnow-seedance");
        const result = tapNowPreview(input, url);
        if (result) return result;
        if (url) throw new Error("请使用 TapNow 应用市场的 Seedance 2.5 视频提示词助手详情链接。当前仅支持此技能。");
    }
    if (url?.hostname === "github.com" && !url.username && !url.password) {
        const github = url.pathname.match(/^\/([^/]+\/[^/]+)\/(tree|blob)\/([^/]+)(.*)$/);
        if (github && (github[2] === "tree" || /\/SKILL\.md$/i.test(github[4]))) {
            const [, repo, , ref, rest] = github;
            const folder = rest.replace(/\/SKILL\.md$/i, "").replace(/\/$/, "");
            const catalog = await discoverGitHubSkills("https://github.com/" + repo + "/tree/" + ref + folder);
            const entry = catalog.items.find(i => i.path === decodeURIComponent(folder.slice(1)));
            if (!entry) throw new Error("请粘贴包含 SKILL.md 的具体技能目录或文件链接。");
            const source = "https://github.com/" + catalog.repo;
            const main = await readSkillPage(source + "/blob/" + catalog.commit + folder + "/SKILL.md");
            return { name: entry.title, body: main.content, refs: [], github: {
                url: source, ref: catalog.commit, subdir: entry.path, files: entry.files,
            } };
        }
    }
    const site = skillSite(url);
    const hint = site + " 链接未返回可读的技能文件。请在同一 Chrome 打开该技能详情，点击 Cat’s TV 扩展的「导入技能」。若只读到简介，可选择智能重建。";
    const page = url ? await readSkillPage(url.href, copyFlova).catch(error => {
        if (site) throw new Error(hint);
        throw error;
    }) : { content: input, html: false };
    if ("source" in page && page.source === "flova") {
        return { name: page.title || "", body: page.content, refs: page.references || [], github: undefined, flova: page.flova, fromFlova: true };
    }
    let text = page.content, title = "";
    if (page.html) {
        try { ({ text, title } = pageText(page.content)); }
        catch (error) {
            if (site) throw new Error(hint);
            throw error;
        }
    }
    const raw = url && !page.html;
    const result = splitPage(text, title);
    if (raw) {
        result.body = text;
        result.refs = [];
    }
    if (!result.body.trim() || (url && !page.html && !/\.md$/i.test(url.pathname) && !/^---\s*\nname:/im.test(text))) {
        throw new Error("未识别到技能正文，请检查链接或复制完整内容。");
    }
    const { refs, body } = result;
    const pending = new Set([...refs.filter(r => !r.body).map(r => r.path), ...checkReferences(body, refs).missing]);
    // Follow only simple relative text filenames on the same origin. Never forward page query parameters.
    if (url) {
        const start = Date.now();
        let attempts = 0;
        for (const path of pending) {
            if (++attempts > 12 || Date.now() - start > 20000) break;
            if (!/^[\p{L}\p{N}_.-]+(?:\/[\p{L}\p{N}_.-]+)*\.(md|txt|markdown|yaml|yml|json|csv)$/iu.test(path) || path.split("/").includes("..")) continue;
            const target = new URL(path, url);
            if (target.origin !== url.origin) continue;
            try {
                const file = await readSkillPage(target.href);
                if (file.html || !file.content.trim()) continue;
                const existing = refs.find(r => r.path === path);
                if (existing) existing.body = file.content;
                else refs.push({ path, body: file.content });
                for (const next of checkReferences(body, refs).missing) pending.add(next);
            } catch { /* Unavailable references remain visible in the editor. */ }
        }
    }
    if (site) return sitePreview({ provider: site, name: result.name, files: [{ path: "SKILL.md", body }, ...refs] });
    return { ...result, github: undefined };
}
