import { useId, useState, type KeyboardEvent } from "react";
import { Dropdown } from "antd";
import { Maximize2, SlidersHorizontal, Upload, X } from "lucide-react";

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
    const [localTab, setLocalTab] = useState<AssetsTab>("history");
    const tab = activeTab ?? localTab;
    const c = useAssetsPageController(tab);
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
                <h2 id={`${id}-title`}>资产</h2>
                <div className="workspace-assets-header-actions">
                    <IconButton icon={Maximize2} aria-label="展开资产页" title="展开资产页" onClick={() => onExpand(tab)} />
                    <IconButton icon={X} aria-label="关闭资产面板" title="关闭资产面板" onClick={onClose} />
                </div>
            </header>
            <div className="workspace-assets-navigation">
                <div className="workspace-assets-tabs" role="tablist" aria-label="资产分类">
                    {assetTabOptions.map(({ value, label }, index) => (
                        <button key={value} type="button" id={`${id}-${value}`} role="tab" aria-selected={tab === value} aria-controls={`${id}-content`} tabIndex={tab === value ? 0 : -1} onClick={() => selectTab(value)} onKeyDown={(event) => tabKeyDown(event, index)}>{label}</button>
                    ))}
                </div>
                {tab !== "templates" ? <AssetsViewToggle value={c.assetViewMode} onChange={c.setAssetViewMode} compact /> : null}
            </div>
            <div id={`${id}-content`} className="workspace-assets-tab-content" role="tabpanel" aria-labelledby={`${id}-${tab}`}>
                {tab === "history" ? <AssetsHistorySection controller={c} compact /> : null}
                {tab === "personal" ? <WorkspaceAssetsLibrary controller={c} /> : null}
                {tab === "templates" ? <AssetsTemplates compact /> : null}
            </div>
            {tab !== "templates" ? (
                <footer className="workspace-assets-footer">
                    <Dropdown trigger={["click"]} placement="topLeft" menu={{ items: importItems }}>
                        <button className="workspace-assets-import" type="button" aria-haspopup="menu"><Upload aria-hidden />本地导入</button>
                    </Dropdown>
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

function WorkspaceAssetsLibrary({ controller: c }: { controller: AssetsPageController }) {
    return (
        <>
            <div className="workspace-assets-toolbar">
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
