import { App, Button, Modal, Select, Skeleton, Typography } from "antd";
import { Switch } from "@/components/ui/base/switch";
import { Cable, Plus, RefreshCw, Settings2, Trash2 } from "lucide-react";
import { Link, useLocation, useSearchParams } from "react-router";
import React, { useEffect, useMemo, useState, type MouseEvent } from "react";

import { WorkspaceState } from "@/components/layout/workspace-state";
import { applicationSearch } from "@/pages/applications/navigation";
import { formatCatalogCopy, pluginGuide } from "@/lib/product-brand";
import { createMarketView } from "../../../../plugin-packages/beeftv-plugin-market/client/index.js";
import { installedPlugins } from "./installed-plugins";
import { AppModal } from "@/components/ui/product/app-modal";
import { CatalogToolbar } from "@/pages/applications/catalog-controls";
import { PluginMarkdown } from "./plugin-markdown";
import { PluginCard } from "./plugin-card";

import { deactivateClientPlugin } from "@/lib/plugins/plugin-client-loader";
import { PLUGIN_INSTALL_REQUEST_EVENT } from "@/lib/plugins/plugin-host-runtime";
import type { PluginCenterSectionProps, PluginInstallConfirmRequest, RegisteredPlugin } from "@/lib/plugins/plugin-types";
import { usePluginSlot } from "@/lib/plugins/slot-registry";
import {
    fetchPluginUpdates,
    installPluginPackage,
    uninstallPlugin,
    updatePluginPackage,
    type BackendPlugin,
    type PluginUpdateCheck,
} from "@/services/api/plugins";
import { setPluginActivation, syncPluginsFromBackend } from "@/services/plugin-sync";
import { usePluginStore } from "@/stores/use-plugin-store";
import { useUserStore } from "@/stores/use-user-store";
import { isLocalRuntimeMode } from "@/lib/runtime-mode";
import { workspaceCapabilities } from "@/services/workspace-mode";

import { PLUGIN_PERMISSION_LABELS, PLUGIN_ORIGIN_LABELS, pluginOrigin } from "./plugin-documentation";
import { PluginDetailsModal } from "./plugin-documentation-modals";
import { isLocalFolderSource, PluginInstallConfirmModal, pluginUpdateRequest } from "./plugin-install-confirm-modal";
import { PluginFieldsConfigForm } from "./plugin-fields-config-form";
import { PluginUpdateButton } from "./plugin-update-button";
import "./plugins.css";

const surfaceLabels: Record<string, string> = {
    node: "画布节点",
    fullscreen: "全屏工作台",
    hybrid: "混合接入",
    "asset-source": "素材库",
};

const marketId = "beeftv-plugin-market";
type MarketView = React.ComponentType<PluginCenterSectionProps & {
    formatCatalogCopy?: typeof formatCatalogCopy;
    pluginGuide?: typeof pluginGuide;
    actions?: React.ReactNode;
    onManagePlugin?: (id: string) => void;
}> & { marketCatalogVersion?: number };
const bundledMarket: MarketView = createMarketView(React);

