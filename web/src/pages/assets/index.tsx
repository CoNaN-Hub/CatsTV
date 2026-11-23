import { FolderPlus, Minimize2, SlidersHorizontal, X } from "lucide-react";
import { Dropdown, Input, Select } from "antd";
import { useLocation, useNavigate, useSearchParams } from "react-router";

import { CollectionHeader } from "@/components/layout/collection-header";
import { PageHeader, WorkspacePage } from "@/components/layout/workspace-page";
import { IconButton } from "@/components/ui/base/buttons";
import { ASSET_CATEGORY_OPTIONS } from "@/lib/asset-category";
import { cn } from "@/lib/utils";
import { workspaceAssetProjectLabel } from "@/services/workspace-asset-read";
import type { AssetKind } from "@/stores/use-asset-store";
import { AssetsViewToggle } from "./assets-controls";
import { AssetsHistorySection } from "./assets-generation-history";
import { AssetsLibraryDialogs, AssetsLibraryFileInputs, AssetsLibraryResults, assetsCreateMenuItems } from "./assets-library-content";
import { AssetsSourceRail } from "./assets-navigation";
import { assetSortOptions, kindOptions, readAssetsTab, type AssetsTab } from "./assets-shared";
import { AssetsTemplates } from "./assets-templates";
import { useAssetsPageController } from "./use-assets-page-controller";
import { returnToWorkspaceAssetDock } from "./workspace-asset-return";
import "@/styles/assets-reference-baseline.css";
import "./workspace-assets.css";

export { AssetDrawer, AssetVideoPreview } from "@/components/assets/asset-detail-drawer";
export { buildAssetsCreateMenuItems } from "./assets-library-content";

