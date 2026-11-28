import { Popover } from "antd";
import { ChevronRight, CircleHelp, CircleUserRound, HardDrive, LoaderCircle, LogIn, LogOut, MessagesSquare, Settings2, Sun, UserRound, Users, Wallet } from "lucide-react";
import { useCallback, useId, useRef, useState, type KeyboardEvent } from "react";

import { AccountSettingsModal, type AccountSettingsSection } from "@/components/account-settings/account-settings-modal";
import { formatBeefTVBalance, useBeefTVAccountActions } from "@/components/account-settings/beeftv-account-actions";
import { useBeefTVConnection } from "@/components/layout/beeftv-connection-provider";
import { cn } from "@/lib/utils";
import { isBeefTVAuthenticated } from "@/services/api/beeftv-connection";
import { WorkspaceSidebarSocialLinks } from "./workspace-sidebar-social-links";
import "./workspace-sidebar-account.css";

export function WorkspaceSidebarAccount({ collapsed }: { collapsed: boolean }) {
    const panelId = useId();
    const triggerRef = useRef<HTMLButtonElement>(null);
    const focusMenu = useCallback((element: HTMLElement | null) => element?.focus({ preventScroll: true }), []);
    const [menuOpen, setMenuOpen] = useState(false);
    const [showContact, setShowContact] = useState(false);
    const [section, setSection] = useState<AccountSettingsSection | null>(null);
    const { connection, loading, busy, connect } = useBeefTVConnection();
    const { actionBusy, switchAccount, logout } = useBeefTVAccountActions();
    const connected = isBeefTVAuthenticated(connection);
    const pending = connection?.state === "pending" || connection?.state === "connecting";
    const name = connection?.account?.display_name || connection?.account?.username || connection?.account?.email || "BeefTV 账户";
    const label = loading ? "正在读取账户" : connected ? name : pending ? "等待登录确认" : "登录 BeefTV";

    const closeMenu = () => { setMenuOpen(false); setShowContact(false); };
    const openSection = (next: AccountSettingsSection) => { closeMenu(); setSection(next); };
    const onEscape = (event: KeyboardEvent) => {
        if (event.key !== "Escape" || !menuOpen) return;
        event.stopPropagation();
        closeMenu();
        triggerRef.current?.focus();
    };
    const onLogin = () => {
        if (pending) openSection("account");
        else { closeMenu(); void connect(); }
    };
    const details = [
        { title: "账号与余额", icon: Settings2, action: () => openSection("account") },
        { title: "外观", icon: Sun, action: () => openSection("general") },
        { title: "存储设置", icon: HardDrive, action: () => openSection("storage") },
        { title: "新手引导", icon: CircleHelp, action: () => { closeMenu(); window.dispatchEvent(new Event("beeftv:open-guide")); } },
        { title: "联系我们", icon: MessagesSquare, action: () => setShowContact(true) },
    ];

    return <>
        <Popover placement="topLeft" trigger="click" arrow={false} destroyOnHidden open={menuOpen}
            onOpenChange={(open) => { if (open) setMenuOpen(true); else closeMenu(); }}
            classNames={{ root: "workspace-account-menu-popup" }} styles={{ container: { padding: 0 } }}
            content={<section id={panelId} aria-label="账户快捷菜单" className="workspace-account-menu" tabIndex={-1} onKeyDown={onEscape}
                ref={focusMenu}>
                <button type="button" className="workspace-account-menu-identity" onClick={() => connected ? openSection("account") : onLogin()}>
                    <span className="workspace-account-menu-avatar"><UserRound size={18} aria-hidden /></span>
                    <span className="workspace-account-menu-copy"><strong>{label}</strong><small>{connected ? "已登录" : pending ? "请在浏览器中确认登录" : "未连接"}</small></span>
                </button>
                <button type="button" className="workspace-account-menu-balance" onClick={() => openSection("account")}>
                    <Wallet size={16} aria-hidden /><strong>可用余额</strong>
                    <span>{connected ? formatBeefTVBalance(connection?.balance, connection?.balanceCny) : "登录后查看"}</span>
                </button>
                <div className="workspace-account-menu-actions">
                    {details.map(({ title, icon: Icon, action }) => <button type="button" key={title} onClick={action}>
                        <Icon size={16} aria-hidden /><span>{title}</span><ChevronRight size={12} aria-hidden />
                    </button>)}
                    {showContact ? <WorkspaceSidebarSocialLinks collapsed={false} onExpand={() => {}} onBack={() => setShowContact(false)} /> : null}
                </div>
                <div className="workspace-account-menu-session">
                    {connected ? <>
                        <button type="button" disabled={actionBusy} onClick={() => { closeMenu(); void switchAccount(); }}><Users size={16} aria-hidden />切换账号</button>
                        <button type="button" disabled={actionBusy} onClick={() => { closeMenu(); logout(); }}><LogOut size={16} aria-hidden />退出登录</button>
                    </> : <button type="button" disabled={busy} onClick={onLogin}><LogIn size={16} aria-hidden />{pending ? "查看登录状态" : "登录账号"}</button>}
                </div>
            </section>}
        >
            <button type="button" ref={triggerRef}
                className={cn("app-workspace-nav-link app-workspace-official-account group relative flex min-w-0 items-center", collapsed && "is-collapsed")}
                disabled={loading} aria-expanded={menuOpen} aria-controls={menuOpen ? panelId : undefined}
                aria-label={connected ? `BeefTV 账户：${name}` : label} title={label} onKeyDown={onEscape}>
                <span className="app-workspace-nav-main flex min-w-0 items-center gap-2.5">
                    <span className="app-workspace-nav-icon" aria-hidden>
                        {pending ? <LoaderCircle className="size-4 motion-safe:animate-spin" strokeWidth={1.8} /> : <CircleUserRound className="size-4" strokeWidth={1.8} />}
                    </span>
                    {!collapsed ? <span className="app-workspace-nav-title truncate">{label}</span> : null}
                </span>
            </button>
        </Popover>
        <AccountSettingsModal open={section !== null} initialSection={section ?? "account"} onClose={() => setSection(null)} />
    </>;
}
