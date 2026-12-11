import { Link2, Palette, Plug, Search, Workflow, X } from "lucide-react";
import { Link, useLocation, useSearchParams } from "react-router";
import { useEffect, useRef } from "react";
import { WorkspacePage } from "@/components/layout/workspace-page";
import { WorkspaceState } from "@/components/layout/workspace-state";
import { useUserStore } from "@/stores/use-user-store";
import { usePluginStore } from "@/stores/use-plugin-store";
import PluginsCatalog from "@/pages/plugins";
import SkillMarketplace from "@/pages/skills/marketplace";
import { ToolboxNavigation } from "@/pages/tools/toolbox-navigation";
import { FeaturedSkills } from "./featured-skills";
import { applicationSearch, toolboxTab } from "./navigation";
import "./applications.css";

const pluginTabs = [
    { value: "builtin", label: "已安装插件" },
    { value: "plugins", label: "插件市场" },
    { value: "skills", label: "技能" },
] as const;

const externalIntegrations = [
    { id: "beeftv-plugin-comfyui", name: "ComfyUI", icon: Workflow, description: "把本机或局域网的工作流接入画布，用于图片、视频和音频生成。" },
    { id: "beeftv-plugin-runninghub", name: "RunningHub", icon: Workflow, description: "把云端工作流和 AI 应用作为模型接入画布。" },
    { id: "beeftv-plugin-eagle-asset-connector", name: "Eagle 素材库", icon: Plug, description: "在资产中浏览 Eagle 文件夹，读取和整理原始素材。" },
] as const;

function Connections({ query, pluginsEnabled }: { query: string; pluginsEnabled: boolean }) {
    const [params] = useSearchParams();
    const installations = usePluginStore((state) => state.installations);
    const { state } = useLocation();
    const search = query.trim().toLocaleLowerCase();
    const entries = pluginsEnabled ? externalIntegrations.filter(entry => `${entry.name} ${entry.description}`.toLocaleLowerCase().includes(search)) : [];
    const showMcp = "beeftv mcp 外部助手 画布".includes(search);
    return <div className="toolbox-connector-grid">
        {entries.map(({ id, name, icon: Icon, description }) => {
            const installed = installations.some(item => item.manifest.id === id);
            return <article className="toolbox-connector" key={id}>
                <span className="toolbox-icon"><Icon aria-hidden /></span>
                <h2>{name}</h2>
                <p>{description}</p>
                <Link to={{ search: applicationSearch(params, installed ? "builtin" : "plugins", { q: name }).toString() }} state={state}>
                    {installed ? "管理插件" : "查看插件"}
                </Link>
            </article>;
        })}
        {showMcp ? <article className="toolbox-connector">
            <span className="toolbox-icon"><Link2 aria-hidden /></span>
            <h2>BeefTV MCP</h2>
            <p>让外部助手通过 BeefTV 的接口访问画布及其素材。</p>
            <Link to="/agents">查看连接方式</Link>
        </article> : null}
        {!entries.length && !showMcp ? <WorkspaceState title="没有匹配的连接器" description="试试其他关键词。" /> : null}
    </div>;
}

export default function ToolboxCatalog({ backPath, originCanvasId }: { backPath: string; originCanvasId?: string }) {
    const [params, setParams] = useSearchParams();
    const { state } = useLocation();
    const input = useRef<HTMLInputElement>(null);
    const content = useRef<HTMLDivElement>(null);
    const pluginsEnabled = useUserStore((state) => state.features.pluginCenterEnabled);
    const tab = toolboxTab(params);
    const query = params.get("q") || "";
    const pluginCatalog = tab === "builtin" || tab === "plugins";
    const pluginArea = pluginCatalog || tab === "skills";
    const label = tab === "skills" ? "技能" : tab === "connectors" ? "连接器" : tab === "inspiration" ? "灵感" : "插件";
    const setQuery = (value: string) => setParams(previous => {
        const next = new URLSearchParams(previous);
        if (value) next.set("q", value);
        else next.delete("q");
        return next;
    }, { replace: true, preventScrollReset: true, state });

    useEffect(() => { content.current?.scrollTo({ top: 0 }); }, [tab]);

    return <WorkspacePage className="toolbox-page" scroll={false}>
        <ToolboxNavigation backPath={backPath} />
        <div className="toolbox-catalog-scroll app-workspace-scroll" ref={content}>
            <h1 className="sr-only">{pluginArea ? "插件" : label}</h1>
            {pluginArea ? <nav className="toolbox-plugin-nav" aria-label="插件管理">
                {pluginTabs.filter(({ value }) => pluginsEnabled || value === "skills").map(({ value, label: tabLabel }) =>
                    <Link key={value} to={{ search: (tab === value ? params : applicationSearch(params, value)).toString() }}
                        state={state} aria-current={tab === value ? "page" : undefined}>{tabLabel}</Link>)}
            </nav> : null}
            <div className="toolbox-search" role="search">
                <Search aria-hidden />
                <input ref={input} type="search" aria-label={`搜索${label}`} placeholder={`搜索${label}`} value={query} onChange={event => setQuery(event.target.value)} />
                {query ? <button type="button" aria-label="清空搜索" onClick={() => { setQuery(""); input.current?.focus(); }}><X aria-hidden /></button> : null}
            </div>
            {tab === "builtin" && pluginsEnabled && !query.trim() ? <section className="toolbox-agent" aria-labelledby="toolbox-agent-title">
                <span className="toolbox-icon"><Palette aria-hidden /></span>
                <div>
                    <h2 id="toolbox-agent-title">画布 Agent</h2>
                    <p>在画布对话中引用素材，调用已启用的技能和插件。</p>
                </div>
                <Link to={originCanvasId ? backPath : "/canvas"}>{originCanvasId ? "返回画布" : "打开画布"}</Link>
            </section> : null}
            {tab === "skills" ? <SkillMarketplace query={query} /> : null}
            {pluginCatalog && pluginsEnabled ? <PluginsCatalog key={tab} mode={tab} query={query} clearSearch={() => setQuery("")} /> : null}
            {pluginCatalog && !pluginsEnabled ? <WorkspaceState icon="empty" title="插件暂不可用" description="当前工作区未启用插件中心。" /> : null}
            {tab === "connectors" ? <Connections query={query} pluginsEnabled={pluginsEnabled} /> : null}
            {tab === "inspiration" ? <div className="applications-discovery">
                <FeaturedSkills query={query} />
                {query.trim() ? <SkillMarketplace query={query} preview /> : null}
            </div> : null}
        </div>
    </WorkspacePage>;
}
