import { ChevronLeft, ExternalLink, Monitor, Plus, Puzzle, Sparkles } from "lucide-react";
import { type ReactNode } from "react";
import { ModelLogo } from "@/components/model-logo";
import { isLocalVendor, servicePresetFor, standardServicePresets, vendorPresetFor, type ModelServicePresetItem, type VendorPreset } from "@/lib/model-service-presets";
import { useConfigStore, type ModelChannel } from "@/stores/use-config-store";
import { isModelCatalogKeyPreset } from "./settings-model-catalog-config";
import type { ModelProtocolDefinition } from "@/lib/model-protocols";
import { useInterfaceLanguage } from "@/stores/use-interface-language";
import DeepSeek from "@lobehub/icons/es/DeepSeek/components/Color";
import Gemini from "@lobehub/icons/es/Gemini/components/Color";
import Minimax from "@lobehub/icons/es/Minimax/components/Color";
import Volcengine from "@lobehub/icons/es/Volcengine/components/Color";
import Zhipu from "@lobehub/icons/es/Zhipu/components/Color";
import OpenRouter from "@lobehub/icons/es/OpenRouter/components/Color";

const marks = { deepseek: DeepSeek, gemini: Gemini, minimax: Minimax, ark: Volcengine, zhipu: Zhipu, openrouter: OpenRouter };

export function ProviderMark({ id, icon, size = 24 }: { id: string; icon?: string; size?: number }) {
    const Mark = marks[id as keyof typeof marks];
    if (Mark) return <Mark size={size} aria-hidden />;
    if (icon || id === "xai") return <ModelLogo icon={icon || "XAI"} size={size} />;
    return <Monitor size={size} aria-hidden />;
}

export function providerId(channel: ModelChannel, vendors: VendorPreset[]) {
    return vendorPresetFor(channel, vendors)?.id || servicePresetFor(channel);
}

function ServiceRow({ label, detail, children, onClick, added }: { label: string; detail: string; children: ReactNode; onClick: () => void; added?: string }) {
    return <button type="button" aria-label={label} className="service-choice" onClick={onClick}>
        <span className="service-mark" aria-hidden>{children}</span>
        <span><strong>{label}{added && <span className="service-added">{added}</span>}</strong><small>{detail}</small></span>
    </button>;
}

type Props = {
    vendors: VendorPreset[];
    partners: ModelServicePresetItem[];
    plugins: ModelProtocolDefinition[];
    onBack?: () => void;
    onPreset: (preset: ModelServicePresetItem, assisted?: boolean) => void;
    onVendor: (preset: VendorPreset) => void;
    onPlugin: (plugin: ModelProtocolDefinition) => void;
};

export function ModelServicePicker({ vendors, partners, plugins, onPreset, onVendor, onPlugin, onBack }: Props) {
    const english = useInterfaceLanguage(state => state.language === "en-US");
    const presets = standardServicePresets();
    const custom = presets.find(item => item.id === "compatible")!;
    const locals = vendors.filter(isLocalVendor);
    const channels = useConfigStore(state => state.config.channels);
    const saved = new Map<string, number>();
    for (const channel of channels) {
        if (channel.scope === "system" || isModelCatalogKeyPreset(channel)) continue;
        const id = providerId(channel, vendors);
        saved.set(id, (saved.get(id) || 0) + 1);
    }
    const added = (id: string) => {
        const count = saved.get(id);
        if (!count) return;
        return (english ? "Added" : "已添加") + (count > 1 ? " × " + count : "");
    };
    const renderPreset = (item: ModelServicePresetItem) =>
        <ServiceRow key={item.id} label={item.name} detail={item.baseUrl} added={added(item.id)} onClick={() => onPreset(item)}>
            <ProviderMark id={item.id} icon={item.icon} />
        </ServiceRow>;
    const renderVendor = (item: VendorPreset) =>
        <ServiceRow key={item.id} label={item.label.replace(/（本机）$/, "")} detail={item.baseUrl} added={added(item.id)} onClick={() => onVendor(item)}>
            <ProviderMark id={item.id} />
        </ServiceRow>;
    return <section className="service-picker" aria-label={english ? "Choose a provider" : "选择服务商"} data-onboarding="add-api">
        {onBack && <button type="button" className="service-picker-back" onClick={onBack}><ChevronLeft size={16} /><span>{english ? "Back to connections" : "返回已添加的服务"}</span></button>}
        <h3>{english ? "Popular providers" : "常用服务"}</h3>
        <div className="service-picker-grid">
            {presets.filter(item => item !== custom).map(renderPreset)}
            {vendors.filter(item => !isLocalVendor(item)).map(renderVendor)}
        </div>
        <h3>{english ? "Custom providers" : "自定义服务"}</h3>
        <div className="service-picker-grid">
            <ServiceRow label={english ? "Add a third-party service" : "添加第三方模型服务"} detail={english ? "Use a compatible URL. Add as many as you need." : "使用兼容的 API 地址，可添加多个服务"} onClick={() => onPreset(custom)}>
                <Plus size={22} />
            </ServiceRow>
            <ServiceRow label={english ? "Set up with Agent" : "让 Agent 帮我填写"} detail={english ? "Paste API docs or a sample request" : "从接口文档或请求示例中识别配置"} onClick={() => onPreset(custom, true)}>
                <Sparkles size={20} />
            </ServiceRow>
        </div>
        {!!locals.length && <details className="service-picker-local">
            <summary>{english ? "Local services" : "本机服务"}</summary>
            <div className="service-picker-grid">{locals.map(renderVendor)}</div>
        </details>}
        {(partners.length > 0 || plugins.length > 0) && <>
            <h3>{english ? "Plugin services" : "插件服务"}</h3>
            <div className="service-picker-grid">
                {partners.map(renderPreset)}
                {plugins.map(item => <ServiceRow key={item.value} label={item.label} detail={item.baseUrl || item.value} onClick={() => onPlugin(item)}>
                    <Puzzle size={20} />
                </ServiceRow>)}
            </div>
        </>}
    </section>;
}

export function LocalServiceHelp({ vendor }: { vendor: VendorPreset }) {
    if (vendor.id === "ollama") return <div className="model-service-local-help">
        <p>启动 Ollama 后，API Key 填 <code>ollama</code> 作为占位，再读取模型目录。</p>
        <details>
            <summary>如何安装本地模型？</summary>
            <ol>
                <li>在这台电脑上<a href="https://ollama.com/download" target="_blank" rel="noopener noreferrer"
                    onClick={event => {
                        if (window.runtime?.BrowserOpenURL) {
                            event.preventDefault();
                            window.runtime.BrowserOpenURL(event.currentTarget.href);
                        }
                    }}>下载并启动 Ollama <ExternalLink size={12} aria-hidden /></a>。</li>
                <li>在终端下载模型，例如 <code>ollama pull qwen3:4b</code>。</li>
                <li>回到这里读取模型，勾选下载好的模型并保存。</li>
            </ol>
        </details>
    </div>;
    const gateway = vendor.id === "litellm" || vendor.id === "newapi";
    return <p className="model-service-local-help">{gateway
        ? "请先启动本机网关。请求会转发到网关配置的服务商，可能使用云端模型。"
        : "请先在本机启动推理服务并加载模型，再核对地址和端口。"}</p>;
}
