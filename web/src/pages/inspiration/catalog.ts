import type { Skill, SkillCatalog, SkillCatalogItem } from "@/services/api/skills";
import { tapNowSlug } from "./tapnow-library";
import external from "./external.json";
import packs from "./packs/manifest.json";

type Pack = keyof typeof packs;
export type Source = SkillCatalog & { url: string; checked: number };
export type Attribution = { provider?: "tapnow" | "flova" | "即梦" | "Lovart" | "网页"; author: string; tags: string[]; flovaId?: string; poster?: string; video?: string };
export type Idea = SkillCatalogItem & {
    id: string; repo: string; commit: string; category: string; example: string;
    tapNowId?: string; credit?: Attribution; still?: number; pack?: Pack; localId?: string;
};
export type SavedExample = { image: string; prompt: string; title: string; id: string };
export type Library = { examples?: Record<string, SavedExample[]>; covers?: Record<string, string>; sources: Source[]; favorites: string[]; credits?: Record<string, Attribution>; imports: string[] };
export const emptyLibrary: Library = { sources: [], favorites: [], imports: [] };

function curated(pack: Pack, title: string, category: string, still: number, description: string, example: string): Idea {
    const meta = packs[pack];
    return { ...meta, id: key(meta.repo, meta.path), title, category, still, description, example, pack };
}

function key(repo: string, path: string) { return repo.toLowerCase() + "/" + path; }

export const externalIdeas: Idea[] = external.map(item => ({
    ...item, id: key(item.repo, item.path), example: "",
}));

export const featured = [
    curated("short-drama-storyboard", "雨夜追踪分镜", "分镜", 0,
        "把一场戏拆成连续镜头，写出运镜、切点与首尾帧提示词。",
        "雨夜，侦探在霓虹巷口跟丢了目标，却在水洼倒影里看见对方。请设计一段 15 秒分镜，标出镜头时长、调度和首尾帧提示词。"),
    curated("character-turnaround-sheet", "角色三视图设计", "角色", 1,
        "锁定脸型、衣饰与比例，编写正面、侧面、背面和半身特写提示词。",
        "为一位戴红围巾、背着旧邮包的年轻女邮差写一份 16:9 角色设定图提示词。包含半身特写与正侧背全身像，保持服装和配饰一致。"),
    curated("color-script", "电影色彩脚本", "美术", 2,
        "沿着情绪变化安排主色、光线和转场，让每一幕的色彩有依据。",
        "短片分为清晨离家、午后穿越森林、黄昏回到海边三场。请按情绪从拘谨到释然设计色彩脚本，列出色值、光比与转场。"),
    curated("shotlist-and-visual-breakdown", "从剧本到拍摄清单", "分镜", 3,
        "按剧情节拍规划机位、景别与覆盖镜头，提前检查漏拍风险。",
        "两人在茶餐厅交接一盒录音带，门外忽然出现熟人。请拆解成拍摄清单，按机位分组，并检查视线、动作与道具连续性。"),
    curated("short-drama-assets", "短剧视觉设定", "美术", 4,
        "提取人物、场景和道具，整理跨场次必须保持一致的细节。",
        "渡口，船夫从袖中取出一把铜钥匙交给旅人。次日客栈，旅人把钥匙藏在茶碗下。请输出人物、服装、场景和道具设定表，标明跨场状态。"),
    curated("cut-list", "剪辑节奏与转场", "剪辑", 5,
        "将素材时间码编排为剪辑单，明确入点、出点、时长和声音衔接。",
        "素材 A 是 00:00–00:08 的风吹窗帘，B 是 00:00–00:06 的手按琴键，C 是 00:00–00:10 的空房间。剪成 12 秒梦境，给出剪辑单和声音衔接。"),
    curated("prompt-iteration-and-diagnostics", "画面提示词诊断", "审稿", 6,
        "定位生成结果偏差，逐次只调整一个变量，给出可对照的修订方案。",
        "原提示词为「黎明，白鹿从薄雾走来，远景，广角，森林」。结果鹿角被裁切，主体占满画面。请判断原因，给出两轮单变量修订及验收标准。"),
    curated("short-drama-review", "穿帮与连戏审查", "审稿", 7,
        "逐镜核对轴线、视线与持物变化，标记问题位置和返修要求。",
        "镜一侦探右手持伞向画面左侧走，镜二同一时刻左手持伞向画面右侧走，镜三伞挂在身后。请独立审查，按严重性列出疑点和最小返修方案，保留原稿。"),
];

