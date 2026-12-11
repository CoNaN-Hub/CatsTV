import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { initializeWorkspaceState } from "@/components/workspace/workspace-bootstrap-hydrator";
import { apiClient } from "@/services/api/request";
import { getWorkspaceBootstrap, type WorkspaceBootstrapPayload } from "@/services/api/workspace";
import { readStyleSheet } from "./helpers/app-styles";

const appProviders = readFileSync(new URL("../src/components/layout/app-providers.tsx", import.meta.url), "utf8");
const hydrator = readFileSync(new URL("../src/components/workspace/workspace-bootstrap-hydrator.tsx", import.meta.url), "utf8");
const router = readFileSync(new URL("../src/router.tsx", import.meta.url), "utf8");
const userSession = readFileSync(new URL("../src/lib/user-session.ts", import.meta.url), "utf8");
const imageStorage = readFileSync(new URL("../src/services/image-storage.ts", import.meta.url), "utf8");
const fileStorage = readFileSync(new URL("../src/services/file-storage.ts", import.meta.url), "utf8");
const homeDashboard = readFileSync(new URL("../src/pages/home/home-dashboard.tsx", import.meta.url), "utf8");
const appTopNav = readFileSync(new URL("../src/components/layout/app-top-nav.tsx", import.meta.url), "utf8");
const workspaceProductCss = readStyleSheet("../src/styles/workspace-product.css");

test("local workspace bootstrap is the product startup contract", () => {
    expect(appProviders).toContain("WorkspaceBootstrapHydrator");
    expect(appProviders).not.toContain("AuthSessionHydrator");
    expect(hydrator).toContain("getWorkspaceBootstrap");
    expect(hydrator).not.toContain("getAuthSession");
    expect(hydrator).toContain("restoreModelConfig: hydrateLocalModelConfig");
    expect(router).not.toContain('path: "/login"');
    expect(router).not.toContain('path: "/register"');
    expect(router).not.toContain("AuthScene");
    expect(router).toContain("createWorkspaceRouter");
    expect(router).toContain('path: "/tasks"');
    expect(router).toContain('path: "/projects"');
    expect(router).toContain('path: "/project"');
    expect(router).toContain('path: "/project/:projectId"');
    expect(router).toContain('path: "/project/:projectId/*"');
    expect(homeDashboard).toContain('to="/project"');
    expect(appTopNav).not.toContain("app-workspace-local-announcement");
    expect(appTopNav).not.toContain("BannerAnnouncementsSlider");
    expect(workspaceProductCss).not.toContain("app-workspace-local-announcement");
    expect(workspaceProductCss).not.toContain(".app-workspace-shell:has(.assets-library-page)");
    expect(userSession).not.toContain("logout");
    expect(userSession).toContain("setWorkspaceCapabilitySnapshot");
    expect(userSession).toContain("payload.contractVersion");
    expect(userSession).not.toContain("installRemoteUserDataAutoSync");
    expect(userSession).not.toContain("syncRemoteUserData");
    expect(userSession).not.toContain("getModelCatalogForSession");
    expect(imageStorage).toContain("const localRuntime = isLocalRuntimeMode();");
    expect(imageStorage).toContain("The desktop Go resource service is local storage");
    expect(imageStorage).not.toContain("if (!localOnly) try");
    expect(fileStorage).toContain("if (usesBrowserLocalResourceStore())");
    expect(fileStorage).toContain("The native desktop Go resource service is the canonical local store");
    expect(fileStorage).not.toContain("if (!localOnly) try");
});

test("startup loads the local workspace and restores model config after applying it", async () => {
    const payload: WorkspaceBootstrapPayload = {
        contractVersion: 1,
        profile: "local",
        capabilities: { localAssets: true, providerCalls: true },
        user: { id: "local-user", username: "local", displayName: "Local", role: "admin", status: "active" },
        workspace: { id: "local-workspace", name: "Local Workspace", owner: "local", storage: "sqlite" },
        storageMode: "local",
    };
    const steps: string[] = [];
    const adapter = apiClient.defaults.adapter;
    apiClient.defaults.adapter = async (config) => {
        steps.push(`${config.method} ${config.url}`);
        return { status: 200, statusText: "OK", config, headers: {}, data: { code: 0, data: payload } };
    };
    try {
        await initializeWorkspaceState({
            loadWorkspace: getWorkspaceBootstrap,
            applySession: async (loaded) => {
                expect(loaded).toEqual(payload);
                steps.push("apply workspace");
            },
            restoreModelConfig: async () => { steps.push("restore model config"); },
        });
        expect(steps).toEqual(["get /workspace/bootstrap", "apply workspace", "restore model config"]);
    } finally {
        apiClient.defaults.adapter = adapter;
    }
});
