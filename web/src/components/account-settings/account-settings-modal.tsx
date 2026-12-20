import { ModelWaitSetting } from "./model-wait-setting";
import { Button, Switch } from "antd";
import { ConnectionCenter } from "@/pages/settings/connection-center";
import { CircleUserRound, Bug, Globe2, Grid2X2, HardDrive, Plug, Settings2, SquareTerminal, TextCursorInput } from "lucide-react";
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
import { CanvasFeatureSettings, CliConnections, NetworkSettings } from "@/pages/settings/canvas-feature-settings";
import { useExternalModelCounts, modelCatalogSections, modelCatalogs, SettingsModelCatalog, type ModelCatalogSection } from "@/pages/settings/settings-model-catalog";
import { AssistantDefaultGrid } from "@/pages/settings/model-default-grid";
import { setAssistantSelection } from "@/hooks/use-desktop-chat-models";
import { useConfigStore, useEffectiveConfig } from "@/stores/use-config-store";
import type { CanvasProviderSection } from "@/lib/creation-channels";
import { useInterfaceLanguage } from "@/stores/use-interface-language";
import { SkillScriptSetting } from "./skill-script-setting";
import "./account-settings.css";

const PromptPreferencesPane = lazy(() => import("@/pages/settings/prompt-preferences-pane").then(({ PromptPreferencesPane }) => ({ default: PromptPreferencesPane })));
const StorageSettingsPane = lazy(() => import("@/pages/settings/storage-settings-pane").then(({ StorageSettingsPane }) => ({ default: StorageSettingsPane })));
const ChannelSettingsPane = lazy(() => import("@/pages/settings/channel-settings-pane").then(({ ChannelSettingsPane }) => ({ default: ChannelSettingsPane })));

const sections = [
    { id: "general", label: "通用设置", icon: Settings2 },
    { id: "connections", label: "账号与订阅", icon: CircleUserRound },
    { id: "canvas-features", label: "画布功能", icon: Grid2X2 },
    { id: "channels", label: "API 接入", icon: Plug },
    { id: "cli", label: "CLI 接入", icon: SquareTerminal },
    ...modelCatalogSections,
    { id: "storage", label: "存储设置", icon: HardDrive },
    { id: "network", label: "网络", icon: Globe2 },
    { id: "diagnostics", label: "问题诊断", icon: Bug },
] as const;
export type AccountSettingsSection = typeof sections[number]["id"] | "prompts";

const sectionEnglish: Record<AccountSettingsSection, string> = {
    connections: "Accounts & subscriptions", general: "General", "canvas-features": "Canvas features", channels: "API connections", cli: "CLI connections",
    text: "Chat", image: "Images", video: "Video", "3d": "3D", music: "Music", soundEffect: "Sound effects", speech: "Voice", storage: "Storage",
    network: "Network", diagnostics: "Diagnostics", prompts: "Prompt preferences",
};

