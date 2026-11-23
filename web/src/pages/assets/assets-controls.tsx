import { ChevronDown, LayoutGrid, List, Search } from "lucide-react";

import { IconButton } from "@/components/ui/base/buttons";
import type { AssetViewMode } from "./assets-shared";

const assetViews = {
    grid: { icon: LayoutGrid, label: "网格视图" },
    list: { icon: List, label: "列表视图" },
};

export function AssetsViewToggle({ value, onChange, compact = false }: {
    value: AssetViewMode;
    onChange: (value: AssetViewMode) => void;
    compact?: boolean;
}) {
    const views: AssetViewMode[] = compact ? ["list", "grid"] : ["grid", "list"];
    return (
        <div className={compact ? "workspace-assets-view-toggle" : "assets-view-toggle"} role="group" aria-label="资产视图">
            {views.map((view) => {
                const { icon, label } = assetViews[view];
                const selected = value === view;
                return <IconButton key={view} size="sm" icon={icon} aria-label={label} title={label} aria-pressed={selected} active={selected} className={selected ? "is-active" : undefined} onClick={() => onChange(view)} />;
            })}
        </div>
    );
}

export function AssetsSearchInput({ value, onChange, label }: {
    value: string;
    onChange: (value: string) => void;
    label: string;
}) {
    return (
        <label className="assets-search-input">
            <Search aria-hidden />
            <input type="search" aria-label={label} placeholder={label} value={value} onChange={(event) => onChange(event.target.value)} />
        </label>
    );
}

export function AssetsFilterSelect<Value extends string>({ label, value, options, onChange }: {
    label: string;
    value: Value;
    options: ReadonlyArray<{ value: Value; label: string }>;
    onChange: (value: Value) => void;
}) {
    return (
        <label className="workspace-assets-filter-select">
            <select aria-label={label} value={value} onChange={(event) => onChange(event.target.value as Value)}>
                {options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select>
            <ChevronDown aria-hidden />
        </label>
    );
}
