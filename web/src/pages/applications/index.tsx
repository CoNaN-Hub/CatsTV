import Inspiration from "@/pages/inspiration";
import { Search, X } from "lucide-react";
import { Link, useLocation, useSearchParams } from "react-router";
import { useEffect, useRef } from "react";
import { WorkspacePage } from "@/components/layout/workspace-page";
import { WorkspaceState } from "@/components/layout/workspace-state";
import { appSearch } from "@/lib/app-routing";
import { useUserStore } from "@/stores/use-user-store";
import PluginsCatalog from "@/pages/plugins";
import SkillMarketplace from "@/pages/skills/marketplace";
import { ToolboxNavigation } from "@/pages/tools/toolbox-navigation";
import { applicationSearch, toolboxTab } from "./navigation";
import "./applications.css";

const pluginTabs = [
    { value: "builtin", label: "已安装" },
    { value: "plugins", label: "插件市场" },
] as const;

export default function ToolboxCatalog() {
    const [params, setParams] = useSearchParams();
    const { state } = useLocation();
    const input = useRef<HTMLInputElement>(null);
    const content = useRef<HTMLDivElement>(null);
    const pluginsEnabled = useUserStore((store) => store.features.pluginCenterEnabled);
    const tab = toolboxTab(params);
    const query = params.get("q") || "";
    const pluginCatalog = tab === "builtin" || tab === "plugins";
    const label = tab === "skills" ? "Skill" : tab === "inspiration" ? "灵感" : "插件";
    const setQuery = (value: string) => {
        // 刚切换标签就输入时，地址已更新，上一帧的 params 还可能指向旧标签。
        const next = new URLSearchParams(appSearch());
        if (value) next.set("q", value);
        else next.delete("q");
        setParams(next, { replace: true, preventScrollReset: true, state });
    };

    const subtab = params.get("skillTab");
    useEffect(() => { content.current?.scrollTo({ top: 0 }); }, [tab, subtab]);
    const searchLabel = tab === "skills" ? "搜索 Skill" : "搜索" + label;
    const search = <div className="toolbox-search" role="search">
        <Search aria-hidden />
        <input ref={input} type="search" aria-label={searchLabel} placeholder={searchLabel} value={query} onChange={event => setQuery(event.target.value)} />
        {query ? <button type="button" aria-label="清空搜索" onClick={() => { setQuery(""); input.current?.focus(); }}><X aria-hidden /></button> : null}
    </div>;

    return <WorkspacePage className="toolbox-page" scroll={false}>
        <ToolboxNavigation />
        <div className="toolbox-catalog-scroll app-workspace-scroll" ref={content}>
            <h1 className="sr-only">{label}</h1>
            {pluginCatalog && (pluginsEnabled ? <>
                <div className="applications-toolbar">
                    <nav className="toolbox-plugin-nav" aria-label="插件管理">
                        {pluginTabs.map(({ value, label: tabLabel }) =>
                            <Link key={value} to={{ search: applicationSearch(params, value).toString() }}
                                state={state} aria-current={tab === value ? "page" : undefined}>{tabLabel}</Link>)}
                    </nav>
                    {search}
                </div>
                <PluginsCatalog mode={tab} query={query} clearSearch={() => setQuery("")} />
            </> : <WorkspaceState icon="empty" title="插件暂不可用" description="当前工作区未启用插件中心。" />)}
            {tab === "inspiration" && <Inspiration search={search} query={query} clear={() => setQuery("")} scroll={() => content.current?.scrollTo({ top: 0 })} />}
            {tab === "skills" && <SkillMarketplace query={query} search={search} />}
        </div>
    </WorkspacePage>;
}
