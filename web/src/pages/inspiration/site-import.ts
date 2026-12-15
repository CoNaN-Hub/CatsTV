import { checkReferences, type TextReference } from "./pasted-files";

export const sitePrefix = "CATSTV-SKILL/1\n";
export type Site = "即梦" | "Lovart";

export function skillSite(url?: URL): Site | undefined {
    if (url?.origin === "https://jimeng.jianying.com") return "即梦";
    if (url?.origin === "https://www.lovart.ai" || url?.origin === "https://lovart.ai") return "Lovart";
}

export type SiteInfo = { provider: Site; summaryOnly?: boolean; description?: string; rendered?: boolean; author?: string; poster?: string; video?: string; fields?: string[] };

function jimengMedia(value: unknown) {
    if (typeof value !== "string" || !URL.canParse(value)) return;
    const url = new URL(value);
    if (url.protocol === "https:" && !url.username && !url.password && !url.port &&
        /(^|\.)(byteimg\.com|vlabvod\.com|jianying\.com)$/.test(url.hostname)) return url.href;
}

function lovartMedia(value: unknown) {
    if (typeof value !== "string" || !URL.canParse(value)) return;
    const url = new URL(value);
    if (url.protocol === "https:" && !url.username && !url.password && !url.port &&
        /(^|\.)lovart\.ai$/i.test(url.hostname)) return url.href;
}

export function sitePreview(data: SiteInfo & { name?: string; files: TextReference[] }) {
    const { provider, files } = data;
    if (!["即梦", "Lovart"].includes(provider) || !Array.isArray(files) || files.some(f =>
        typeof f?.path !== "string" || typeof f.body !== "string" || !f.body.trim()))
        throw new Error("网页文件内容不完整，请等待加载后重试。");
    const main = files.filter(f => /^skill\.md$/i.test(f.path));
    const body = main[0]?.body || "";
    const refs = files.filter(f => f !== main[0]);
    const name = (typeof data.name === "string" && data.name.trim()) ||
        body.match(/^(?:title|name):[ \t]*["']?([^"'\n]+)/im)?.[1]?.trim() || body.match(/^# (.+)$/m)?.[1];
    const site: SiteInfo = { provider, summaryOnly: !files.length, rendered: data.rendered === true,
        description: typeof data.description === "string" ? data.description.trim().slice(0, 3000) : undefined,
        author: typeof data.author === "string" ? data.author.trim().slice(0, 100) : undefined,
        fields: Array.isArray(data.fields) ? data.fields.filter(v => typeof v === "string").slice(0, 12).map(v => v.slice(0, 300)) : [],
        video: provider === "即梦" ? jimengMedia(data.video) : lovartMedia(data.video),
        poster: provider === "即梦" ? jimengMedia(data.poster) : lovartMedia(data.poster) };
    if (!files.length && name && site.description) return { name, body, refs, github: undefined, site };
    if (main.length !== 1 || !name || !body.replace(/^---\s*\n[\s\S]*?\n---\s*/, "").trim() ||
        /^(?:SKILL\.md|加载中[.…。]*|loading[. …]*|暂无内容|无权查看)$/i.test(body.trim()))
        throw new Error("未识别到唯一且有正文的 Skill，请打开具体技能的文件详情。");
    const { error, missing } = checkReferences(body, refs);
    if (error) throw new Error(error);
    return { name, body, refs: [...refs, ...missing.map(path => ({ path, body: "" }))], github: undefined, site };
}