export function githubAddress(value: string) {
    const input = value.trim().replace(/\/$/, "");
    const url = input.startsWith("https://") ? input : "https://github.com/" + input;
    if (!/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+(?:\/tree\/[\w.-]+(?:\/[^?#\\]+)?)?$/.test(url) ||
        url.split("/").some(p => p === "." || p === "..")) throw new Error("请填写 owner/repo 或 GitHub 公开仓库、子目录的完整地址");
    return url.replace(/\.git$/, "");
}

export function catalogIdeas(source: SkillCatalog): Idea[] {
    return source.items.map(item => ({
        ...item, repo: source.repo, commit: source.commit, id: key(source.repo, item.path),
        category: "GitHub", example: "",
    }));
}

export function installedSkill(item: Idea, installed: Skill[]) {
    if (item.localId) return installed.find(s => s.skillId === item.localId);
    const bundled = featured.find(i => i.id === item.id && i.commit === item.commit);
    const hash = bundled?.pack && packs[bundled.pack].hash;
    return installed.find(s => {
        if (hash && s.contentHash === hash) return true;
        return s.sourceType === "github" && s.sourceUrl?.toLowerCase() === "https://github.com/" + item.repo.toLowerCase()
            && (s.sourceSubdir || "") === item.path && (item.still === undefined || s.sourceCommit === item.commit);
    });
}

export function collectIdeas(library: Library, skills: Skill[]) {
    const items = new Map([...featured, ...externalIdeas].map(i => [i.id, i]));
    for (const source of library.sources) {
        for (const item of catalogIdeas(source)) {
            const previous = items.get(item.id);
            if (!previous) items.set(item.id, item);
            else if (previous.commit === item.commit && item.coverPath) {
                items.set(item.id, { ...previous, coverPath: item.coverPath });
            }
            else if (previous.still !== undefined && previous.commit !== item.commit) {
                // Keep the curated version available, even after a repository update.
                const updated = { ...item, id: item.id + "#upstream" };
                if (!items.has(updated.id)) items.set(updated.id, updated);
            }
        }
    }
    for (const s of skills) {
        const credit = library.credits?.[s.skillId];
        const tap = s.isOwner && !s.sourceUrl && (!credit?.provider || credit.provider === "tapnow") && !credit?.flovaId
            ? tapNowSlug(s.skillName) : undefined;
        const rebuilt = s.isOwner && s.tag === "creative" && / · AI (重建|补齐)$/.test(s.skillName);
        if ((!tap && !rebuilt && !library.imports.includes(s.skillId)) || [...items.values()].some(i => installedSkill(i, [s]))) continue;
        if (s.sourceType === "github" && s.sourceUrl?.startsWith("https://github.com/")) {
            const repo = s.sourceUrl.replace("https://github.com/", "");
            const path = s.sourceSubdir || "";
            const id = key(repo, path) + (items.has(key(repo, path)) ? "#upstream" : "");
            items.set(id, { id, localId: s.skillId, title: s.skillName, description: s.description, repo, path,
                category: "GitHub", commit: s.sourceCommit, files: s.fileCount, example: "" });
            continue;
        }
        const id = "local/" + s.skillId;
        items.set(id, { id, localId: s.skillId, title: s.skillName, description: s.description,
            tapNowId: tap, credit: credit ?? (tap ? { author: "TapNow", tags: [] } : undefined),
            repo: tap || credit?.provider === "tapnow" ? "TapNow" : credit ? credit.provider === "flova" || !credit.provider ? "Flova" : credit.provider : "本机导入", path: "", category: "本机", commit: "", files: s.fileCount, example: "" });
    }
    return [...items.values()];
}

export function matches(item: Idea, query: string) {
    const index = [item.title, item.repo, item.description, item.path, item.category, item.example, item.credit?.author].join(" ").toLowerCase();
    return query.trim().toLowerCase().split(/\s+/).every(term => index.includes(term));
}
