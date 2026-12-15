import { FolderOpen, History, LayoutTemplate } from "lucide-react";

import { cn } from "@/lib/utils";
import type { AssetsTab } from "./assets-shared";

export const assetTabOptions = [
    { value: "personal", label: "资产", icon: FolderOpen },
    { value: "history", label: "历史", icon: History },
    { value: "templates", label: "模板", icon: LayoutTemplate },
] as const;

export function AssetsSourceRail({ activeTab, onSelect, historyCount, libraryCount, showTemplates = true }: {
    activeTab: AssetsTab;
    onSelect: (tab: AssetsTab) => void;
    historyCount?: number;
    libraryCount?: number;
    showTemplates?: boolean;
}) {
    return (
        <nav className="assets-library-source-rail" aria-label="资产来源导航">
            <div className="assets-library-source-rail-inner">
                {assetTabOptions.filter(({ value }) => showTemplates || value !== "templates").map(({ value, label, icon: Icon }) => {
                    const count = value === "history" ? historyCount : value === "personal" ? libraryCount : undefined;
                    return (
                        <button key={value} type="button" className={cn("assets-library-source-rail-item", activeTab === value && "is-active")} aria-current={activeTab === value ? "page" : undefined} onClick={() => onSelect(value)}>
                            <span className="assets-library-source-rail-icon"><Icon className="size-3.5" aria-hidden /></span>
                            <span>{value === "personal" ? "个人资产库" : value === "history" ? "生成历史" : label}</span>
                            {count != null ? <span className="assets-filter-count">{count}</span> : null}
                        </button>
                    );
                })}
            </div>
        </nav>
    );
}
