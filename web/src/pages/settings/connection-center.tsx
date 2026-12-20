import { useState } from "react";
import { Button } from "antd";
import { useQuery } from "@tanstack/react-query";
import { ChevronDown, HardDrive, KeyRound } from "lucide-react";
import { ModelLogo } from "@/components/model-logo";
import { useLocalCreationStatus } from "@/hooks/use-local-creation-status";
import { localCreationProviderIcon } from "@/lib/creation-channels";
import { getDesktopAppBinding } from "@/services/desktop-runtime";
import { CanvasProviderSettings } from "./canvas-provider-settings";
import { BrowserCreationSettings } from "./browser-creation-settings";
import { ollamaPreset } from "@/lib/model-service-presets";
import "./connection-center.css";

const services = [
    ["codex", "Codex", "ChatGPT 本机登录"],
    ["antigravity", "Antigravity", "Google 本机登录"],
    ["dreamina", "即梦 CLI", "命令行登录"],
    ["pippit", "小云雀 CLI", "命令行登录"],
    ["lovart", "Lovart", "账号授权"],
    ["libtv", "LibTV", "账号授权"],
] as const;

function Service({ item, manageChannels }: { item: typeof services[number]; manageChannels: () => void }) {
    const [id, name, hint] = item;
    const [expanded, toggle] = useState(false);
    const { data, isPending, isError } = useLocalCreationStatus(id, true, true);
    const count = new Set([...(data?.models ?? []), ...(data?.imageModels ?? []), ...(data?.videoModels ?? []),
        ...(!data?.connected || data.audioConnected ? data?.audioModels ?? [] : [])]).size;
    const status = isError ? "检测失败" : isPending ? "检测中…" : data?.connected
        ? count ? `已连接 · ${count} 个模型可用` : "已连接 · 暂未读到模型"
        : count ? `未连接 · 已识别 ${count} 个模型` : data?.available ? "未连接" : "待配置";
    return <section className="connection-service">
        <button type="button" className="connection-row" aria-expanded={expanded} onClick={() => toggle(!expanded)}>
            <ModelLogo icon={localCreationProviderIcon[id]} size={21} />
            <span>{name}<small>{hint}</small></span>
            <span className="connection-state" data-ready={!isError && data?.connected}>{status}</span>
            <ChevronDown size={15} aria-hidden />
        </button>
        {expanded && <CanvasProviderSettings provider={id} manageChannels={manageChannels} />}
    </section>;
}

export function ConnectionCenter({ manageChannels, openOllama }: { manageChannels: () => void; openOllama: () => void }) {
    const detect = getDesktopAppBinding()?.LocalOllamaModels;
    const local = useQuery({ queryKey: ["local-ollama-models"], queryFn: () => detect!(), enabled: !!detect, retry: false });
    return <div className="connection-center">
        <p>选择服务查看登录状态和可用模型。各平台的订阅和额度独立计算。</p>
        <h3>账号与 CLI</h3>
        {services.map(item => <Service key={item[0]} item={item} manageChannels={manageChannels} />)}
        <h3>本地模型与 API</h3>
        <div className="connection-row">
            <HardDrive size={19} />
            <span>Ollama<small>{!detect ? ollamaPreset.baseUrl : local.isFetching ? "正在检测本机模型…" :
                local.isError ? "未读取到模型，请检查本机 Ollama 服务" : local.data?.length ?
                    `${local.data.length} 个模型 · ${local.data.slice(0, 2).join("、")}` : "服务已启动，请先下载模型"}</small></span>
            {detect && <Button type="text" loading={local.isFetching} onClick={() => void local.refetch()}>重新检测</Button>}
            <Button onClick={openOllama}>配置 Ollama</Button>
        </div>
        <div className="connection-row">
            <KeyRound size={19} /><span>开发者 API<small>Gemini、OpenAI 和自定义服务，按 API 项目计费</small></span>
            <Button onClick={() => manageChannels()}>管理 API 接入</Button>
        </div>
        <h3>Gemini 网页与 Google Flow</h3>
        <div className="canvas-provider-settings">
            <BrowserCreationSettings provider="gemini-web" shared />
        </div>
    </div>;
}
