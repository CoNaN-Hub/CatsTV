import { App, Button } from "antd";
import { ArrowLeft } from "lucide-react";
import { lazy, Suspense, useLayoutEffect, useState } from "react";
import { Navigate, useLocation, useNavigate, useSearchParams } from "react-router";

import { useConfigStore, useEffectiveConfig } from "@/stores/use-config-store";
import { useDesktopChatOptions } from "@/hooks/use-desktop-chat-models";
import { useUserStore } from "@/stores/use-user-store";
import { channelValidationError, isChannelReady } from "./channel-settings-pane";
import { isModelCatalogKeyPreset } from "./settings-model-catalog-config";

const AccountSettingsModal = lazy(() => import("@/components/account-settings/account-settings-modal").then(({ AccountSettingsModal }) => ({ default: AccountSettingsModal })));
const configSections = ["general", "connections", "channels", "cli", "models", "prompts", "storage", "diagnostics", "text", "image", "video", "3d", "music", "soundEffect", "speech", "canvas-features", "network"] as const;
type ConfigSectionKey = typeof configSections[number];

export function isConfigSection(value: string | null): value is ConfigSectionKey {
    return configSections.some(section => section === value);
}

export default function SettingsPage() {
    const { message } = App.useApp();
    const navigate = useNavigate();
    const location = useLocation();
    const [searchParams, setSearchParams] = useSearchParams();
    const [invalidChannelId, setInvalidChannelId] = useState<string>();
    const requestedSection = searchParams.get("section") === "audio" ? "speech" : searchParams.get("section");
    const customChannelsEnabled = useUserStore((state) => state.features.customChannelsEnabled);
    const activeSection = isConfigSection(requestedSection) ? requestedSection : "channels";
    const config = useConfigStore((state) => state.config);
    const effectiveConfig = useEffectiveConfig();
    const shouldPromptContinue = searchParams.get("continue") === "1";
    const desktopOptions = useDesktopChatOptions(shouldPromptContinue, config.assistantModel);
    const userChannels = config.channels.filter((channel) => channel.scope !== "system" && !isModelCatalogKeyPreset(channel));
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
        const invalidChannel = customChannelsEnabled ? userChannels.find((channel) => channel.enabled !== false && channelValidationError(channel)) : undefined;
        if (invalidChannel) {
            setInvalidChannelId(invalidChannel.id);
            selectSection("channels");
            message.warning(`${invalidChannel.name || "未命名渠道"}：${channelValidationError(invalidChannel)}`);
            return;
        }
        if (!effectiveConfig.channels.some(isChannelReady) && !desktopOptions.some(option => option.value === config.assistantModel)) {
            selectSection("channels");
            message.error(customChannelsEnabled ? (shouldPromptContinue ? "请先完成至少一个渠道的 Base URL、API Key 和模型配置" : "当前没有可用渠道，请先完成连接信息和模型配置") : "当前没有可用的系统模型，请联系管理员配置系统渠道");
            return;
        }
        message.success("配置已保存，正在返回创作页面");
        navigate(-1);
    };

    if (requestedSection === "language" || requestedSection === "appearance") {
        const next = new URLSearchParams(searchParams);
        next.set("section", "general");
        return <Navigate to={{ search: next.toString() }} replace />;
    }

    if (requestedSection === "assistant") {
        return <Navigate to="/tools?tab=skills" replace />;
    }

    return (
        <main className="settings-page app-workspace-page app-user-workspace app-section-page flex h-full min-h-0 flex-col text-foreground">
            <Suspense fallback={null}>
                <AccountSettingsModal
                    key={invalidChannelId}
                    open
                    initialSection={activeSection === "models" ? "image" : activeSection}
                    initialChannelId={invalidChannelId}
                    onClose={() => location.key === "default" ? navigate("/", { replace: true }) : navigate(-1)}
                    actions={shouldPromptContinue ? <div className="flex flex-wrap items-center gap-2">
                        <Button icon={<ArrowLeft size={15} />} onClick={() => navigate(-1)}>返回创作</Button>
                        <Button type="primary" onClick={finishConfig}>保存并返回</Button>
                    </div> : null}
                    diagnosticContext={{ taskId: searchParams.get("taskId") || undefined, projectId: searchParams.get("projectId") || undefined }}
                />
            </Suspense>
        </main>
    );
}
