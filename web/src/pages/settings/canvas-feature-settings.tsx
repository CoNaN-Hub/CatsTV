import { PRODUCT_NAME } from "@/lib/product-brand";
import { Button } from "antd";
import { Bell, Boxes, Cable, Eraser, Grid2X2, Layers, MousePointer2, ScanLine } from "lucide-react";
import { useId, useState } from "react";
import { Link } from "react-router";
import { ModelLogo } from "@/components/model-logo";
import { http } from "@/services/api/request";
import { clearVideoPreviewCache } from "@/services/api/resources";
import type { AiConfig } from "@/stores/use-config-store";
import { canvasProviderSection, localCreationProviderIcon, type CanvasProviderSection } from "@/lib/creation-channels";
import { CanvasProviderSettings } from "./canvas-provider-settings";
import { useInterfaceLanguage } from "@/stores/use-interface-language";
import { CanvasBehaviorSettings } from "./canvas-behavior-settings";
import { ModelChannelDisplaySettings } from "./model-channel-display-settings";

const featureSections = [
    { id: "connection", label: "连线", en: "Connections", icon: Cable },
    { id: "canvas", label: "画布", en: "Canvas", icon: Grid2X2 },
    { id: "interaction", label: "交互", en: "Controls", icon: MousePointer2 },
    { id: "node", label: "节点", en: "Nodes", icon: Boxes },
    { id: "channels", label: "模型渠道", en: "Model channels", icon: Layers },
    { id: "sound", label: "提示音", en: "Sounds", icon: Bell },
    { id: "dreamina", label: "即梦 CLI", en: "Jimeng CLI" },
    { id: "lovart", label: "Lovart", en: "Lovart" },
    { id: "libtv", label: "LibTV", en: "LibTV" },
    { id: "codex", label: "Codex", en: "Codex" },
    { id: "antigravity", label: "Antigravity", en: "Antigravity" },
    { id: "openai", label: "OpenAI", en: "OpenAI" },
    { id: "gemini-web", label: "Gemini 网页", en: "Gemini on the web" },
    { id: "google-flow", label: "Google Flow", en: "Google Flow" },
    { id: "upscale", label: "超清", en: "Upscaling", icon: ScanLine },
    { id: "cache", label: "清理缓存", en: "Cache", icon: Eraser },
] as const;

type Feature = typeof featureSections[number]["id"];

export function CanvasFeatureSettings({ config, manageChannels, onClose, initialProvider }: {
    config: AiConfig;
    manageChannels: () => void;
    onClose: () => void;
    initialProvider?: CanvasProviderSection;
}) {
    const [active, setActive] = useState<Feature>(initialProvider || "channels");
    const titleId = useId();
    const english = useInterfaceLanguage(state => state.language === "en-US");
    const current = featureSections.find(section => section.id === active)!;
    const provider = canvasProviderSection(active);
    return <div className="canvas-feature-layout">
        <nav className="canvas-feature-nav" aria-label={english ? "Canvas settings" : "画布功能分类"}>
            {featureSections.map(section => {
                const { id, label, en } = section;
                return <button key={id} type="button" aria-current={active === id ? "page" : undefined} onClick={() => setActive(id)}>
                    {"icon" in section
                        ? <section.icon size={16} strokeWidth={1.8} aria-hidden="true" />
                        : <ModelLogo icon={section.id === "openai" ? "OpenAI" : localCreationProviderIcon[section.id]} size={16} />}
                    <span>{english ? en : label}</span>
                </button>;
            })}
        </nav>
        <section className="canvas-feature-content" aria-labelledby={titleId} tabIndex={0} key={active}>
            <h3 className="canvas-feature-title" id={titleId}>{english ? current.en : current.label}</h3>
            {active === "channels" && <ModelChannelDisplaySettings config={config} />}
            {provider && <CanvasProviderSettings provider={provider} manageChannels={manageChannels} />}
            {active === "upscale" && <div className="account-setting-row">
                <div><h3>AI 超分</h3><p>可从图片和视频节点的菜单发起，也可从工具箱处理本地素材。</p></div>
                <Link className="ant-btn ant-btn-default" to="/tools?tool=ai-upscale" onClick={onClose}>打开超分工具</Link>
            </div>}
            {active === "cache" && <PlaybackCacheSettings />}
            {(active === "connection" || active === "canvas" || active === "interaction" || active === "node" || active === "sound") &&
                <CanvasBehaviorSettings section={active} />}
        </section>
    </div>;
}

function PlaybackCacheSettings() {
    const [state, setState] = useState<"ready" | "loading" | "failed">("ready");
    const [cleared, setCleared] = useState<number>();
    const clear = async () => {
        setState("loading");
        try {
            const result = await clearVideoPreviewCache();
            setCleared(result.cleared);
            setState("ready");
        } catch {
            setState("failed");
        }
    };
    return <div className="account-setting-row">
        <div><h3>视频播放缓存</h3><p>清理自动生成、可以重新创建的预览文件。</p>
            <p role="status">{state === "failed" ? "清理失败，请重试" : cleared !== undefined && state === "ready" ? `已清理 ${cleared} 个文件` : ""}</p>
        </div><Button onClick={() => void clear()} loading={state === "loading"}>清理视频预览</Button>
    </div>;
}

export function NetworkSettings() {
    const [checking, setChecking] = useState(false);
    const [result, setResult] = useState("");
    const check = async () => {
        setChecking(true);
        try {
            await http.get("/workspace/bootstrap", { timeout: 8000 });
            setResult(`当前 ${PRODUCT_NAME} 服务连接正常`);
        } catch {
            setResult(`无法连通当前 ${PRODUCT_NAME} 服务`);
        } finally {
            setChecking(false);
        }
    };
    return <div className="account-setting-row">
        <div><h3>{PRODUCT_NAME} 服务连接</h3><p role="status">{result || `检查当前窗口与 ${PRODUCT_NAME} 服务之间的连接。`}</p></div>
        <Button loading={checking} onClick={() => void check()}>检测连接</Button>
    </div>;
}