export default function AssetsPage() {
    const navigate = useNavigate();
    const location = useLocation();
    const [params, setParams] = useSearchParams();
    const activeTab = readAssetsTab(params.get("tab"));
    const c = useAssetsPageController(activeTab);
    const origin = location.state?.workspaceAssetReturn;
    const returnTo = typeof origin === "string" && /^\/(?![\/\\])/u.test(origin) && origin.split(/[?#]/u, 1)[0] !== "/assets" ? origin : undefined;
    const selectTab = (tab: AssetsTab) => {
        if (tab === activeTab) return;
        const next = new URLSearchParams(params);
        next.set("tab", tab);
        setParams(next, { replace: Boolean(returnTo), state: location.state });
    };
    const returnFromAssets = (reopenWorkspaceAssets: boolean) => {
        if (returnToWorkspaceAssetDock(location.state, activeTab, reopenWorkspaceAssets, () => navigate(-1))) return;
        if (returnTo) void navigate(returnTo, { replace: true, state: { reopenWorkspaceAssets, workspaceAssetTab: activeTab } });
    };

    const hasCounts = !c.canonicalReads || c.remoteReady;
    const navigation = <AssetsSourceRail activeTab={activeTab} onSelect={selectTab} historyCount={hasCounts ? c.generationHistoryCount : undefined} libraryCount={hasCounts ? c.totalAssets : undefined} />;
    const headingActions = returnTo ? <>
        <IconButton icon={Minimize2} aria-label="收起资产页" title="收起资产页" onClick={() => returnFromAssets(true)} />
        <IconButton icon={X} aria-label="关闭资产页" title="关闭资产页" onClick={() => returnFromAssets(false)} />
    </> : null;

    if (activeTab === "templates") {
        return (
            <WorkspacePage grid className="library-page assets-library-page canvas-library-page assets-templates-page">
                {navigation}
                <PageHeader title="模板" actions={headingActions} />
                <AssetsTemplates />
            </WorkspacePage>
        );
    }
    if (activeTab === "history") {
        return <AssetsHistorySection controller={c} navigation={navigation} headingActions={headingActions} />;
    }

    return (
        <>
            <AssetsLibraryFileInputs controller={c} />
            <WorkspacePage grid className="library-page assets-library-page canvas-library-page collection-page">
                {navigation}
                <CollectionHeader
                    className="assets-library-hero"
                    title="个人资产库"
                    search={{ value: c.keyword, placeholder: "搜索资产", onChange: (value) => { c.setPage(1); c.setKeyword(value); } }}
                    actions={<>
                        <button type="button" className={cn("assets-header-compact-button assets-filter-toggle-button", c.filtersOpen && "is-active")} aria-label="筛选资产" title="筛选资产" aria-pressed={c.filtersOpen} onClick={() => c.setFiltersOpen((open) => !open)}><SlidersHorizontal className="size-4" /></button>
                        {headingActions}
                    </>}
                    createItems={assetsCreateMenuItems(c)}
                    navigationLabel="资产类型"
                    tabs={kindOptions.map((option) => ({ ...option, count: c.kindCounts.get(option.value) ?? 0 }))}
                    value={c.kindFilter}
                    onChange={(value) => { c.setKindFilter(value as AssetKind | "all"); c.setPage(1); }}
                    trailing={<>
                        <AssetsViewToggle value={c.assetViewMode} onChange={c.setAssetViewMode} />
                        <label className="assets-sort-control">
                            <Select value={c.sortOrder} className="w-full sm:w-32" aria-label="排序"
                                options={[...assetSortOptions]}
                                onChange={c.setSortOrder} />
                        </label>
                    </>}
                />

                <div className="collection-content assets-collection-content">
                    <div className={cn("assets-collection-layout", c.filtersOpen && "is-filters-open")}>
                        <aside className="assets-collection-filters" aria-label="素材分类" aria-hidden={!c.filtersOpen} inert={!c.filtersOpen}>
                            <div className="assets-collection-filter-scroll">
                                <section className="collection-filter-group assets-folder-filter">
                                    <div className="collection-folder-heading">
                                        <span className="collection-filter-label">分类</span>
                                        <button type="button" className="assets-folder-add" title="新建分类" aria-label="新建分类" onClick={() => { c.setFolderName(""); c.setFolderEditor("new"); }}><FolderPlus className="size-3.5" /></button>
                                    </div>
                                    <div className="collection-folder-list">
                                        <button type="button" aria-pressed={c.folderFilter === "all"} className={`assets-filter-item ${c.folderFilter === "all" ? "is-active" : ""}`} onClick={() => { c.setFolderFilter("all"); c.setPage(1); }}>
                                            <span className="assets-filter-item-label">全部</span><span className="assets-filter-count">{c.allFoldersCount}</span>
                                        </button>
                                        {ASSET_CATEGORY_OPTIONS.filter((item) => ["character", "environment", "prop"].includes(item.value)).map((item) => (
                                            <button key={item.value} type="button" aria-pressed={c.folderFilter === `builtin:${item.value}`} className={`assets-filter-item ${c.folderFilter === `builtin:${item.value}` ? "is-active" : ""}`} onClick={() => { c.setFolderFilter(`builtin:${item.value}`); c.setPage(1); }}>
                                                <span className="assets-filter-item-label">{item.label}</span><span className="assets-filter-count">{c.builtinFolderCounts[item.value] ?? 0}</span>
                                            </button>
                                        ))}
                                        {c.folders.map((folder) => (
                                            <Dropdown
                                                key={folder.id}
                                                trigger={["contextMenu"]}
                                                disabled={c.folderEditor !== "new" && c.folderEditor?.id === folder.id}
                                                menu={{
                                                    items: [
                                                        { key: "rename", label: "重命名" },
                                                        { type: "divider" },
                                                        { key: "delete", label: "删除", danger: true },
                                                    ],
                                                    onClick: ({ key }) => {
                                                        if (key === "rename") {
                                                            c.setFolderDeleteConfirmId(null);
                                                            c.setFolderName(folder.name);
                                                            c.setFolderEditor(folder);
                                                            return;
                                                        }
                                                        c.setFolderEditor(null);
                                                        c.setFolderDeleteConfirmId(folder.id);
                                                    },
                                                }}
                                            >
                                                <div className="assets-folder-row">
                                                    {c.folderEditor !== "new" && c.folderEditor?.id === folder.id ? (
                                                        <Input
                                                            autoFocus
                                                            size="small"
                                                            className="assets-folder-inline-input"
                                                            value={c.folderName}
                                                            maxLength={40}
                                                            disabled={c.folderSaving}
                                                            aria-label={`重命名分类 ${folder.name}`}
                                                            onChange={(event) => c.setFolderName(event.target.value)}
                                                            onPressEnter={() => void c.saveFolder()}
                                                            onBlur={() => {
                                                                if (c.skipFolderBlurSave.current) {
                                                                    c.skipFolderBlurSave.current = false;
                                                                    return;
                                                                }
                                                                void c.saveFolder();
                                                            }}
                                                            onKeyDown={(event) => {
                                                                if (event.key === "Escape") {
                                                                    c.skipFolderBlurSave.current = true;
                                                                    c.setFolderEditor(null);
                                                                    c.setFolderName("");
                                                                    window.setTimeout(() => { c.skipFolderBlurSave.current = false; }, 0);
                                                                }
                                                            }}
                                                        />
                                                    ) : (
                                                        <button type="button" aria-pressed={c.folderFilter === folder.id} className={`assets-filter-item min-w-0 flex-1 ${c.folderFilter === folder.id ? "is-active" : ""}`} onClick={() => { c.setFolderFilter(folder.id); c.setPage(1); }}>
                                                            <span className="assets-filter-item-label min-w-0 truncate">{folder.name}</span><span className="assets-filter-count">{c.remoteReady ? c.folderCounts[folder.id] ?? 0 : c.activeAssets.filter((asset) => asset.folderId === folder.id).length}</span>
                                                        </button>
                                                    )}
                                                    {c.folderDeleteConfirmId === folder.id ? (
                                                        <div
                                                            className="assets-folder-delete-confirm"
                                                            role="alertdialog"
                                                            aria-label={`确认删除分类 ${folder.name}`}
                                                            onKeyDown={(event) => {
                                                                if (event.key === "Escape") c.setFolderDeleteConfirmId(null);
                                                            }}
                                                        >
                                                            <p>分类中的素材会移至未分类。</p>
                                                            <div className="assets-folder-delete-actions">
                                                                <button type="button" onClick={() => c.setFolderDeleteConfirmId(null)}>取消</button>
                                                                <button type="button" className="is-danger" onClick={() => { c.setFolderDeleteConfirmId(null); void c.removeFolder(folder); }}>删除分类</button>
                                                            </div>
                                                        </div>
                                                    ) : null}
                                                </div>
                                            </Dropdown>
                                        ))}
                                    </div>
                                </section>
                                {c.projectOptions.length ? (
                                    <section className="collection-filter-group assets-project-filter" aria-label="项目来源">
                                        <span className="collection-filter-label">项目来源</span>
                                        <div className="collection-filter-options">
                                            <button type="button" aria-pressed={c.projectFilter === "all"} className={`assets-filter-item ${c.projectFilter === "all" ? "is-active" : ""}`} onClick={() => { c.setProjectFilter("all"); c.setPage(1); }}>
                                                <span className="assets-filter-item-label">全部项目</span><span className="assets-filter-count">{c.allProjectsCount}</span>
                                            </button>
                                            {c.projectOptions.map((project) => {
                                                const count = c.remoteProjectCounts ? c.remoteProjectCounts[project] ?? 0 : c.activeAssets.filter((asset) => workspaceAssetProjectLabel(asset) === project).length;
                                                return <button key={project} type="button" aria-pressed={c.projectFilter === project} className={`assets-filter-item ${c.projectFilter === project ? "is-active" : ""}`} onClick={() => { c.setProjectFilter(project); c.setPage(1); }}><span className="assets-filter-item-label truncate">{project}</span><span className="assets-filter-count">{count}</span></button>;
                                            })}
                                        </div>
                                    </section>
                                ) : null}
                            </div>
                        </aside>
                        <section className="min-w-0">
                            <AssetsLibraryResults controller={c} />
                        </section>
                    </div>
                </div>
            </WorkspacePage>
            <AssetsLibraryDialogs controller={c} />
        </>
    );
}
