import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronRight, Globe, HardDrive, KeyRound, RefreshCw } from "lucide-react";
import { ModelLogo } from "@/components/model-logo";
import { useLocalCreationStatus } from "@/hooks/use-local-creation-status";
import { localCreationConnected, localCreationProviderIcon, type CanvasProviderSection } from "@/lib/creation-channels";
import { ollamaPreset, vendorPresetFor } from "@/lib/model-service-presets";
import { getDesktopAppBinding } from "@/services/desktop-runtime";
import { isBuiltinCatsTVChannel, type ModelChannel } from "@/stores/use-config-store";
import { useInterfaceLanguage } from "@/stores/use-interface-language";
import { isModelCatalogKeyPreset } from "./settings-model-catalog-config";
import "./connection-center.css";

const services = [
    ["codex", "Codex", "ChatGPT 本机登录", "Local ChatGPT sign-in"],
    ["antigravity", "Antigravity", "Google 本机登录", "Local Google sign-in"],
    ["dreamina", "即梦 CLI", "命令行登录", "CLI sign-in"],
    ["pippit", "小云雀 CLI", "命令行登录", "CLI sign-in"],
    ["lovart", "Lovart", "账号授权", "Account authorization"],
    ["libtv", "LibTV", "账号授权", "Account authorization"],
] as const;

type OpenProvider = (provider: CanvasProviderSection) => void;

function Row({ icon, name, hint, ready, status, open, english }: {
    icon: ReactNode; name: string; hint: string; ready?: boolean; status: string; open: () => void; english: boolean;
}) {
    return <button type="button" className="connection-row" onClick={open}>
        <span className="connection-logo" aria-hidden>{icon}</span>
        <span className="connection-name">{name}<small>{hint}</small></span>
        <span className="connection-state" data-ready={ready}>{status}</span>
        <span className="connection-manage">{english ? "Manage" : "管理"}<ChevronRight size={15} aria-hidden /></span>
    </button>;
}

function Service({ item, open, english }: { item: typeof services[number]; open: OpenProvider; english: boolean }) {
    const [id, name, hint, hintEn] = item;
    const { data, isPending, isError } = useLocalCreationStatus(id, true, true);
    const count = new Set([...(data?.models ?? []), ...(data?.imageModels ?? []), ...(data?.videoModels ?? []),
        ...(!data?.connected || localCreationConnected(data, id, "audio") ? data?.audioModels ?? [] : [])]).size;
    const ready = !isError && data?.connected;
    const state = isError ? (english ? "Check failed" : "检测失败") : isPending ? (english ? "Checking…" : "检测中…")
        : ready ? (english ? "Connected" : "已连接") : (data?.available || count) ? (english ? "Disconnected" : "未连接")
        : (english ? "Setup needed" : "待配置");
    const models = !count ? "" : english ? `${count} model${count === 1 ? "" : "s"} ${ready ? "available" : "detected"}`
        : ready ? `${count} 个模型可用` : `已识别 ${count} 个模型`;
    const credits = ready && data?.credits != null ? `${data.credits.toLocaleString(english ? "en-US" : "zh-CN")} ${english ? "credits" : "积分"}` : "";
    const label = english && id === "dreamina" ? "Jimeng CLI" : english && id === "pippit" ? "Pippit CLI" : name;
    return <Row english={english} icon={<ModelLogo icon={localCreationProviderIcon[id]} size={21} />}
        name={label} hint={english ? hintEn : hint} ready={ready} open={() => open(id)}
        status={[state, !isError && models, credits].filter(Boolean).join(" · ")} />;
}

export function ConnectionCenter({ channels, openProvider, manageChannels, openOllama }: {
    channels: ModelChannel[]; openProvider: OpenProvider; manageChannels: () => void; openOllama: (id?: string) => void;
}) {
    const english = useInterfaceLanguage(state => state.language === "en-US");
    const text = (zh: string, en: string) => english ? en : zh;
    const bridge = useLocalCreationStatus("gemini-web");
    const paired = !bridge.isError && bridge.data?.connected && !bridge.data.browserUpgradeRequired && !bridge.data.browserOffline;
    const browserState = bridge.isError ? text("检测失败", "Check failed") : bridge.isPending ? text("检测中…", "Checking…")
        : bridge.data?.browserUpgradeRequired ? text("需更新扩展", "Update required")
        : bridge.data?.browserOffline ? text("已配对 · 离线", "Paired · offline")
        : paired ? text("已配对", "Paired") : bridge.data?.projectSessions ? text("已配对 · 需检查网页", "Paired · check websites")
        : text("未配对", "Not paired");
    const detect = getDesktopAppBinding()?.LocalOllamaModels;
    const local = useQuery({ queryKey: ["local-ollama-models"], queryFn: () => detect!(), enabled: !!detect, retry: false });
    const configured = channels.filter(c => c.scope !== "system" && !isModelCatalogKeyPreset(c) && !isBuiltinCatsTVChannel(c) && c.baseUrl?.trim());
    const isOllama = (channel: ModelChannel) => !!vendorPresetFor(channel, [ollamaPreset]);
    const saved = configured.find(isOllama);
    const count = local.data?.length ?? 0;
    const ollamaState = !detect ? text(saved ? "已配置" : "未配置", saved ? "Configured" : "Not configured")
        : local.isFetching ? text("检测中…", "Checking…") : local.isError ? text("检测失败", "Check failed")
        : count ? text(`${count} 个本地模型`, `${count} local model${count === 1 ? "" : "s"}`) : text("服务已启动 · 暂无模型", "Running · no models");
    const apiCount = configured.filter(c => !isOllama(c)).length;
    return <div className="connection-center">
        <p>{text("查看连接状态，选择服务前往对应的管理页。", "Select a service to manage its connection.")}</p>
        <section>
            <h3>{text("账号与命令行", "Accounts and CLI")}</h3>
            <div className="connection-list">
                {services.map(item => <Service key={item[0]} item={item} open={openProvider} english={english} />)}
            </div>
        </section>
        <section>
            <h3>{text("网页服务", "Web services")}</h3>
            <div className="connection-list">
                <Row english={english} icon={<Globe size={20} />} name={text("浏览器扩展", "Browser extension")}
                    hint={text("Gemini 网页、Google Flow、Flow Music", "Gemini, Google Flow, Flow Music")}
                    ready={paired} status={browserState} open={() => openProvider("gemini-web")} />
            </div>
        </section>
        <section>
            <div className="connection-heading">
                <h3>{text("本地模型与 API", "Local models and APIs")}</h3>
                {detect && <button type="button" disabled={local.isFetching} onClick={() => void local.refetch()}>
                    <RefreshCw size={13} aria-hidden />{text("重新检测 Ollama", "Recheck Ollama")}
                </button>}
            </div>
            <div className="connection-list">
                <Row english={english} icon={<HardDrive size={20} />} name="Ollama" hint={text("本机模型服务", "Local model server")}
                    ready={!!detect && local.isSuccess && !local.isFetching} status={ollamaState} open={() => openOllama(saved?.id)} />
                <Row english={english} icon={<KeyRound size={20} />} name={text("开发者 API", "Developer APIs")}
                    hint={text("OpenAI、Gemini 和自定义渠道，按 API 项目计费", "OpenAI, Gemini and custom services billed by API project")}
                    ready={apiCount > 0} status={apiCount ? text(`已配置 ${apiCount} 个渠道`, `${apiCount} configured`) : text("未配置", "Not configured")}
                    open={manageChannels} />
            </div>
        </section>
    </div>;
}
