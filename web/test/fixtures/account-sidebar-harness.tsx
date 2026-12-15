import React, { useLayoutEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { App, Button, ConfigProvider, Select } from "antd";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router";
import { CatsTVConnectionProvider } from "@/components/layout/catstv-connection-provider";
import { WorkspaceSidebarNav } from "@/components/layout/workspace-sidebar-nav";
import { AppWorkspaceShell } from "@/components/layout/app-top-nav";
import { FirstCreationGuide } from "@/components/onboarding/first-creation-guide";
import { WorkspaceSidebarAccount } from "@/components/layout/workspace-sidebar-account";
import { AppModal } from "@/components/ui/product/app-modal";
import { getAntThemeConfig, getWorkspaceAntThemeConfig } from "@/lib/app-theme";
import { applySkinTheme } from "@/lib/skin-themes";
import { PluginCard } from "@/pages/plugins/plugin-card";
import { useAppearanceStore } from "@/stores/use-appearance-store";
import { useThemeStore } from "@/stores/use-theme-store";
import { useCanvasStore } from "@/stores/canvas/use-canvas-store";
import rawGlobalsCss from "@/styles/globals.css?raw";
import rawTokensCss from "@/styles/theme-tokens.css?raw";
import rawTailwindThemeCss from "@/styles/tailwind-theme.css?raw";
import { inlineLocalCssImports } from "../helpers/app-style-source";
import { activate } from "../../../plugin-packages/catstv-plugin-market/client/index.js";
import type { PluginCenterSectionContribution } from "@/lib/plugins/plugin-types";
import "@/styles/workspace-product.css";
import "@/pages/plugins/plugins.css";

const globalsStyle = document.createElement("style");
globalsStyle.dataset.globalsBase = "true";
const localStyles: Record<string, string> = { "./theme-tokens.css": rawTokensCss, "./tailwind-theme.css": rawTailwindThemeCss };
globalsStyle.textContent = inlineLocalCssImports(rawGlobalsCss, (specifier) => {
    if (!Object.hasOwn(localStyles, specifier)) throw new Error(`Missing fixture CSS import: ${specifier}`);
    return { id: specifier, css: localStyles[specifier] };
})
    .replace(/^@(?:import|source|custom-variant)\b[^\n]*$/gm, "")
    .replace(/^@theme\s+[^{]*\{[\s\S]*?\n\}/gm, "")
    .replace(/@apply\b[^;\n]*;/g, "");
// The raw fixture CSS does not compile Tailwind utilities.
globalsStyle.textContent += ".sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }";
document.head.prepend(globalsStyle);

const workspaceTheme = getWorkspaceAntThemeConfig();

let MarketSection: PluginCenterSectionContribution["render"] | undefined;
activate({
    React,
    ui: { requestInstallPlugin: () => {} },
    contribute(_slot: string, contribution: PluginCenterSectionContribution) {
        MarketSection = contribution.render || contribution.component;
        return () => {};
    },
});

const SimpleMarkdown = ({ source, className }: { source: string; className?: string }) => <div className={className}>{source}</div>;

function Harness() {
    const [collapsed, setCollapsed] = useState(false);
    const activeTheme = useThemeStore((state) => state.theme);
    const appearance = useAppearanceStore((state) => state.appearance);
    const dark = activeTheme === "dark";
    const showFullSidebar = new URLSearchParams(location.search).has("utility");
    const showWorkspaceShell = new URLSearchParams(location.search).has("shell");
    const showProjectTree = new URLSearchParams(location.search).has("tree");
    const showMarket = location.pathname === "/market";

    useLayoutEffect(() => {
        document.documentElement.classList.toggle("dark", dark);
        document.documentElement.style.colorScheme = activeTheme;
        applySkinTheme(appearance.activeSkin, activeTheme);
        document.body.classList.add("app-user-overlays", "app-product-overlays");
        return () => {
            document.body.classList.remove("app-user-overlays", "app-product-overlays");
        };
    }, [activeTheme, appearance.activeSkin, dark]);

    useLayoutEffect(() => {
        if (!showProjectTree) return;
        const canvasStore = useCanvasStore.getState();
        const parentId = canvasStore.createProject("当前项目");
        canvasStore.createProject("已有画布", undefined, parentId);
        canvasStore.createProject("名称非常长以至于需要截断并留出项目新建画布按钮的项目");
    }, [showProjectTree]);

    return (
        <ConfigProvider theme={getAntThemeConfig(dark, appearance.activeSkin)}>
            <ConfigProvider theme={workspaceTheme}>
                <App>
                    <MemoryRouter>
                        <CatsTVConnectionProvider>
                            <main className="app-user-workspace app-product-workspace" style={{ padding: 20, width: "100%", maxWidth: 960, boxSizing: "border-box" }}>
                                {showMarket && MarketSection ? (
                                    <MarketSection
                                        pluginId="catstv-plugin-market"
                                        Card={PluginCard}
                                        Button={Button}
                                        DetailsModal={AppModal}
                                        Markdown={SimpleMarkdown}
                                        RegistrySelect={Select}
                                        installedPlugins={[]}
                                    />
                                ) : showWorkspaceShell || showProjectTree ? (
                                    <AppWorkspaceShell><span>工作区内容</span></AppWorkspaceShell>
                                ) : showFullSidebar ? (
                                    <div style={{ width: 240, height: 680, display: "flex" }}>
                                        <WorkspaceSidebarNav collapsed={collapsed} assetsOpen={false} onNavigate={() => {}} onOpenSearch={() => {}} onOpenAssets={() => {}} onOpenAgents={() => {}} onExpand={() => setCollapsed(false)} onCollapse={() => setCollapsed(true)} />
                                    </div>
                                ) : (
                                    <>
                                        <Button onClick={() => setCollapsed((value) => !value)}>切换侧栏收起</Button>
                                        <div style={{ width: collapsed ? 56 : 240 }}>
                                            <WorkspaceSidebarAccount collapsed={collapsed} />
                                            <FirstCreationGuide />
                                        </div>
                                    </>
                                )}
                            </main>
                        </CatsTVConnectionProvider>
                    </MemoryRouter>
                </App>
            </ConfigProvider>
        </ConfigProvider>
    );
}

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
createRoot(document.getElementById("root")!).render(
    <QueryClientProvider client={queryClient}><Harness /></QueryClientProvider>,
);