export default function PluginsCatalog({ mode = "builtin", query = "", clearSearch = () => {} }: {
    mode?: "builtin" | "plugins";
    query?: string;
    clearSearch?: () => void;
}) {
    const { message } = App.useApp();
    const user = useUserStore((state) => state.user);
    const features = useUserStore((state) => state.features);
    const localRuntime = isLocalRuntimeMode() || workspaceCapabilities().local;
    const [params, setParams] = useSearchParams();
    const { state: navigationState } = useLocation();
    const installations = usePluginStore((state) => state.installations);
    const removePlugin = usePluginStore((state) => state.removePlugin);
    const pluginStates = usePluginStore((state) => state.pluginStates);
    const updateConfig = usePluginStore((state) => state.updateConfig);
    const pluginCenterSections = usePluginSlot("pluginCenter.section");
    const appSettingsEntries = usePluginSlot("app.settings");
    const [backendPlugins, setBackendPlugins] = useState<BackendPlugin[]>([]);
    const [backendPluginsLoading, setBackendPluginsLoading] = useState(true);
    const [backendPluginsError, setBackendPluginsError] = useState("");
    const [settingsPluginId, setSettingsPluginId] = useState<string | null>(null);
    const [detailsPluginId, setDetailsPluginId] = useState<string | null>(null);
    const [detailsRestoreFocus, setDetailsRestoreFocus] = useState(false);
    const [installModalOpen, setInstallModalOpen] = useState(false);
    const [installPendingRequest, setInstallPendingRequest] = useState<PluginInstallConfirmRequest | null>(null);
    const [installing, setInstalling] = useState(false);
    const [updatingPluginId, setUpdatingPluginId] = useState<string | null>(null);
    const [updateCheck, setUpdateCheck] = useState<PluginUpdateCheck>();
    const [selectedSection, setSelectedSection] = useState("all");
    const [activatingMarket, setActivatingMarket] = useState(false);

    useEffect(() => {
        const handleRequest = (event: Event) => {
            const custom = event as CustomEvent<PluginInstallConfirmRequest>;
            if (custom.detail) {
                setInstallPendingRequest(custom.detail);
                setInstallModalOpen(true);
            }
        };
        window.addEventListener(PLUGIN_INSTALL_REQUEST_EVENT, handleRequest);
        return () => window.removeEventListener(PLUGIN_INSTALL_REQUEST_EVENT, handleRequest);
    }, []);

    const reloadBackendPlugins = async () => {
        setBackendPluginsLoading(true);
        setBackendPluginsError("");
        try {
            const result = await syncPluginsFromBackend();
            setBackendPlugins(result.plugins || []);
        } catch (error) {
            // 读取失败不清空列表：同时发出的另一次读取可能已经成功。
            const label = error instanceof Error ? error.message : "读取插件失败";
            setBackendPluginsError(label);
            if (mode === "builtin" && backendPlugins.length) message.error(label);
        } finally {
            setBackendPluginsLoading(false);
        }
    };

    useEffect(() => {
        void reloadBackendPlugins();
    }, [localRuntime, user?.id]);

    const registeredPlugins = useMemo(() => backendPlugins.map(toRegisteredPlugin), [backendPlugins]);
    const backendPluginById = useMemo(() => new Map(backendPlugins.map((plugin) => [plugin.manifest.id, plugin])), [backendPlugins]);

    const showProtocols = user?.role === "admin" || features.systemPluginsVisibleToUsers;
    const filteredPlugins = useMemo(() => installedPlugins(backendPlugins, query, showProtocols), [backendPlugins, query, showProtocols]);

    useEffect(() => {
        if (mode !== "builtin" || !installedPlugins(backendPlugins, "", showProtocols).some(plugin => plugin.packageSpec)) return;
        let stale = false;
        void fetchPluginUpdates().then(
            updates => { if (!stale) setUpdateCheck(updates); },
            () => { if (!stale) setUpdateCheck(undefined); },
        );
        return () => { stale = true; };
    }, [backendPlugins, mode, showProtocols]);

    const settingsPlugin = settingsPluginId ? registeredPlugins.find((plugin) => plugin.manifest.id === settingsPluginId) : undefined;
    const settingsInstallation = settingsPlugin ? installations.find((item) => item.manifest.id === settingsPlugin.manifest.id) : undefined;
    const detailsPlugin = detailsPluginId ? registeredPlugins.find((plugin) => plugin.manifest.id === detailsPluginId) : undefined;

    const hasCustomAppSettings = (plugin: RegisteredPlugin) =>
        appSettingsEntries.some((entry) => entry.pluginId === plugin.manifest.id);
    const hasPluginConfiguration = (plugin: RegisteredPlugin) =>
        Boolean(plugin.manifest.configuration?.fields?.length) ||
        hasCustomAppSettings(plugin);
    const canConfigurePlugin = (plugin: RegisteredPlugin) =>
        localRuntime || hasCustomAppSettings(plugin)
            ? hasPluginConfiguration(plugin)
            : Boolean(pluginStates[plugin.manifest.id]?.canConfigure) && hasPluginConfiguration(plugin);

    const togglePlugin = async (plugin: BackendPlugin, enabled: boolean) => {
        try {
            await setPluginActivation(plugin.manifest.id, enabled, plugin.management.activationScope);
            message.success(`${plugin.manifest.name}${enabled ? "已启用" : "已停用"}`);
        } catch (error) {
            message.error(error instanceof Error ? error.message : "更新插件状态失败");
        }
    };

    const handleInstallConfirm = async (request: PluginInstallConfirmRequest) => {
        setInstalling(true);
        try {
            const installed = await installPluginPackage({ source: request.source, registry: request.registry });
            deactivateClientPlugin(installed.manifest.id);
            setInstallModalOpen(false);
            setInstallPendingRequest(null);
            message.success(`已安装插件「${installed.manifest.name}」`);
            await reloadBackendPlugins();
        } catch (error) {
            message.error(error instanceof Error ? error.message : "安装插件失败");
        } finally {
            setInstalling(false);
        }
    };

    const updateInstalledPlugin = async (pluginId: string) => {
        setUpdatingPluginId(pluginId);
        try {
            const updated = await updatePluginPackage(pluginId);
            deactivateClientPlugin(updated.manifest.id);
            message.success(
                isLocalFolderSource(updated.packageSpec)
                    ? `已从文件夹重新加载插件「${updated.manifest.name}」`
                    : `插件「${updated.manifest.name}」已更新到 v${updated.manifest.version}`,
            );
            await reloadBackendPlugins();
            return true;
        } catch (error) {
            message.error(error instanceof Error ? error.message : "更新插件失败");
            return false;
        } finally {
            setUpdatingPluginId(null);
        }
    };

    // 本地文件夹直接重新加载，其他来源先展示更新确认框。
    const handleUpdatePlugin = (plugin: BackendPlugin) => {
        if (isLocalFolderSource(plugin.packageSpec)) {
            void updateInstalledPlugin(plugin.manifest.id);
            return;
        }
        setInstallPendingRequest(pluginUpdateRequest(plugin, updateCheck));
        setInstallModalOpen(true);
    };

    const handleUpdateConfirm = async (request: PluginInstallConfirmRequest) => {
        const target = backendPlugins.find((plugin) => plugin.packageSpec === request.source || plugin.manifest.id === request.source);
        if (!target) {
            message.error("这个插件已经不在了，刷新后再试");
            return;
        }
        setInstalling(true);
        const updated = await updateInstalledPlugin(target.manifest.id);
        setInstalling(false);
        if (updated) {
            setInstallModalOpen(false);
            setInstallPendingRequest(null);
        }
    };

    const handleUninstallPlugin = async (plugin: RegisteredPlugin) => {
        try {
            await uninstallPlugin(plugin.manifest.id);
            deactivateClientPlugin(plugin.manifest.id);
            removePlugin(plugin.manifest.id);
            message.success(`已卸载插件「${plugin.manifest.name}」`);
            await reloadBackendPlugins();
        } catch (error) {
            message.error(error instanceof Error ? error.message : "卸载插件失败");
        }
    };

    const market = backendPluginById.get(marketId);
    const marketDisabled = market?.status === "disabled" || pluginStates[marketId]?.effectiveEnabled === false;
    const enableMarket = async () => {
        if (!market) return;
        setActivatingMarket(true);
        try {
            await setPluginActivation(marketId, true, market.management.activationScope);
            await reloadBackendPlugins();
        } catch (error) {
            message.error(error instanceof Error ? error.message : "启用插件市场失败");
        } finally {
            setActivatingMarket(false);
        }
    };

    const extraSections = pluginCenterSections.filter(entry => !isMarketSection(entry));
    const activeSection = mode === "plugins" ? pluginCenterSections.find(isMarketSection)
        : extraSections.find(entry => sectionKey(entry) === selectedSection);
    const sectionView: MarketView | undefined = activeSection?.payload.component;
    // 仅对已激活的旧市场使用随包视图。新版热更新和第三方扩展仍由各自的插件渲染。
    const SectionView = mode === "plugins" && sectionView && (sectionView.marketCatalogVersion ?? 0) < 4
        ? bundledMarket : sectionView;
    const managePlugin = (id: string) => {
        setSelectedSection("all");
        const name = backendPluginById.get(id)?.manifest.name || id;
        setParams(applicationSearch(params, "builtin", { q: name }), { state: navigationState });
    };
    const matchedSettingsSlot = settingsPlugin
        ? appSettingsEntries.find((entry) => entry.pluginId === settingsPlugin.manifest.id)
        : undefined;

    const openDetails = (event: MouseEvent<HTMLButtonElement>, pluginId: string) => {
        const openedByKeyboard = event.detail === 0;
        setDetailsRestoreFocus(openedByKeyboard);
        setDetailsPluginId(pluginId);
        if (!openedByKeyboard) event.currentTarget.blur();
    };
    const addPlugin = <Button icon={<Plus size={15} />} onClick={() => {
        setInstallPendingRequest(null);
        setInstallModalOpen(true);
    }}>添加插件</Button>;
    const setupActions = <>
        <button type="button" className="assets-header-compact-button" aria-label="刷新插件" title="刷新插件"
            disabled={backendPluginsLoading} aria-busy={backendPluginsLoading} onClick={() => void reloadBackendPlugins()}>
            <RefreshCw className={backendPluginsLoading ? "size-4 animate-spin" : "size-4"} />
        </button>
        {addPlugin}
    </>;
    const retry = <Button onClick={() => void reloadBackendPlugins()}>重试</Button>;
    const loading = <Skeleton active paragraph={{ rows: 3 }} />;

    return (
        <div className="plugins-page">
            {mode === "builtin" && (extraSections.length ? (
                <CatalogToolbar label="插件分类" current={activeSection ? selectedSection : "all"} onChange={setSelectedSection}
                    choices={[
                        { value: "all", label: "全部", count: filteredPlugins.length },
                        ...extraSections.map(entry => ({ value: sectionKey(entry), label: entry.payload.label })),
                    ]} actions={setupActions} />
            ) : (
                <div className="applications-toolbar">
                    <span className="plugin-section-count">{filteredPlugins.length > 0 && `${filteredPlugins.length} 个插件`}</span>
                    <div className="applications-toolbar-actions">{setupActions}</div>
                </div>
            ))}
            <div className="plugins-page-content">
                {mode === "plugins" && market && marketDisabled ? (
                    <WorkspaceState title="插件市场已停用" action={
                        <Button type="primary" loading={activatingMarket} onClick={() => void enableMarket()}>启用插件市场</Button>
                    } />
                ) : activeSection && SectionView ? (
                    <SectionView
                        pluginId={activeSection.pluginId}
                        DetailsModal={AppModal}
                        Markdown={PluginMarkdown}
                        RegistrySelect={Select}
                        Card={PluginCard}
                        Button={Button}
                        {...(mode === "plugins" ? { search: { value: query, onClear: clearSearch }, actions: addPlugin, onManagePlugin: managePlugin, formatCatalogCopy, pluginGuide } : {})}
                        installedPlugins={registeredPlugins}
                        pluginStates={pluginStates}
                        reloadPlugins={reloadBackendPlugins}
                        requestInstallPlugin={(req) => {
                            setInstallPendingRequest(req);
                            setInstallModalOpen(true);
                        }}
                    />
                ) : mode === "plugins" ? (
                    backendPluginsLoading ? loading : <WorkspaceState icon="error" title="插件市场暂不可用"
                        description={backendPluginsError || market?.error} action={retry} />
                ) : filteredPlugins.length ? (
                    <div className="plugins-grid">
                        {filteredPlugins.map(plugin => {
                            const { manifest, management, packageSpec } = plugin;
                            const { id, name, description } = manifest;
                            const installation = installations.find(item => item.manifest.id === id);
                            const state = pluginStates[id];
                            const enabled = state?.effectiveEnabled ?? Boolean(installation?.enabled);
                            const canToggle = localRuntime || user?.role === "admin" || Boolean(state?.canToggle);
                            return (
                                <PluginCard key={id} pluginId={id} name={name} description={formatCatalogCopy(description)}
                                    sourceLabel={PLUGIN_ORIGIN_LABELS[pluginOrigin(plugin)]}
                                    icon={management.kind === "protocol" ? <Cable /> : undefined}
                                    status={!state?.platformAvailable && state?.blockedReason ? state.blockedReason : ""}
                                    openLabel={`查看${name}文档`} onOpen={event => openDetails(event, id)}
                                    actions={<>
                                        {canConfigurePlugin(plugin) && (
                                            <Button type="text" size="small" icon={<Settings2 size={16} />}
                                                aria-label={`${name} 设置`} title="设置" aria-expanded={settingsPluginId === id}
                                                aria-haspopup="dialog" onClick={() => setSettingsPluginId(id)} />
                                        )}
                                        <Button type="text" size="small" danger icon={<Trash2 size={16} />}
                                            aria-label={`卸载${name}`} title="卸载" onClick={() => void handleUninstallPlugin(plugin)} />
                                        <Switch size="sm" disabled={!canToggle} checked={enabled}
                                            aria-label={`${name}，当前${enabled ? "已启用，点击停用" : "已停用，点击启用"}`}
                                            title={!canToggle ? state?.blockedReason : undefined}
                                            onChange={checked => void togglePlugin(plugin, checked)} />
                                    </>}>
                                    {(plugin.source === "package" || updateCheck?.updates.some(item => item.id === id)) && packageSpec && (
                                        <PluginUpdateButton pluginId={id} packageSpec={packageSpec} check={updateCheck}
                                            loading={updatingPluginId === id} onUpdate={() => handleUpdatePlugin(plugin)} />
                                    )}
                                    {(installation?.lastError || plugin.error) && (
                                        <Typography.Text type="danger" className="plugin-error" role="alert">
                                            {installation?.lastError || plugin.error}
                                        </Typography.Text>
                                    )}
                                </PluginCard>
                            );
                        })}
                    </div>
                ) : backendPluginsLoading ? loading : backendPluginsError ? (
                    <WorkspaceState icon="error" title="无法读取已安装插件" description={backendPluginsError} action={retry} />
                ) : query.trim() ? (
                    <WorkspaceState title="没有匹配的插件" action={<Button onClick={clearSearch}>清空搜索</Button>} />
                ) : (
                    <WorkspaceState title="还没有安装插件" action={
                        <Link className="plugin-market-link" to={{ search: applicationSearch(params, "plugins", { q: "" }).toString() }}
                            state={navigationState}>前往插件市场</Link>
                    } />
                )}

                <Modal
                    className="workspace-modal workspace-modal-wide plugin-settings-modal"
                    title={settingsPlugin ? `${settingsPlugin.manifest.name} 设置` : null}
                    open={Boolean(settingsPlugin)}
                    centered
                    footer={null}
                    destroyOnHidden
                    onCancel={() => setSettingsPluginId(null)}
                    styles={{ body: { maxHeight: "min(72vh, 760px)", overflowY: "auto", overscrollBehavior: "contain" } }}
                >
                    {settingsPlugin ? (
                        <>
                            {matchedSettingsSlot ? (
                                (() => {
                                    const SettingsComp = matchedSettingsSlot.payload.component as React.ComponentType<Record<string, unknown>>;
                                    const handleSave = async (patch: Record<string, string | number | boolean>) => {
                                        updateConfig(settingsPlugin.manifest.id, patch);
                                    };
                                    return (
                                        <SettingsComp
                                            pluginId={settingsPlugin.manifest.id}
                                            config={settingsInstallation?.config || {}}
                                            updateConfig={handleSave}
                                            onChange={handleSave}
                                        />
                                    );
                                })()
                            ) : settingsPlugin.manifest.configuration?.fields?.length ? (
                                <PluginFieldsConfigForm
                                    fields={settingsPlugin.manifest.configuration.fields}
                                    initialValues={settingsInstallation?.config || {}}
                                    onSave={(values) => {
                                        updateConfig(settingsPlugin.manifest.id, values as Record<string, string | number | boolean>);
                                        message.success(`${settingsPlugin.manifest.name}配置已保存`);
                                    }}
                                />
                            ) : null}

                            <div className="plugin-permissions">
                                <div>
                                    <span>接入位置</span>
                                    {(settingsPlugin.manifest.surfaces || []).map((surface) => surfaceLabels[surface] ?? surface).join("、") || "由贡献点决定"}
                                </div>
                                <div>
                                    <span>插件能力</span>
                                    {settingsPlugin.manifest.permissions.map((permission) => PLUGIN_PERMISSION_LABELS[permission] ?? permission).join("、")}
                                </div>
                            </div>
                        </>
                    ) : null}
                </Modal>
                <PluginDetailsModal plugin={detailsPlugin} management={detailsPluginId ? backendPluginById.get(detailsPluginId)?.management : undefined} restoreFocus={detailsRestoreFocus} onClose={() => setDetailsPluginId(null)} />
                <PluginInstallConfirmModal
                    open={installModalOpen}
                    initialRequest={installPendingRequest}
                    loading={installing}
                    onCancel={() => {
                        setInstallModalOpen(false);
                        setInstallPendingRequest(null);
                    }}
                    onConfirm={(req) => void (req.isUpdate ? handleUpdateConfirm(req) : handleInstallConfirm(req))}
                />
            </div>
        </div>
    );
}

function toRegisteredPlugin(plugin: BackendPlugin): RegisteredPlugin {
    return { manifest: plugin.manifest, source: plugin.source };
}

function isMarketSection(entry: { pluginId: string; payload: { id: string } }) {
    return entry.pluginId === marketId && entry.payload.id === "market";
}

function sectionKey(entry: { pluginId: string; payload: { id: string } }) {
    return `slot:${entry.pluginId}:${entry.payload.id}`;
}
