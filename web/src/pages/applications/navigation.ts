export type ApplicationTab = "tools" | "builtin" | "plugins" | "skills" | "connectors" | "inspiration";
export type SkillTab = "market" | "mine" | "publish";

const skillLocationKeys = ["skillTab", "skillId", "releaseId", "localSkillId", "planId", "create"];

export function toolboxTab(params: URLSearchParams): ApplicationTab {
    switch (params.get("tab")) {
        case "builtin": return "builtin";
        case "plugins": return "plugins";
        case "skills": return "skills";
        case "connectors": return "connectors";
        case "inspiration": return "inspiration";
        default: return "tools";
    }
}

export function applicationSearch(current: URLSearchParams, tab: ApplicationTab, details: Record<string, string> = {}) {
    const next = new URLSearchParams(current);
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
    return applicationSearch(current, "skills", { ...(tab !== "market" ? { skillTab: tab } : {}), ...details });
}
