import { Grid2X2, Lightbulb, Link2, Plug, Wrench } from "lucide-react";
import { Link, useLocation, useSearchParams } from "react-router";
import { applicationSearch, toolboxTab, type ApplicationTab } from "@/pages/applications/navigation";
import "./toolbox.css";

const workspaceTabs = [
    { value: "tools", label: "工具", icon: Wrench },
    { value: "builtin", label: "插件", icon: Link2 },
    { value: "connectors", label: "连接器", icon: Plug },
    { value: "inspiration", label: "灵感", icon: Lightbulb },
] as const;

export function ToolboxNavigation({ backPath }: { backPath: string }) {
    const [params] = useSearchParams();
    const { state } = useLocation();
    const tab = toolboxTab(params);
    const group: ApplicationTab = tab === "skills" || tab === "plugins" ? "builtin" : tab;

    return <header className="toolbox-header">
        <Link to={backPath} className="toolbox-canvas-link" aria-label="返回画布"><Grid2X2 aria-hidden />画布</Link>
        <nav className="toolbox-primary-nav" aria-label="工作台导航">
            {workspaceTabs.map(({ value, label, icon: Icon }) => {
                const selected = group === value;
                return <Link key={value} to={{ pathname: "/tools", search: (selected ? params : applicationSearch(params, value)).toString() }}
                    state={state} aria-current={selected ? "page" : undefined}>
                    <Icon aria-hidden />{label}
                </Link>;
            })}
        </nav>
    </header>;
}
