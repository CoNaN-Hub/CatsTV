export const applicationTabs = [
    { value: "featured", label: "精选" },
    { value: "skills", label: "技能模板" },
    { value: "builtin", label: "内置插件" },
    { value: "plugins", label: "插件市场" },
] as const;

export type ApplicationTab = typeof applicationTabs[number]["value"];
export type SkillTab = "market" | "mine" | "publish";

const skillLocationKeys = ["skillTab", "skillId", "releaseId", "localSkillId", "planId", "create"];

export function applicationSearch(current: URLSearchParams, tab: ApplicationTab, details: Record<string, string> = {}) {
    const next = new URLSearchParams(current);
    for (const key of skillLocationKeys) next.delete(key);
    if (tab === "featured") next.delete("tab");
    else next.set("tab", tab);
    for (const [key, value] of Object.entries(details)) {
        if (value) next.set(key, value);
        else next.delete(key);
    }
    return next;
}

export function skillsSearch(current: URLSearchParams, tab: SkillTab, details: Record<string, string> = {}) {
    return applicationSearch(current, "skills", { ...(tab !== "market" ? { skillTab: tab } : {}), ...details });
}
