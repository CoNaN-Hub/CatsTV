export function isCanvasEditorPath(pathname: string) {
    return /^\/canvas\/[^/]+(?:\/|$)/.test(pathname);
}

export function shouldHydrateCanvasLibraryOnResume(pathname: string, hidden: boolean) {
    return !hidden && !isCanvasEditorPath(pathname) && !pathname.startsWith("/chat/");
}

export function isSpatialWorkbenchPath(pathname: string) {
    // 画布列表属于用户工作台，只有具体画布编辑器与运营后台保留各自现有视觉契约。
    return !isCanvasEditorPath(pathname) && !pathname.startsWith("/admin");
}

export function legacyApplicationsLocation(section: "applications" | "skills" | "plugins", search: string, hash: string) {
    const params = new URLSearchParams(search);
    if (section === "skills") {
        const skillTab = params.get("tab");
        if (skillTab === "market" || skillTab === "mine" || skillTab === "publish") params.set("skillTab", skillTab);
    }
    const formerTab = params.get("tab");
    const tab = section === "applications"
        ? formerTab === "featured" ? "inspiration" : formerTab || "builtin"
        : section;
    params.set("tab", tab);
    return { pathname: "/tools", search: `?${params}`, hash };
}
