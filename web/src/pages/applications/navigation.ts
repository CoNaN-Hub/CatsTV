export type ApplicationTab = "tools" | "builtin" | "plugins" | "skills" | "inspiration";
export type SkillTab = "market" | "mine" | "publish";

const skillLocationKeys = ["skillTab", "skillSource", "skillId", "releaseId", "localSkillId", "planId", "create"];

export function toolboxTab(params: URLSearchParams): ApplicationTab {
    switch (params.get("tab")) {
        case "builtin": return "builtin";
        case "connectors":
        case "plugins": return "plugins";
        case "skills": return "skills";
        case "inspiration": return "inspiration";
        default: return "tools";
    }
}

export function applicationSearch(current: URLSearchParams, tab: ApplicationTab, details: Record<string, string> = {}) {
    const next = new URLSearchParams(current);
    next.delete("tool");
    for (const key of skillLocationKeys) next.delete(key);
    if (tab === "tools") next.delete("tab");
    else next.set("tab", tab);
    for (const [key, value] of Object.entries(details)) {
        if (value) next.set(key, value);
        else next.delete(key);
    }
    return next;
}

export function skillsSearch(current: URLSearchParams, tab: SkillTab, details: Record<string, string> = {}) {
    return applicationSearch(current, "skills", { skillTab: tab, ...details });
}
