import { useId, useState, type KeyboardEvent } from "react";
import { Dropdown } from "antd";
import { ArrowLeft, BookUser, Folder, Maximize2, Plus, ScanFace, Star, SlidersHorizontal, Upload, X } from "lucide-react";

import { IconButton } from "@/components/ui/base/buttons";
import { AssetsFilterSelect, AssetsSearchInput, AssetsViewToggle } from "./assets-controls";
import { AssetsHistorySection } from "./assets-generation-history";
import { AssetsLibraryDialogs, AssetsLibraryFileInputs, AssetsLibraryResults, assetsCreateMenuItems } from "./assets-library-content";
import { assetTabOptions } from "./assets-navigation";
import { assetSortOptions, kindOptions, type AssetsTab } from "./assets-shared";
import { AssetsTemplates } from "./assets-templates";
import { useAssetsPageController, type AssetsPageController } from "./use-assets-page-controller";
import "@/styles/assets-reference-baseline.css";
import "./workspace-assets.css";

export type { AssetsTab } from "./assets-shared";

export function WorkspaceAssetsPanel({ activeTab, onTabChange, onClose, onExpand }: {
    activeTab?: AssetsTab;
    onTabChange?: (tab: AssetsTab) => void;
    onClose: () => void;
    onExpand: (tab: AssetsTab) => void;
}) {
    const id = useId();
    const [localTab, setLocalTab] = useState<AssetsTab>("personal");
    const tab = activeTab ?? localTab;
    const c = useAssetsPageController(tab);
    const [browseAll, setBrowseAll] = useState(false);
    const directory = tab === "personal" && !browseAll && c.folderFilter === "all" && !c.favoritesOnly && c.kindFilter === "all";
    const selectTab = (next: AssetsTab) => {
        if (next === tab) return;
        setLocalTab(next);
        onTabChange?.(next);
    };
    const tabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
        const length = assetTabOptions.length;
        let nextIndex: number;
        switch (event.key) {
            case "ArrowLeft": nextIndex = (index + length - 1) % length; break;
            case "ArrowRight": nextIndex = (index + 1) % length; break;
            case "Home": nextIndex = 0; break;
            case "End": nextIndex = length - 1; break;
            default: return;
        }
        event.preventDefault();
        const next = assetTabOptions[nextIndex].value;
        selectTab(next);
        document.getElementById(`${id}-${next}`)?.focus();
    };
    const importItems = assetsCreateMenuItems(c).filter((item) => tab === "personal" || item.key !== "folder");

    return (
        <section className="workspace-assets-panel" aria-labelledby={`${id}-title`} data-canvas-no-zoom data-canvas-no-drag data-canvas-wheel-scroll>
            <header className="workspace-assets-header">
                <h2 id={`${id}-title`}>素材库</h2>
                <div className="workspace-assets-header-actions">
                    <IconButton icon={Maximize2} aria-label="展开素材库" title="展开素材库" onClick={() => onExpand(tab)} />
                    <IconButton icon={X} aria-label="关闭素材库" title="关闭素材库" onClick={onClose} />
                </div>
            </header>
            <div className="workspace-assets-navigation">
                <div className="workspace-assets-tabs" role="tablist" aria-label="素材库分类">
                    {assetTabOptions.map(({ value, label }, index) => (
                        <button key={value} type="button" id={`${id}-${value}`} role="tab" aria-selected={tab === value} aria-controls={`${id}-content`} tabIndex={tab === value ? 0 : -1} onClick={() => selectTab(value)} onKeyDown={(event) => tabKeyDown(event, index)}>{label}</button>
                    ))}
                </div>
                {!directory && tab !== "templates" ? <AssetsViewToggle value={c.assetViewMode} onChange={c.setAssetViewMode} compact /> : null}
            </div>
            <div id={`${id}-content`} className="workspace-assets-tab-content" role="tabpanel" aria-labelledby={`${id}-${tab}`}>
                {tab === "history" ? <AssetsHistorySection controller={c} compact /> : null}
                {tab === "personal" ? <WorkspaceAssetsLibrary controller={c} directory={directory} browse={setBrowseAll} /> : null}
                {tab === "templates" ? <AssetsTemplates compact /> : null}
            </div>
            {tab !== "templates" ? (
                <footer className="workspace-assets-footer" style={directory ? { display: "contents" } : undefined}>
                    {!directory && <Dropdown trigger={["click"]} placement="topLeft" menu={{ items: importItems }}>
                        <button className="workspace-assets-import" type="button" aria-haspopup="menu"><Upload aria-hidden />本地导入</button>
                    </Dropdown>}
                    <AssetsLibraryFileInputs controller={c} />
                    <AssetsLibraryDialogs controller={c} />
                </footer>
            ) : null}
        </section>
    );
}

const compactKindOptions = [
    ...kindOptions.map((option) => option.value === "all" ? { ...option, label: "全部类型" } : option),
    { value: "model", label: "3D 模型" },
] as const;

