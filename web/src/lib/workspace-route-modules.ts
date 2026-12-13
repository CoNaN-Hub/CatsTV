const workspaceRouteLoaders = {
    chat: () => import("@/pages/chat"),
    home: () => import("@/pages/home"),
    assets: () => import("@/pages/assets"),
    tools: () => import("@/pages/tools"),
    canvas: () => import("@/pages/canvas"),
    projects: () => import("@/pages/projects"),
    projectDetail: () => import("@/pages/projects/detail"),
};

export const loadAssetsPage = workspaceRouteLoaders.assets;
export const loadToolsPage = workspaceRouteLoaders.tools;
export const loadChatPage = workspaceRouteLoaders.chat;
export const loadHomePage = workspaceRouteLoaders.home;
export const loadCanvasPage = workspaceRouteLoaders.canvas;
export const loadCanvasProjectPage = () => import("@/pages/canvas/project");
export const loadProjectDetailPage = workspaceRouteLoaders.projectDetail;
export const loadProjectsPage = workspaceRouteLoaders.projects;

export function preloadWorkspaceRoute(pathnameOrSlug: string) {
    const segments = pathnameOrSlug.split(/[?#]/)[0].split("/").filter(Boolean);
    const [first = "home"] = segments;
    const slug = first === "project" ? "canvas" : first === "create" ? "home" : first;
    if ((slug === "canvas" || slug === "chat") && segments.length > 1) {
        void loadCanvasProjectPage();
        return;
    }
    if (slug === "projects" && segments.length > 1) {
        void workspaceRouteLoaders.projectDetail();
        return;
    }
    const load = workspaceRouteLoaders[slug as keyof typeof workspaceRouteLoaders];
    if (load) void load();
}
