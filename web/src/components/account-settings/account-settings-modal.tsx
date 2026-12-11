import { Button, Segmented, Switch } from "antd";
import { Bug, Globe2, Grid2X2, HardDrive, Languages, Plug, Settings2, TextCursorInput, UserRound } from "lucide-react";
import { lazy, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { AppChangelogButton, APP_VERSION, formatAppVersionLabel } from "@/components/layout/app-changelog-modal";
import { AppModal } from "@/components/ui/product/app-modal";
import { useDesktopUpdate } from "@/hooks/use-desktop-update";
import {
    getTaskCompletionSoundEnabled,
    onTaskCompletionSoundChange,
    playTaskCompletionChime,
    setTaskCompletionSoundEnabled,
} from "@/lib/task-completion-sound";
import DiagnosticsPanel from "@/pages/settings/diagnostics-panel";
import { CanvasFeatureSettings, LanguageSettings, NetworkSettings } from "@/pages/settings/canvas-feature-settings";
import { modelCatalogSections, modelCatalogs, SettingsModelCatalog, type ModelCatalogSection } from "@/pages/settings/settings-model-catalog";
import { ModelDefaultGrid } from "@/pages/settings/model-default-grid";
import { useConfigStore, useEffectiveConfig } from "@/stores/use-config-store";
import type { CanvasProviderSection } from "@/lib/creation-channels";
import { useThemeStore } from "@/stores/use-theme-store";
import { useInterfaceLanguage } from "@/stores/use-interface-language";
import { AccountBalancePane } from "./account-balance-pane";
import "./account-settings.css";

const PromptPreferencesPane = lazy(() => import("@/pages/settings/prompt-preferences-pane").then(({ PromptPreferencesPane }) => ({ default: PromptPreferencesPane })));
const StorageSettingsPane = lazy(() => import("@/pages/settings/storage-settings-pane").then(({ StorageSettingsPane }) => ({ default: StorageSettingsPane })));
const ChannelSettingsPane = lazy(() => import("@/pages/settings/channel-settings-pane").then(({ ChannelSettingsPane }) => ({ default: ChannelSettingsPane })));

const sections = [
    { id: "account", label: "账号与余额", icon: UserRound },
    { id: "general", label: "通用设置", icon: Settings2 },
    { id: "canvas-features", label: "画布功能", icon: Grid2X2 },
    { id: "channels", label: "API 接入", icon: Plug },
    ...modelCatalogSections,
    { id: "storage", label: "存储设置", icon: HardDrive },
    { id: "network", label: "网络", icon: Globe2 },
    { id: "language", label: "语言", icon: Languages },
    { id: "diagnostics", label: "问题诊断", icon: Bug },
] as const;
export type AccountSettingsSection = typeof sections[number]["id"] | "prompts";

const sectionEnglish: Record<AccountSettingsSection, string> = {
    account: "Account & balance", general: "General", "canvas-features": "Canvas features", channels: "API connections",
    text: "Chat", image: "Images", video: "Video", "3d": "3D", music: "Music", audio: "Voice", storage: "Storage",
    network: "Network", language: "Language", diagnostics: "Diagnostics", prompts: "Prompt preferences",
};

export function AccountSettingsModal({ open, onClose, initialSection = "account", initialChannelId, diagnosticContext, actions, initialProvider }: {
    open: boolean;
    onClose: () => void;
    initialSection?: AccountSettingsSection;
    initialChannelId?: string;
    diagnosticContext?: { taskId?: string; projectId?: string };
    actions?: ReactNode;
    initialProvider?: CanvasProviderSection;
}) {
    const [active, setActive] = useState<AccountSettingsSection>(initialSection);
    const [catalogProvider, setCatalogProvider] = useState<CanvasProviderSection>();
    const [promptsVisited, setPromptsVisited] = useState(false);
    const [soundEnabled, setSoundEnabled] = useState<boolean>(() => getTaskCompletionSoundEnabled());
    const [channelId, setChannelId] = useState(initialChannelId);
    const contentRef = useRef<HTMLElement>(null);
    const [channelModel, setChannelModel] = useState<string>();
    const english = useInterfaceLanguage(state => state.language === "en-US");
    const config = useEffectiveConfig();
    const catalogs = useMemo(() => modelCatalogs(config), [config]);
    const catalogSection = modelCatalogSections.find(section => section.id === active)?.id;
    const theme = useThemeStore((state) => state.preference);
    const setTheme = useThemeStore((state) => state.setTheme);
    const { state: updateState } = useDesktopUpdate();
    const installedVersion = formatAppVersionLabel(updateState.currentVersion || APP_VERSION);
    useEffect(() => onTaskCompletionSoundChange(() => setSoundEnabled(getTaskCompletionSoundEnabled())), []);
    useEffect(() => { if (open) { setActive(initialSection); setCatalogProvider(undefined); } }, [initialSection, open]);
    useEffect(() => { if (open) { setChannelId(initialChannelId); setChannelModel(undefined); } }, [initialChannelId, open]);
    useEffect(() => {
        if (!open) setPromptsVisited(false);
        else if (active === "prompts") setPromptsVisited(true);
    }, [active, open]);
    useEffect(() => { contentRef.current?.scrollTo({ top: 0 }); }, [active]);
    const manageChannels = (id?: string, model?: string) => { setChannelId(id); setChannelModel(model); setActive("channels"); };
    const activeCategory = active === "prompts" ? "general" : active;
    const title = english ? sectionEnglish[active] : active === "prompts" ? "提示词与反推指令" : sections.find((section) => section.id === activeCategory)?.label;
    const settingsLabel = english ? "Global settings" : "全局设置";
    return <AppModal flush open={open} title={<span className="sr-only">{settingsLabel}</span>}
        styles={{ header: { margin: 0, padding: 0, position: "absolute" }, mask: { background: "rgb(0 0 0 / 55%)", backdropFilter: "none" } }}
        closable={{ "aria-label": english ? "Close global settings" : "关闭账户设置" }} width="min(1180px, calc(100vw - 32px))" className="account-settings-modal" footer={null} onCancel={onClose}>
        <div className="account-settings-layout">
            <nav className="account-settings-nav" aria-label="账户设置分类">
                <p>{settingsLabel}</p>
                {sections.map(({ id, label, icon: Icon }) => <button key={id} type="button" data-onboarding={id === "image" ? "open-model-defaults" : undefined}
                    aria-current={activeCategory === id ? "page" : undefined} onClick={() => id === "channels" ? manageChannels() : setActive(id)}>
                    <Icon size={18} strokeWidth={1.8} aria-hidden="true" /><span>{english ? sectionEnglish[id] : label}</span>
                    {id in catalogs && <small>{catalogs[id as ModelCatalogSection].length}</small>}
                </button>)}
            </nav>
            <section ref={contentRef} className="account-settings-content" data-section={active} aria-label={title}
                tabIndex={active === "canvas-features" ? undefined : 0}>
                <header className="account-settings-section-header"><h2>{title}</h2>{actions}</header>
                {catalogSection && <SettingsModelCatalog key={catalogSection} section={catalogSection} config={config} models={catalogs[catalogSection]} onManage={manageChannels}
                    onManageExternal={provider => { setCatalogProvider(provider); setActive("canvas-features"); }} />}
                {catalogSection === "text" && <details className="account-model-role-settings">
                    <summary>{english ? "Assistant model assignments" : "助手与审片模型"}</summary>
                    <ModelDefaultGrid config={config} modelKeys={["assistantModel", "mediaReviewModel"]}
                        onChange={(key, value) => useConfigStore.getState().updateConfig(key, value)} onOpenChannels={manageChannels} />
                </details>}
                {open && active === "canvas-features" && <CanvasFeatureSettings config={config} manageChannels={manageChannels} onClose={onClose} initialProvider={catalogProvider ?? initialProvider} />}
                {open && active === "network" && <NetworkSettings />}
                {open && active === "language" && <LanguageSettings />}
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
                <Suspense fallback={<p role="status">正在读取设置…</p>}>
                    {open && active === "channels" && <ChannelSettingsPane key={JSON.stringify([channelId, channelModel])} initialChannelId={channelId} initialModel={channelModel} />}
                    {open && active === "storage" ? <StorageSettingsPane /> : null}
                    {promptsVisited || (open && active === "prompts") ? <div hidden={!open || active !== "prompts"}><PromptPreferencesPane /></div> : null}
                </Suspense>
                {open && active === "diagnostics" ? <DiagnosticsPanel {...diagnosticContext} embedded /> : null}
            </section>
        </div>
    </AppModal>;
}
