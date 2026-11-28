import { Button, Segmented, Switch } from "antd";
import { Bug, Database, HardDrive, Plug, Settings2, TextCursorInput, UserRound } from "lucide-react";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router";

import { AppChangelogButton, APP_VERSION, formatAppVersionLabel } from "@/components/layout/app-changelog-modal";
import { useBeefTVConnection } from "@/components/layout/beeftv-connection-provider";
import { AppModal } from "@/components/ui/product/app-modal";
import { useDesktopUpdate } from "@/hooks/use-desktop-update";
import {
    getTaskCompletionSoundEnabled,
    onTaskCompletionSoundChange,
    playTaskCompletionChime,
    setTaskCompletionSoundEnabled,
} from "@/lib/task-completion-sound";
import DiagnosticsPanel from "@/pages/settings/diagnostics-panel";
import { ModelDefaultGrid } from "@/pages/settings/model-default-grid";
import { useConfigStore, useEffectiveConfig } from "@/stores/use-config-store";
import { useThemeStore } from "@/stores/use-theme-store";
import { AccountBuiltinPlugins } from "./account-builtin-plugins";
import { AccountBalancePane } from "./account-balance-pane";
import "./account-settings.css";

const PromptPreferencesPane = lazy(() => import("@/pages/settings/prompt-preferences-pane").then(({ PromptPreferencesPane }) => ({ default: PromptPreferencesPane })));
const StorageSettingsPane = lazy(() => import("@/pages/settings/storage-settings-pane").then(({ StorageSettingsPane }) => ({ default: StorageSettingsPane })));

const sections = [
    { id: "account", label: "账号与余额", icon: UserRound },
    { id: "general", label: "通用设置", icon: Settings2 },
    { id: "models", label: "模型", icon: Database },
    { id: "plugins", label: "内置插件", icon: Plug },
    { id: "storage", label: "存储设置", icon: HardDrive },
    { id: "diagnostics", label: "问题诊断", icon: Bug },
] as const;
export type AccountSettingsSection = typeof sections[number]["id"] | "prompts";

export function AccountSettingsModal({ open, onClose, onManageChannels, initialSection = "account", diagnosticContext }: {
    open: boolean;
    onClose: () => void;
    onManageChannels?: () => void;
    initialSection?: AccountSettingsSection;
    diagnosticContext?: { taskId?: string; projectId?: string };
}) {
    const [active, setActive] = useState<AccountSettingsSection>(initialSection);
    const [promptsVisited, setPromptsVisited] = useState(false);
    const [soundEnabled, setSoundEnabled] = useState<boolean>(() => getTaskCompletionSoundEnabled());
    const contentRef = useRef<HTMLElement>(null);
    const navigate = useNavigate();
    const config = useEffectiveConfig();
    const updateConfig = useConfigStore((state) => state.updateConfig);
    const theme = useThemeStore((state) => state.preference);
    const setTheme = useThemeStore((state) => state.setTheme);
    const { state: updateState } = useDesktopUpdate();
    const installedVersion = formatAppVersionLabel(updateState.currentVersion || APP_VERSION);
    const { connection, syncing, catalogSyncFailed, retryCatalog, busy } = useBeefTVConnection();
    useEffect(() => onTaskCompletionSoundChange(() => setSoundEnabled(getTaskCompletionSoundEnabled())), []);
    useEffect(() => { if (open) setActive(initialSection); }, [initialSection, open]);
    useEffect(() => {
        if (!open) setPromptsVisited(false);
        else if (active === "prompts") setPromptsVisited(true);
    }, [active, open]);
    useEffect(() => { contentRef.current?.scrollTo({ top: 0 }); }, [active]);
    const goTo = (path: string) => { onClose(); navigate(path); };
    const manageChannels = onManageChannels ?? (() => goTo("/settings?section=channels"));
    const activeCategory = active === "prompts" ? "general" : active;
    const title = active === "prompts" ? "提示词与反推指令" : sections.find((section) => section.id === activeCategory)?.label;
    return <AppModal flush open={open} title={<span className="sr-only">账户设置</span>}
        styles={{ header: { margin: 0, padding: 0, position: "absolute" }, mask: { background: "rgb(0 0 0 / 55%)", backdropFilter: "none" } }}
        closable={{ "aria-label": "关闭账户设置" }} width="min(960px, calc(100vw - 32px))" className="account-settings-modal" footer={null} onCancel={onClose}>
        <div className="account-settings-layout">
            <nav className="account-settings-nav" aria-label="账户设置分类">
                {sections.map(({ id, label, icon: Icon }) => <button key={id} type="button" aria-current={activeCategory === id ? "page" : undefined} onClick={() => setActive(id)}>
                    <Icon size={18} strokeWidth={1.8} aria-hidden="true" /><span>{label}</span>
                </button>)}
            </nav>
            <section ref={contentRef} className="account-settings-content" aria-label={title} tabIndex={0}>
                <h2>{title}</h2>
                {active === "account" ? <AccountBalancePane /> : null}
                {active === "general" ? <>
                    <div className="account-setting-row"><h3>外观</h3><Segmented className="account-appearance-control" aria-label="外观模式" value={theme} options={[{ label: "浅色", value: "light" }, { label: "深色", value: "dark" }, { label: "跟随系统", value: "system" }]} onChange={(value) => setTheme(value)} /></div>
                    <div className="account-setting-row">
                        <div><h3>任务完成提示音</h3><p>画布或创作任务生成完成后播放轻柔提示音</p></div>
                        <Switch
                            checked={soundEnabled}
                            aria-label="任务完成提示音"
                            onChange={(checked) => {
                                setTaskCompletionSoundEnabled(checked);
                                setSoundEnabled(checked);
                                if (checked) playTaskCompletionChime({ force: true });
                            }}
                        />
                    </div>
                    <div className="account-setting-row"><div><h3>版本与更新日志</h3><p>{installedVersion ? `当前版本 ${installedVersion}，查看版本记录与第三方许可` : "查看版本记录与第三方许可"}</p></div><AppChangelogButton appearance="button" version={installedVersion} label="查看" /></div>
                    <div className="account-setting-row"><h3>提示词与反推指令</h3><Button icon={<TextCursorInput size={16} aria-hidden />} onClick={() => setActive("prompts")}>编辑</Button></div>
                </> : null}
                {active === "models" ? <>
                    <div className="account-setting-row account-model-connection"><div><h3>BeefTV 官方渠道</h3><p role="status">{syncing ? "正在同步模型…" : catalogSyncFailed ? "模型同步失败" : connection?.state === "connected" ? "已连接，模型已同步到本地" : "登录后自动连接官方模型"}</p></div>
                        {catalogSyncFailed ? <Button loading={busy} onClick={() => void retryCatalog()}>重试同步</Button> : <Button onClick={manageChannels}>管理渠道</Button>}
                    </div>
                    <div data-onboarding="model-defaults"><ModelDefaultGrid config={config} onChange={(key, value) => updateConfig(key, value)} onOpenChannels={manageChannels} /></div>
                </> : null}
                <Suspense fallback={<p role="status">正在读取设置…</p>}>
                    {open && active === "storage" ? <StorageSettingsPane /> : null}
                    {promptsVisited || (open && active === "prompts") ? <div hidden={!open || active !== "prompts"}><PromptPreferencesPane /></div> : null}
                </Suspense>
                {active === "plugins" ? <AccountBuiltinPlugins onManage={() => goTo("/applications?tab=plugins")} /> : null}
                {open && active === "diagnostics" ? <DiagnosticsPanel {...diagnosticContext} embedded /> : null}
            </section>
        </div>
    </AppModal>;
}
