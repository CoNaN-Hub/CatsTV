import { Blocks, ChevronLeft, ChevronRight, Images, Plug, Plus, Search, Sun, Moon } from "lucide-react";
import { LayoutGroup, motion, useReducedMotion } from "motion/react";
import { useEffect, useMemo, useRef, useState, type ComponentType, type CSSProperties } from "react";
import { Link, useLocation } from "react-router";

import { BrandLogoFrame } from "@/components/brand/brand-logo";
import { WorkspaceSidebarTooltip } from "./workspace-sidebar-tooltip";
import { WorkspaceSidebarUpdate } from "@/components/layout/workspace-sidebar-update";
import { WorkspaceSidebarAccount } from "@/components/layout/workspace-sidebar-account";
import { WorkspaceSidebarSocialLinks } from "@/components/layout/workspace-sidebar-social-links";
import { Kbd } from "@/components/ui/base/kbd";
import { aceternityMotion } from "@/lib/aceternity-motion";
import "@/lib/plugins/builtin";
import { syncActiveClientPlugins } from "@/lib/plugins/plugin-client-loader";
import { usePluginSlot } from "@/lib/plugins/slot-registry";
import { cn } from "@/lib/utils";
import { preloadWorkspaceRoute } from "@/lib/workspace-route-modules";
import { useAppearanceStore } from "@/stores/use-appearance-store";
import { useThemeStore } from "@/stores/use-theme-store";
import { getDesktopAppBinding } from "@/services/desktop-runtime";
import { AnimatedThemeToggler } from "@/components/ui/animated-theme-toggler";
import { OnboardingEntry } from "@/components/onboarding/first-creation-guide";
import { WorkspaceProjectTree } from "./workspace-project-tree";

export type WorkspaceNavItem = {
    id: string;
    title: string;
    icon?: ComponentType<{ className?: string; strokeWidth?: number }>;
    to?: string;
    shortcut?: string;
    badge?: string | number;
    disabled?: boolean;
    action?: "search" | "assets";
    children?: WorkspaceNavItem[];
};

type WorkspaceNavGroup = {
    heading?: string;
    items: WorkspaceNavItem[];
};

const workspaceNavGroups: WorkspaceNavGroup[] = [{
    items: [
        { id: "new", title: "新建", icon: Plus, to: "/canvas?mode=new" },
        { id: "search", title: "搜索", icon: Search, action: "search", shortcut: "⌘K" },
        { id: "assets", title: "资产", icon: Images, action: "assets" },
        { id: "applications", title: "应用与模板", icon: Blocks, to: "/applications" },
        { id: "agents", title: "BeefTV MCP", icon: Plug, to: "/agents" },
    ],
}];

function WorkspaceSwitcher({ collapsed, onNavigate, onExpand, onCollapse }: { collapsed: boolean; onNavigate: () => void; onExpand: () => void; onCollapse: () => void }) {
    const appearance = useAppearanceStore((state) => state.appearance);

    if (collapsed) {
        return (
            <div className="app-workspace-sidebar-rail-header shrink-0">
                <button type="button" className="app-workspace-sidebar-rail-button" aria-label="展开侧栏菜单" title="展开侧栏菜单" onClick={onExpand}>
                    <ChevronRight className="size-4" strokeWidth={1.7} />
                </button>
            </div>
        );
    }

    return (
        <div className="app-workspace-sidebar-brand-row relative shrink-0 px-3 pt-3">
            <Link to="/" onClick={onNavigate} className="app-workspace-sidebar-brand-button group" aria-label={`${appearance.brandName}首页`}>
                <span className="flex min-w-0 items-center gap-2">
                    <BrandLogoFrame className="app-workspace-brand-mark grid size-8 shrink-0 place-items-center rounded-[var(--r-sm)] shadow-sm" logoClassName="size-5 object-contain" alt="" fallback={<span className="app-workspace-brand-placeholder" aria-hidden>B</span>} />
                    <span className="flex min-w-0">
                        <span className="app-workspace-brand-wordmark truncate text-[var(--fs-body)] leading-none font-semibold">{appearance.brandName}</span>
                    </span>
                </span>
            </Link>
            <button type="button" className="app-workspace-sidebar-collapse-button" aria-label="收起侧栏" title="收起侧栏" onClick={onCollapse}>
                <ChevronLeft className="size-4" strokeWidth={1.7} />
            </button>
        </div>
    );
}

