import { PRODUCT_NAME } from "@/lib/product-brand";
import { Button } from "antd";
import { Bell, Boxes, Cable, Eraser, Grid2X2, Layers, MousePointer2, ScanLine } from "lucide-react";
import { useId, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { ModelLogo } from "@/components/model-logo";
import { http } from "@/services/api/request";
import { clearVideoPreviewCache } from "@/services/api/resources";
import type { AiConfig } from "@/stores/use-config-store";
import { localCreationProviderIcon, type CanvasProviderSection } from "@/lib/creation-channels";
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
    { id: "upscale", label: "超清", en: "Upscaling", icon: ScanLine },
    { id: "cache", label: "清理缓存", en: "Cache", icon: Eraser },
] as const;

const cliSections = [
    { id: "dreamina", label: "即梦 CLI", en: "Jimeng CLI" },
    { id: "pippit", label: "小云雀 CLI", en: "Pippit CLI" },
    { id: "lovart", label: "Lovart", en: "Lovart" },
    { id: "libtv", label: "LibTV", en: "LibTV" },
    { id: "codex", label: "Codex", en: "Codex" },
    { id: "antigravity", label: "Antigravity", en: "Antigravity" },
    { id: "openai", label: "OpenAI", en: "OpenAI" },
    { id: "gemini-web", label: "Gemini 网页", en: "Gemini on the web" },
    { id: "google-flow", label: "Google Flow", en: "Google Flow" },
] as const;

type Feature = typeof featureSections[number];
type CliSection = typeof cliSections[number];

function SettingsColumns<T extends Feature | CliSection>({ items, navLabel, current, select, children }: {
    items: readonly T[];
    navLabel: string;
    current: T;
    select: (id: T["id"]) => void;
    children: ReactNode;
}) {
    const titleId = useId();
    const english = useInterfaceLanguage(state => state.language === "en-US");
    return <div className="canvas-feature-layout">
        <nav className="canvas-feature-nav" aria-label={navLabel}>
            {items.map(section => <button key={section.id} type="button"
                aria-current={current.id === section.id ? "page" : undefined} onClick={() => select(section.id)}>
                {"icon" in section
                    ? <section.icon size={16} strokeWidth={1.8} aria-hidden="true" />
                    : <ModelLogo icon={section.id === "openai" ? "OpenAI" : localCreationProviderIcon[section.id]} size={16} />}
                <span>{english ? section.en : section.label}</span>
            </button>)}
        </nav>
        <section className="canvas-feature-content" aria-labelledby={titleId} tabIndex={0} key={current.id}>
            <h3 className="canvas-feature-title" id={titleId}>{english ? current.en : current.label}</h3>
            {children}
        </section>
    </div>;
}

export function CliConnections({ provider, select, manageChannels }: {
    provider: CanvasProviderSection;
    select: (provider: CanvasProviderSection) => void;
    manageChannels: () => void;
}) {
    const english = useInterfaceLanguage(state => state.language === "en-US");
    const current = cliSections.find(section => section.id === provider) ?? cliSections[0];
    return <SettingsColumns items={cliSections} navLabel={english ? "CLI providers" : "CLI 接入分类"} current={current} select={select}>
        <CanvasProviderSettings provider={current.id} manageChannels={manageChannels} />
    </SettingsColumns>;
}

export function CanvasFeatureSettings({ config, onClose }: { config: AiConfig; onClose: () => void }) {
    const [active, setActive] = useState<Feature["id"]>("channels");
    const english = useInterfaceLanguage(state => state.language === "en-US");
    const current = featureSections.find(section => section.id === active)!;
    return <SettingsColumns items={featureSections} navLabel={english ? "Canvas settings" : "画布功能分类"} current={current} select={setActive}>
        {active === "channels" && <ModelChannelDisplaySettings config={config} />}
        {active === "upscale" && <div className="account-setting-row">
            <div><h3>AI 超分</h3><p>可从图片和视频节点的菜单发起，也可从工具箱处理本地素材。</p></div>
            <Link className="ant-btn ant-btn-default" to="/tools?tool=ai-upscale" onClick={onClose}>打开超分工具</Link>
        </div>}
        {active === "cache" && <PlaybackCacheSettings />}
        {(active === "connection" || active === "canvas" || active === "interaction" || active === "node" || active === "sound") &&
            <CanvasBehaviorSettings section={active} />}
    </SettingsColumns>;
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
