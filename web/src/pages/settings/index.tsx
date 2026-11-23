import { App, Button } from "antd";
import { ArrowLeft } from "lucide-react";
import { lazy, Suspense, useLayoutEffect } from "react";
import { Navigate, useNavigate, useSearchParams } from "react-router";

import { useConfigStore, useEffectiveConfig } from "@/stores/use-config-store";
import { useUserStore } from "@/stores/use-user-store";
import { ChannelSettingsPane, channelValidationError, focusInvalidChannelField, isChannelReady } from "./channel-settings-pane";

const AccountSettingsModal = lazy(() => import("@/components/account-settings/account-settings-modal").then(({ AccountSettingsModal }) => ({ default: AccountSettingsModal })));
type ConfigSectionKey = "channels" | "models" | "prompts" | "storage" | "diagnostics";

export function isConfigSection(value: string | null): value is ConfigSectionKey {
    return value === "channels" || value === "models" || value === "prompts" || value === "storage" || value === "diagnostics";
}

export default function SettingsPage() {
    const { message } = App.useApp();
    const navigate = useNavigate();
    const [searchParams, setSearchParams] = useSearchParams();
    const requestedSection = searchParams.get("section");
    const customChannelsEnabled = useUserStore((state) => state.features.customChannelsEnabled);
    const activeSection = isConfigSection(requestedSection) ? requestedSection : "channels";
    const config = useConfigStore((state) => state.config);
    const effectiveConfig = useEffectiveConfig();
    const shouldPromptContinue = searchParams.get("continue") === "1";
    const userChannels = config.channels.filter((channel) => channel.scope !== "system");
    useLayoutEffect(() => {
        document.body.classList.add("app-user-overlays");
        return () => document.body.classList.remove("app-user-overlays");
    }, []);

    const selectSection = (section: ConfigSectionKey) => {
        const next = new URLSearchParams(searchParams);
        next.set("section", section);
        if (section === "channels") {
            next.delete("taskId");
            next.delete("projectId");
        }
        setSearchParams(next, { replace: true });
    };

    const finishConfig = () => {
        const invalidChannel = customChannelsEnabled ? userChannels.find((channel) => channelValidationError(channel)) : undefined;
        if (invalidChannel) {
            selectSection("channels");
            message.warning(`${invalidChannel.name || "未命名渠道"}：${channelValidationError(invalidChannel)}`);
            focusInvalidChannelField(invalidChannel);
            return;
        }
        if (!effectiveConfig.channels.some(isChannelReady)) {
            selectSection("channels");
            message.error(customChannelsEnabled ? (shouldPromptContinue ? "请先完成至少一个渠道的 Base URL、API Key 和模型配置" : "当前没有可用渠道，请先完成连接信息和模型配置") : "当前没有可用的系统模型，请联系管理员配置系统渠道");
            return;
        }
        message.success("配置已保存，正在返回创作页面");
        navigate(-1);
    };

    if (requestedSection === "assistant") {
        return <Navigate to="/applications?tab=skills" replace />;
    }

    return (
        <main className="settings-page app-workspace-page app-user-workspace app-section-page flex h-full min-h-0 flex-col text-foreground">
                {shouldPromptContinue ? <div className="settings-topbar shrink-0">
                    <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
                        <Button icon={<ArrowLeft className="size-4" />} onClick={() => navigate(-1)}>返回创作</Button>
                        <Button type="primary" onClick={finishConfig}>保存并返回</Button>
                    </div>
                </div> : null}
            <div className="settings-library-frame flex min-h-0 flex-1 flex-col md:flex-row">
                <section className="settings-content flex min-h-0 min-w-0 flex-1 flex-col">
                    <div className="app-workspace-scroll app-section-page-content min-h-0 flex-1 overflow-y-auto overscroll-contain">
                        <div className="settings-pane-root mx-auto w-full max-w-none">
                            <div className="settings-pane"><ChannelSettingsPane onOpenModels={() => selectSection("models")} onOpenDiagnostics={() => selectSection("diagnostics")} /></div>
                        </div>
                    </div>
                </section>
            </div>
            {activeSection !== "channels" ? <Suspense fallback={null}>
                <AccountSettingsModal
                    open
                    initialSection={activeSection}
                    onClose={() => selectSection("channels")}
                    onManageChannels={() => selectSection("channels")}
                    diagnosticContext={{ taskId: searchParams.get("taskId") || undefined, projectId: searchParams.get("projectId") || undefined }}
                />
            </Suspense> : null}
        </main>
    );
}
