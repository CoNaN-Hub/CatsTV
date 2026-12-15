import { Popover } from "antd";
import { Check, ChevronRight, CircleHelp, Globe, MessagesSquare, Monitor, Moon, Settings, Sun, SunMoon, type LucideIcon } from "lucide-react";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

import { AccountSettingsModal } from "@/components/account-settings/account-settings-modal";
import { resolveEmbeddedAssetUrl } from "@/lib/embedded-runtime";
import { useInterfaceLanguage } from "@/stores/use-interface-language";
import { useThemeStore } from "@/stores/use-theme-store";
import { WorkspaceSidebarSocialLinks } from "./workspace-sidebar-social-links";
import "./workspace-sidebar-account.css";

const languages = [
    { value: "zh-CN", label: "简体中文" },
    { value: "en-US", label: "English" },
] as const;

type Submenu = "language" | "appearance" | "contact";
type MenuState = { expanded: Submenu | null; setExpanded: React.Dispatch<React.SetStateAction<Submenu | null>> };

function AccountSubmenu({ name, label, icon: Icon, group, expanded, setExpanded, children }: MenuState & {
    name: Submenu;
    label: string;
    icon: LucideIcon;
    group: string;
    children: ReactNode;
}) {
    const id = useId();
    const triggerRef = useRef<HTMLButtonElement>(null);
    const optionsRef = useRef<HTMLDivElement>(null);
    const focusOnOpen = useRef(false);
    const timer = useRef<number>(undefined);
    const allowHover = useRef(false);
    const open = expanded === name;
    const clearTimer = () => window.clearTimeout(timer.current);
    useEffect(() => clearTimer, []);
    const focusSelected = () => {
        const options = optionsRef.current;
        const selected = options?.querySelector<HTMLElement>('[aria-pressed="true"]') ?? options?.querySelector<HTMLElement>("button, a[href]");
        selected?.focus();
    };
    useLayoutEffect(() => {
        if (open && focusOnOpen.current) focusSelected();
        focusOnOpen.current = false;
    }, [open]);
    const openAndFocus = () => {
        clearTimer();
        if (open) return focusSelected();
        focusOnOpen.current = true;
        setExpanded(name);
    };
    const onKey = (event: KeyboardEvent) => {
        if (event.key === "ArrowRight") {
            openAndFocus();
        } else if (open && (event.key === "Escape" || event.key === "ArrowLeft")) {
            triggerRef.current?.focus();
            setExpanded(null);
        } else if (open && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
            const items = Array.from(optionsRef.current!.querySelectorAll<HTMLElement>("button, a[href]"));
            const index = items.indexOf(event.target as HTMLElement);
            if (index < 0) focusSelected();
            else items[(index + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length].focus();
        } else return;
        event.preventDefault();
        event.stopPropagation();
    };
    const scheduleOpen = () => {
        clearTimer();
        timer.current = window.setTimeout(() => setExpanded(name), expanded ? 180 : 80);
    };
    return <div className="workspace-preference" data-submenu={name} onKeyDown={onKey}
        onPointerEnter={event => {
            allowHover.current = event.pointerType === "mouse" && !getComputedStyle(event.currentTarget).getPropertyValue("--inline-options");
            if (allowHover.current && !open) scheduleOpen();
        }}
        onPointerMove={event => {
            // 斜向右移动时先保留原面板，避免经过的相邻行抢先展开。
            if (allowHover.current && !open && expanded && event.movementX > 0) scheduleOpen();
        }}
        onPointerLeave={clearTimer}
        onBlur={event => {
            // 桌面端会清除鼠标点击产生的焦点。仅在焦点确实转移到其他控件时收起。
            if (allowHover.current && open && event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setExpanded(null);
        }}>
        <button ref={triggerRef} type="button" aria-expanded={open} aria-controls={open ? id : undefined}
            onClick={event => {
                clearTimer();
                if (event.detail === 0) openAndFocus();
                else setExpanded(open && !allowHover.current ? null : name);
            }}>
            <Icon size={16} aria-hidden /><span>{label}</span><ChevronRight size={14} aria-hidden />
        </button>
        {open && <div ref={optionsRef} id={id} role="group" aria-label={group} className="workspace-preference-options">{children}</div>}
    </div>;
}

function PreferenceOptions<Value extends string>({ options, selected, onSelect }: {
    options: readonly { value: Value; label: string; icon?: LucideIcon }[];
    selected: Value;
    onSelect: (value: Value) => void;
}) {
    return options.map(({ value, label, icon: Icon }) => <button type="button" key={value}
        aria-pressed={selected === value} onClick={() => onSelect(value)}>
        {Icon && <Icon size={16} aria-hidden />}<span>{label}</span>{selected === value && <Check size={15} aria-hidden />}
    </button>);
}

const userName = "Bonjour！主人";

export function WorkspaceSidebarAccount({ collapsed }: { collapsed: boolean }) {
    const panelId = useId();
    const triggerRef = useRef<HTMLButtonElement>(null);
    const focusMenu = useCallback((element: HTMLElement | null) => element?.focus({ preventScroll: true }), []);
    const [menuOpen, setMenuOpen] = useState(false);
    const [expanded, setExpanded] = useState<Submenu | null>(null);
    const [settings, setSettings] = useState<"general" | "diagnostics" | null>(null);
    const preference = useThemeStore((state) => state.preference);
    const setTheme = useThemeStore((state) => state.setTheme);
    const { language, setLanguage } = useInterfaceLanguage();
    const english = language === "en-US";
    const menuState = { expanded, setExpanded };
    const closeMenu = () => { setMenuOpen(false); setExpanded(null); };
    const onEscape = (event: KeyboardEvent) => {
        if (event.key !== "Escape" || !menuOpen) return;
        event.stopPropagation();
        closeMenu();
        triggerRef.current?.focus();
    };

    return <>
        <Popover placement="topLeft" trigger="click" arrow={false} destroyOnHidden open={menuOpen}
            onOpenChange={(open) => { if (open) setMenuOpen(true); else closeMenu(); }}
            styles={{ root: { filter: "none" }, container: { padding: 0, background: "transparent", boxShadow: "none" } }}
            content={<section id={panelId} aria-label={english ? "Workspace menu" : "工作区菜单"} className="workspace-account-menu" tabIndex={-1} onKeyDown={onEscape} ref={focusMenu}>
                <AccountSubmenu {...menuState} name="language" label={english ? "English" : "简体中文"} icon={Globe} group={english ? "Language" : "语言"}>
                    <PreferenceOptions options={languages} selected={language} onSelect={setLanguage} />
                </AccountSubmenu>
                <AccountSubmenu {...menuState} name="appearance" label={english ? "Appearance" : "外观"} icon={SunMoon} group={english ? "Appearance mode" : "外观模式"}>
                    <PreferenceOptions selected={preference} onSelect={setTheme} options={[
                        { value: "system", label: english ? "Follow system" : "跟随系统", icon: Monitor },
                        { value: "light", label: english ? "Light" : "亮色", icon: Sun },
                        { value: "dark", label: english ? "Dark" : "暗色", icon: Moon },
                    ]} />
                </AccountSubmenu>
                <button type="button" onClick={() => { closeMenu(); setSettings("general"); }}>
                    <Settings size={16} aria-hidden /><span>{english ? "Settings" : "设置"}</span>
                </button>
                <button type="button" onClick={() => { closeMenu(); window.dispatchEvent(new Event("catstv:open-guide")); }}>
                    <CircleHelp size={16} aria-hidden /><span>{english ? "Getting started" : "新手引导"}</span>
                </button>
                <AccountSubmenu {...menuState} name="contact" label={english ? "Contact us" : "联系我们"} icon={MessagesSquare} group={english ? "Contact options" : "联系方式"}>
                    <WorkspaceSidebarSocialLinks english={english} onDiagnostics={() => { closeMenu(); setSettings("diagnostics"); }} />
                </AccountSubmenu>
            </section>}
        >
            <button type="button" ref={triggerRef} className="workspace-profile-trigger" aria-expanded={menuOpen}
                aria-controls={menuOpen ? panelId : undefined} aria-label={userName} onKeyDown={onEscape}>
                <span className="workspace-avatar-frame">
                    <img className="workspace-profile-avatar" src={resolveEmbeddedAssetUrl("/cat-avatar.svg")} width={28} height={28} alt="" draggable={false} />
                </span>
                {!collapsed && <span>{userName}</span>}
            </button>
        </Popover>
        {settings && <AccountSettingsModal open initialSection={settings} onClose={() => setSettings(null)} />}
    </>;
}