export function AccountSettingsModal({ open, onClose, initialSection = "general", initialChannelId, diagnosticContext, actions, initialProvider }: {
    open: boolean;
    onClose: () => void;
    initialSection?: AccountSettingsSection;
    initialChannelId?: string;
    diagnosticContext?: { taskId?: string; projectId?: string };
    actions?: ReactNode;
    initialProvider?: CanvasProviderSection;
}) {
    const [active, setActive] = useState<AccountSettingsSection>(initialSection);
    const [provider, setProvider] = useState<CanvasProviderSection>(initialProvider ?? "dreamina");
    const [promptsVisited, setPromptsVisited] = useState(false);
    const [soundEnabled, setSoundEnabled] = useState<boolean>(() => getTaskCompletionSoundEnabled());
    const [channelId, setChannelId] = useState(initialChannelId);
    const contentRef = useRef<HTMLElement>(null);
    const [channelModel, setChannelModel] = useState<string>();
    const english = useInterfaceLanguage(state => state.language === "en-US");
    const config = useEffectiveConfig();
    const countExternal = useExternalModelCounts(open);
    const catalogs = useMemo(() => modelCatalogs(config), [config]);
    const catalogSection = modelCatalogSections.find(section => section.id === active)?.id;
    const { state: updateState } = useDesktopUpdate();
    const installedVersion = formatAppVersionLabel(updateState.currentVersion || APP_VERSION);
    useEffect(() => onTaskCompletionSoundChange(() => setSoundEnabled(getTaskCompletionSoundEnabled())), []);
    useEffect(() => { if (open) { setActive(initialSection); setProvider(initialProvider ?? "dreamina"); } }, [initialSection, initialProvider, open]);
    useEffect(() => { if (open) { setChannelId(initialChannelId); setChannelModel(undefined); } }, [initialChannelId, open]);
    useEffect(() => {
        if (!open) setPromptsVisited(false);
        else if (active === "prompts") setPromptsVisited(true);
    }, [active, open]);
    useEffect(() => { contentRef.current?.scrollTo({ top: 0 }); }, [active]);
    const [startOllama, setStartOllama] = useState(false);
    const manageChannels = (id?: string, model?: string) => { setStartOllama(false); setChannelId(id); setChannelModel(model); setActive("channels"); };
    const openChannelList = () => manageChannels();
    const activeCategory = active === "prompts" ? "general" : active;
    const title = english ? sectionEnglish[active] : active === "prompts" ? "提示词与反推指令" : sections.find((section) => section.id === activeCategory)?.label;
    const settingsLabel = english ? "Global settings" : "全局设置";
    return <AppModal flush open={open} title={<span className="sr-only">{settingsLabel}</span>}
        styles={{ header: { margin: 0, padding: 0, position: "absolute" }, mask: { background: "rgb(0 0 0 / 55%)", backdropFilter: "none" } }}
        closable={{ "aria-label": english ? "Close global settings" : "关闭全局设置" }} width="var(--workspace-panel-width)" className="account-settings-modal" footer={null} onCancel={onClose}>
        <div className="account-settings-layout">
            <nav className="account-settings-nav" aria-label={english ? "Settings categories" : "全局设置分类"}>
                <p>{settingsLabel}</p>
                {sections.map(({ id, label, icon: Icon }) => <button key={id} type="button"
                    aria-current={activeCategory === id ? "page" : undefined} onClick={() => id === "channels" ? openChannelList() : setActive(id)}>
                    <Icon size={18} strokeWidth={1.8} aria-hidden="true" /><span>{english ? sectionEnglish[id] : label}</span>
                    {id in catalogs && <small>{countExternal(id as ModelCatalogSection, catalogs[id as ModelCatalogSection].length)}</small>}
                </button>)}
            </nav>
            <section ref={contentRef} className="account-settings-content" data-section={active} aria-label={title}
                tabIndex={active === "canvas-features" || active === "cli" ? undefined : 0}>
                <header className="account-settings-section-header"><h2>{title}</h2>{actions}</header>
                {catalogSection && <SettingsModelCatalog key={catalogSection} section={catalogSection} config={config} models={catalogs[catalogSection]} onManage={manageChannels}
                    onManageExternal={provider => { setProvider(provider); setActive("cli"); }} />}
                {catalogSection === "text" && <details className="account-model-role-settings">
                    <summary>{english ? "Assistant model assignments" : "助手与审片模型"}</summary>
                    <AssistantDefaultGrid config={config} modelKeys={["assistantModel", "mediaReviewModel"]}
                        onChange={(key, value) => key === "assistantModel" ? setAssistantSelection(value) : useConfigStore.getState().updateConfig(key, value)} onOpenChannels={openChannelList} />
                </details>}
                {open && active === "canvas-features" && <CanvasFeatureSettings config={config} onClose={onClose} />}
                {open && active === "cli" && <CliConnections provider={provider} select={setProvider} manageChannels={openChannelList} />}
                {open && active === "connections" && <ConnectionCenter manageChannels={openChannelList} openOllama={() => {
                    const saved = config.channels.find(c => c.baseUrl?.replace(/\/$/, "") === "http://127.0.0.1:11434/v1");
                    manageChannels(saved?.id);
                    setStartOllama(!saved);
                }} />}
                {open && active === "network" && <NetworkSettings />}
                {active === "general" ? <>
                    <ModelWaitSetting />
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
                    {open && <SkillScriptSetting />}
                    <div className="account-setting-row"><div><h3>版本与更新日志</h3><p>{installedVersion ? `当前版本 ${installedVersion}` : "查看最近的功能更新"}</p></div><AppChangelogButton appearance="button" version={installedVersion} label="查看" /></div>
                    <div className="account-setting-row"><h3>提示词与反推指令</h3><Button icon={<TextCursorInput size={16} aria-hidden />} onClick={() => setActive("prompts")}>编辑</Button></div>
                </> : null}
                <Suspense fallback={<p role="status">正在读取设置…</p>}>
                    {open && active === "channels" && <ChannelSettingsPane startOllama={startOllama} key={JSON.stringify([channelId, channelModel])} initialChannelId={channelId} initialModel={channelModel} />}
                    {open && active === "storage" ? <StorageSettingsPane /> : null}
                    {promptsVisited || (open && active === "prompts") ? <div hidden={!open || active !== "prompts"}><PromptPreferencesPane /></div> : null}
                </Suspense>
                {open && active === "diagnostics" ? <DiagnosticsPanel {...diagnosticContext} embedded /> : null}
            </section>
        </div>
    </AppModal>;
}
