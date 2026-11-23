import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { App } from "antd";
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, useLocation, useNavigate } from "react-router";

import { setActiveUserScope } from "@/lib/user-scope";
import AssetsPage from "@/pages/assets";
import { WorkspaceAssetsPanel } from "@/pages/assets/workspace-assets-panel";
import { useAssetStore, type Asset } from "@/stores/use-asset-store";
import { useUserStore } from "@/stores/use-user-store";

const tinyImage = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
const imageAsset: Asset = {
    id: "harbor-history",
    title: "生成的港口剧照",
    kind: "image",
    category: "material",
    status: "confirmed",
    coverUrl: tinyImage,
    source: "生成任务",
    data: { dataUrl: tinyImage, mimeType: "image/gif", width: 1, height: 1, bytes: 42 },
    tags: [],
    createdAt: "2026-11-12T01:00:00Z",
    updatedAt: "2026-11-12T01:00:00Z",
};

setActiveUserScope("workspace-assets-browser-test");
useUserStore.setState({ hydrated: true, storageMode: "local", user: null });
useAssetStore.setState({
    assets: [
        imageAsset,
        { ...imageAsset, id: "harbor-library", title: "港口参考图", source: "批量上传", metadata: { projectName: "港口项目" } },
        { ...imageAsset, id: "forest-library", title: "森林参考图", source: "批量上传", metadata: { projectName: "森林项目" } },
    ],
    hydrated: true,
});

const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });

function Harness() {
    const location = useLocation();
    const navigate = useNavigate();
    const [open, setOpen] = useState(true);
    if (location.pathname === "/assets") return <AssetsPage />;
    return (
        <div style={{ display: "flex", width: "100vw", height: "100dvh" }}>
            {open ? <div style={{ width: "min(420px, 100%)" }}>
                <WorkspaceAssetsPanel
                    onClose={() => setOpen(false)}
                    onExpand={(tab) => void navigate(`/assets?tab=${tab}`, { state: { workspaceAssetReturn: `${location.pathname}${location.search}` } })}
                />
            </div> : null}
            <main aria-label="当前画布" style={{ minWidth: 0, flex: "1 1 auto" }}>当前画布</main>
        </div>
    );
}

createRoot(document.getElementById("root")!).render(
    <div className="app-user-workspace app-product-workspace">
        <App><QueryClientProvider client={client}><BrowserRouter><Harness /></BrowserRouter></QueryClientProvider></App>
    </div>,
);