function NavItem({
    item,
    activeId,
    onSelect,
    onAction,
    level = 0,
    collapsed = false,
}: {
    item: WorkspaceNavItem;
    activeId: string;
    onSelect: (id: string) => void;
    onAction: (action: NonNullable<WorkspaceNavItem["action"]>) => void;
    level?: number;
    collapsed?: boolean;
}) {
    const isActive = activeId === item.id;
    const hasChildren = Boolean(item.children?.length);
    const [isOpen, setIsOpen] = useState(false);
    const reducedMotion = useReducedMotion();

    // 激活分支自动展开（如设置分区子项），保证当前位置可见。
    useEffect(() => {
        if (isActive && hasChildren) setIsOpen(true);
    }, [isActive, hasChildren]);

    const Icon = item.icon;
    const rowStyle = collapsed ? undefined : ({ paddingLeft: `${level * 12 + 10}px` } as CSSProperties);

    const rowContent = (
        <>
            <span className="app-workspace-nav-main flex min-w-0 items-center gap-2.5">
                {Icon ? (
                    <span className="app-workspace-nav-icon" aria-hidden>
                        <Icon className="size-4 shrink-0" strokeWidth={1.8} />
                    </span>
                ) : (
                    <span className="size-1.5 shrink-0 rounded-full bg-current opacity-40" aria-hidden />
                )}
                {!collapsed ? <span className="app-workspace-nav-title truncate">{item.title}</span> : null}
            </span>
            <span className="app-workspace-nav-meta flex shrink-0 items-center gap-2">
                {item.disabled && !collapsed ? <span className="text-[var(--fs-micro)] font-normal text-foreground/35">正在开发</span> : null}
                {item.shortcut ? (
                    <Kbd className="hidden group-hover:inline-flex">{item.shortcut}</Kbd>
                ) : null}
                {item.badge !== undefined ? <span className="flex min-w-5 items-center justify-center rounded-full bg-primary/10 px-1.5 py-0.5 text-[var(--fs-tiny)] font-medium tabular-nums text-primary">{item.badge}</span> : null}
                {hasChildren ? <ChevronRight className={cn("size-3.5 shrink-0 text-foreground/40 transition-transform duration-200", isOpen && "rotate-90")} strokeWidth={2} /> : null}
            </span>
        </>
    );

    const rowClassName = cn(
        "app-workspace-nav-link group relative isolate flex min-h-11 w-full items-center justify-between gap-2 rounded-[var(--r-md)] px-3 py-2 text-[var(--fs-body)] transition-[color,transform] duration-200 select-none",
        collapsed && "is-collapsed",
        item.disabled ? "is-disabled text-foreground/30" : isActive ? "is-active font-medium" : "text-foreground/62 hover:bg-surface-hover hover:text-foreground",
    );
    const activePill = isActive ? (
        <motion.span
            layoutId="workspace-nav-active-pill"
            className="app-workspace-nav-active-pill"
            aria-hidden
            transition={reducedMotion ? { duration: 0 } : aceternityMotion.spring.dock}
        />
    ) : null;

    const handleClick = () => {
        if (item.action) {
            onAction(item.action);
            return;
        }
        if (hasChildren) {
            setIsOpen((open) => !open);
            return;
        }
        onSelect(item.id);
    };

    // 局部 const：闭包内 TS 保留窄化，供 preload 回调使用。
    const linkTo = item.to;
    const disabledLabel = item.disabled ? `${item.title}：正在开发` : undefined;

    return (
        <div className="flex w-full flex-col">
            {linkTo && !item.disabled ? (
                <Link
                    to={linkTo}
                    className={rowClassName}
                    data-nav-id={item.id}
                    style={rowStyle}
                    aria-label={collapsed ? item.title : undefined}
                    aria-current={isActive ? "page" : undefined}
                    title={collapsed ? item.title : undefined}
                    onClick={handleClick}
                    onFocus={() => preloadWorkspaceRoute(linkTo)}
                    onPointerDown={() => preloadWorkspaceRoute(linkTo)}
                    onPointerEnter={() => preloadWorkspaceRoute(linkTo)}
                >
                    {activePill}
                    {rowContent}
                </Link>
            ) : item.disabled ? (
                <span className={rowClassName} data-nav-id={item.id} style={rowStyle} aria-disabled="true" title={disabledLabel}>
                    {rowContent}
                </span>
            ) : (
                <button type="button" className={rowClassName} data-nav-id={item.id} style={rowStyle} aria-label={collapsed ? item.title : undefined} title={collapsed ? item.title : undefined} onClick={handleClick} aria-expanded={item.action === "assets" ? isActive : hasChildren ? isOpen : undefined}>
                    {activePill}
                    {rowContent}
                </button>
            )}

            {hasChildren && !collapsed ? (
                <div className={cn("grid transition-[grid-template-rows,opacity] duration-300 ease-in-out", isOpen ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0")}>
                    <div className="relative flex min-h-0 flex-col gap-0.5 overflow-hidden pt-0.5">
                        <span className="app-workspace-nav-guide-line" style={{ left: `${(level + 1) * 12 + 12.5}px` }} />
                        {item.children!.map((child) => (
                            <NavItem key={child.id} item={child} activeId={activeId} onSelect={onSelect} onAction={onAction} level={level + 1} collapsed={false} />
                        ))}
                    </div>
                </div>
            ) : null}
        </div>
    );
}

function NavGroup({ group, activeId, onNavigate, onAction, collapsed, primary }: { group: WorkspaceNavGroup; activeId: string; onNavigate: () => void; onAction: (action: NonNullable<WorkspaceNavItem["action"]>) => void; collapsed: boolean; primary: boolean }) {
    const [isOpen, setIsOpen] = useState(true);
    const hasActive = group.items.some((item) => item.id === activeId);

    // 激活项所在分组自动展开，保证当前位置可见。
    useEffect(() => {
        if (hasActive) setIsOpen(true);
    }, [hasActive]);

    const content = (
        <div className={cn("flex flex-col gap-2", primary && "app-workspace-primary-nav")}>
            {group.items.map((item) => (
                <NavItem key={item.id} item={item} activeId={activeId} onSelect={onNavigate} onAction={onAction} collapsed={collapsed} />
            ))}
        </div>
    );

    // 无标题分组（核心导航入口）常驻展示，不做折叠。
    if (!group.heading || collapsed) {
        return <div className="app-workspace-nav-group flex shrink-0 flex-col" data-nav-group-heading={group.heading || ""}>{content}</div>;
    }

    return (
        <div className="app-workspace-nav-group flex shrink-0 flex-col" data-nav-group-heading={group.heading}>
            <button type="button" onClick={() => setIsOpen((open) => !open)} aria-expanded={isOpen} className="app-workspace-nav-group-toggle select-none">
                <span className="app-workspace-nav-group-label">{group.heading}</span>
                <ChevronRight className={cn("size-3.5 shrink-0 text-foreground/35 transition-transform duration-200", isOpen && "rotate-90")} strokeWidth={2} />
            </button>
            <div className={cn("grid transition-[grid-template-rows,opacity] duration-300 ease-in-out", isOpen ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0")}>
                <div className="min-h-0 overflow-hidden pt-0.5">{content}</div>
            </div>
        </div>
    );
}

export function WorkspaceSidebarNav({ collapsed, assetsOpen, onNavigate, onOpenSearch, onOpenAssets, onExpand, onCollapse }: { collapsed: boolean; assetsOpen: boolean; onNavigate: () => void; onOpenSearch: () => void; onOpenAssets: () => void; onExpand: () => void; onCollapse: () => void }) {
    const theme = useThemeStore((state) => state.theme);
    const setTheme = useThemeStore((state) => state.setTheme);
    const themeActionLabel = theme === "dark" ? "切换到浅色模式" : "切换到深色模式";
    const { pathname } = useLocation();
    useEffect(() => {
        syncActiveClientPlugins();
    }, []);
    const pluginSidebarEntries = usePluginSlot("app.sidebar");
    const groups = useMemo(() => {
        if (!pluginSidebarEntries.length) return workspaceNavGroups;
        return [
            ...workspaceNavGroups,
            {
                items: pluginSidebarEntries.map((entry) => ({
                    id: entry.payload.id,
                    title: entry.payload.label,
                    icon: Plug,
                    to: entry.payload.path,
                    badge: entry.payload.badge,
                })),
            },
        ];
    }, [pluginSidebarEntries]);

    const rawSlug = pathname.split("/").filter(Boolean)[0] || "home";
    const matchedPluginNav = pluginSidebarEntries.find((entry) => pathname === entry.payload.path || pathname.startsWith(`${entry.payload.path}/`));
    const activeId = assetsOpen ? "assets" : matchedPluginNav?.payload.id ?? rawSlug;
    const onAction = (action: NonNullable<WorkspaceNavItem["action"]>) => {
        if (action === "search") onOpenSearch();
        else onOpenAssets();
    };

    const scrollRef = useRef<HTMLDivElement>(null);
    const [scrollState, setScrollState] = useState({ hasTopFade: false, hasBottomFade: false });
    const handleScroll = () => {
        const element = scrollRef.current;
        if (!element) return;
        const { scrollTop, scrollHeight, clientHeight } = element;
        setScrollState({
            hasTopFade: scrollTop > 0,
            hasBottomFade: scrollTop + clientHeight < scrollHeight - 1,
        });
    };
    useEffect(() => {
        handleScroll();
    }, [groups]);

    return (
        <div className={cn("app-workspace-sidebar-nav flex h-full shrink-0 flex-col", collapsed && "is-collapsed")}>
            <WorkspaceSwitcher collapsed={collapsed} onNavigate={onNavigate} onExpand={onExpand} onCollapse={onCollapse} />

            <LayoutGroup id="workspace-sidebar-nav">
            <div
                ref={scrollRef}
                onScroll={handleScroll}
                className={cn("app-workspace-sidebar-scroll-area flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-3 pb-3 pt-7", collapsed && "is-collapsed", scrollState.hasTopFade && "has-top-fade", scrollState.hasBottomFade && "has-bottom-fade")}
            >
                {groups.map((group, index) => (
                    <NavGroup key={index} group={group} activeId={activeId} onNavigate={onNavigate} onAction={onAction} collapsed={collapsed} primary={index === 0} />
                ))}
                {!collapsed ? <WorkspaceProjectTree onNavigate={onNavigate} /> : null}
            </div>
            </LayoutGroup>

            <div className="app-workspace-sidebar-footer shrink-0 px-3 py-3">
                <OnboardingEntry compact={collapsed} />
                <WorkspaceSidebarSocialLinks collapsed={collapsed} onExpand={onExpand} />
                <div className={cn("app-workspace-sidebar-utility-row", collapsed && "is-collapsed")}>
                    <WorkspaceSidebarUpdate collapsed={collapsed} leading={<WorkspaceSidebarAccount collapsed={collapsed} />} />
                    <WorkspaceSidebarTooltip title={themeActionLabel}>
                        <span className="app-workspace-theme-trigger">
                            <AnimatedThemeToggler theme={theme} onThemeChange={setTheme} aria-label={themeActionLabel} className="app-workspace-theme-action">
                                {theme === "dark" ? <Sun className="size-4" /> : <Moon className="size-4" />}
                            </AnimatedThemeToggler>
                        </span>
                    </WorkspaceSidebarTooltip>
                </div>
            </div>
        </div>
    );
}
