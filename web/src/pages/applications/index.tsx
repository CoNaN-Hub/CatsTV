import { Search, X } from "lucide-react";
import { Link, useSearchParams } from "react-router";
import { useEffect, useRef } from "react";
import { Button } from "antd";
import { PageHeader, WorkspacePage } from "@/components/layout/workspace-page";
import { WorkspaceState } from "@/components/layout/workspace-state";
import { useUserStore } from "@/stores/use-user-store";
import PluginsCatalog from "@/pages/plugins";
import SkillMarketplace from "@/pages/skills/marketplace";
import { CatalogSectionHeading } from "./catalog-controls";
import { FeaturedSkills } from "./featured-skills";
import { applicationSearch, applicationTabs } from "./navigation";
import "./applications.css";

export default function ApplicationsPage() {
    const [params, setParams] = useSearchParams();
    const scroller = useRef<HTMLDivElement>(null);
    const input = useRef<HTMLInputElement>(null);
    const pluginsEnabled = useUserStore((state) => state.features.pluginCenterEnabled);
    const currentTab = applicationTabs.find(({ value }) => value === params.get("tab"))?.value || "featured";
    const query = params.get("q") || "";
    const hasQuery = Boolean(query.trim());
    const selectedSkillTab = params.get("skillTab");
    const pluginTabSelected = currentTab === "builtin" || currentTab === "plugins";
    const setQuery = (value: string) => setParams((previous) => {
        const next = new URLSearchParams(previous);
        if (value) next.set("q", value);
        else next.delete("q");
        return next;
    }, { replace: true, preventScrollReset: true });

    useEffect(() => {
        if (scroller.current) scroller.current.scrollTop = 0;
    }, [currentTab, selectedSkillTab, query]);

    return <WorkspacePage className="applications-page" scroll={false}>
        <PageHeader title="应用与模板" actions={<div className="applications-search" role="search">
            <Search aria-hidden />
            <input ref={input} type="search" aria-label="搜索应用与模板" placeholder="搜索应用与模板" value={query} onChange={(event) => setQuery(event.target.value)} />
            {query ? <button type="button" aria-label="清空搜索" onClick={() => { setQuery(""); input.current?.focus(); }}><X aria-hidden /></button> : null}
        </div>} />

        <nav className="applications-tabs" aria-label="应用与模板导航">
            {applicationTabs.filter(({ value }) => pluginsEnabled || (value !== "builtin" && value !== "plugins")).map(({ value, label }) => (
                <Link key={value} to={{ search: (value === currentTab ? params : applicationSearch(params, value)).toString() }}
                    aria-current={value === currentTab ? "page" : undefined} preventScrollReset>{label}</Link>
            ))}
        </nav>

        <div className="applications-content app-workspace-scroll" ref={scroller}>
            {currentTab === "featured" ? <div className="applications-discovery">
                <FeaturedSkills query={query} />
                {hasQuery ? <section className="applications-discovery-section" aria-labelledby="applications-skill-results">
                    <CatalogSectionHeading id="applications-skill-results" title="技能模板" tab="skills" linkLabel="查看全部结果" />
                    <SkillMarketplace query={query} preview />
                </section> : null}
                {pluginsEnabled ? <PluginsCatalog mode="featured" query={query} clearSearch={() => setQuery("")} /> : null}
                {pluginsEnabled && hasQuery ? <Link className="applications-market-search-link" to={{ search: applicationSearch(params, "plugins").toString() }}>在插件市场搜索</Link> : null}
            </div> : null}
            {currentTab === "skills" ? <SkillMarketplace query={query} /> : null}
            {pluginTabSelected && pluginsEnabled ? <PluginsCatalog mode={currentTab} query={query} clearSearch={() => setQuery("")} /> : null}
            {pluginTabSelected && !pluginsEnabled ? <WorkspaceState icon="empty" title="插件暂不可用" description="当前本地工作区未启用此模块。"
                action={<Button type="primary" onClick={() => setParams(applicationSearch(params, "featured"), { replace: true })}>返回精选</Button>} /> : null}
        </div>
    </WorkspacePage>;
}