function WorkspaceAssetsLibrary({ controller: c, directory, browse }: {
    controller: AssetsPageController; directory: boolean; browse: (active: boolean) => void;
}) {
    const preset = (name: string) => c.folders.find(folder => folder.name === name)?.id ?? "preset:" + name;
    const shortcuts = [
        { label: "收藏", value: "favorites", icon: Star, count: c.favoriteCount },
        { label: "主体", value: preset("主体"), icon: ScanFace, count: c.folderCounts[preset("主体")] },
        { label: "AI角色库", value: preset("AI角色库"), icon: BookUser, count: c.folderCounts[preset("AI角色库")] },
    ];
    const folders = [
        { label: "角色", value: "builtin:character", count: c.builtinFolderCounts.character },
        { label: "场景", value: "builtin:environment", count: c.builtinFolderCounts.environment },
        { label: "道具", value: "builtin:prop", count: c.builtinFolderCounts.prop },
        { label: "风格", value: preset("风格"), count: c.folderCounts[preset("风格")] },
        { label: "音效", value: "audio", count: c.kindCounts.get("audio") },
        { label: "其他", value: "builtin:other", count: c.builtinFolderCounts.other },
        ...c.folders.filter(f => !["主体", "AI角色库", "风格"].includes(f.name)).map(f => ({ label: f.name, value: f.id, count: c.folderCounts[f.id] })),
    ];
    function open(value: string) {
        browse(!!value);
        c.setFolderFilter(value && !["favorites", "audio"].includes(value) ? value : "all");
        c.setFavoritesOnly(value === "favorites");
        c.setKindFilter(value === "audio" ? "audio" : "all");
        c.setFiltersOpen(false);
        c.setProjectFilter("all");
        c.setKeyword("");
        c.setSelectedIds([]);
        c.setPage(1);
    }
    const active = c.favoritesOnly ? "收藏" : [...shortcuts, ...folders].find(f => f.value === c.folderFilter)?.label
        ?? (c.kindFilter === "audio" ? "音效" : "全部素材");
    if (directory) return <>
        <div className="workspace-assets-toolbar">
            <AssetsSearchInput label="搜索素材" value={c.keyword} onChange={value => { c.setKeyword(value); c.setPage(1); }} />
            <Dropdown trigger={["click"]} menu={{ items: assetsCreateMenuItems(c) }}>
                <button type="button" className="media-add" aria-label="添加素材或文件夹"><Plus size={17}/></button>
            </Dropdown>
        </div>
        {c.keyword ? <div className="workspace-assets-scroll"><AssetsLibraryResults controller={c} compact /></div> : <div className="workspace-assets-scroll media-directory">
            {shortcuts.map(({ label, value, icon: Icon, count }) => <button key={value} onClick={() => open(value)}>
                <span><Icon size={17}/></span>{label}<small>{count ?? 0}</small>
            </button>)}
            <div className="media-folder-title"><span>我的文件夹</span><button onClick={() => open("all")}>全部素材</button></div>
            {folders.map(({ label, value, count }) => <button key={value} onClick={() => open(value)}>
                <Folder size={24} fill="currentColor" strokeWidth={1}/><strong>{label}</strong><small>{count ?? 0}</small>
            </button>)}
        </div>}
    </>;
    return (
        <>
            <div className="workspace-assets-toolbar">
                <button className="media-back" onClick={() => open("")} aria-label="返回素材目录"><ArrowLeft size={16}/>{active}</button>
            </div>
            <div className="workspace-assets-toolbar workspace-assets-filters">
                <AssetsFilterSelect label="素材类型" value={c.kindFilter} options={compactKindOptions} onChange={(kind) => { c.setKindFilter(kind as typeof c.kindFilter); c.setPage(1); }} />
                <AssetsSearchInput label="搜索素材" value={c.keyword} onChange={(keyword) => { c.setKeyword(keyword); c.setPage(1); }} />
                <IconButton icon={SlidersHorizontal} size="sm" aria-label="筛选素材" title="筛选素材" aria-pressed={c.filtersOpen} active={c.filtersOpen} onClick={() => c.setFiltersOpen((open) => !open)} />
            </div>
            {c.filtersOpen ? (
                <div className="workspace-assets-toolbar workspace-assets-filters" role="group" aria-label="素材筛选条件">
                    <AssetsFilterSelect label="素材分类" value={c.folderFilter} options={[
                        { value: "all", label: "全部分类" },
                        { value: "uncategorized", label: "未分类" },
                        ...c.folderSelectOptions.filter(({ value }) => value),
                    ]} onChange={(folder) => { c.setFolderFilter(folder); c.setPage(1); }} />
                    {c.projectOptions.length ? <AssetsFilterSelect label="项目来源" value={c.projectFilter} options={[
                        { value: "all", label: "全部项目" },
                        ...c.projectOptions.map((project) => ({ value: project, label: project })),
                    ]} onChange={(project) => { c.setProjectFilter(project); c.setPage(1); }} /> : null}
                    <AssetsFilterSelect label="素材排序" value={c.sortOrder} options={assetSortOptions} onChange={c.setSortOrder} />
                </div>
            ) : null}
            <div className="workspace-assets-scroll">
                <AssetsLibraryResults controller={c} compact />
            </div>
        </>
    );
}
