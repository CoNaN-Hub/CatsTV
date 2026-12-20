import { PRODUCT_NAME } from "@/lib/product-brand";
import libtvIcon from "@/assets/provider-icons/libtv.png";
import flowIcon from "@/assets/provider-icons/google-flow.png";
import type { LocalCreationKind, LocalCreationProvider, LocalCreationStatus, LocalCreationStatusProvider } from "@/services/api/local-creation";
import type { CanvasCreationSettings } from "@/types/canvas";

export const webCreationProviders = {
    "gemini-web": { name: "Gemini 网页", url: "https://gemini.google.com/" },
    "google-flow": { name: "Google Flow", url: "https://flow.google.com/" },
} as const;

export type CanvasWebProvider = keyof typeof webCreationProviders;
export type ExternalCreationProvider = LocalCreationProvider | CanvasWebProvider;
export type CanvasProviderSection = ExternalCreationProvider | "openai" | "antigravity";

export const externalProviderLabel: Record<ExternalCreationProvider, string> = {
    antigravity: "Antigravity", codex: "Codex", dreamina: "即梦 CLI", pippit: "小云雀 CLI", lovart: "Lovart", libtv: "LibTV", "gemini-web": "Gemini 网页", "google-flow": "Google Flow",
};

export const localCreationChannelId = (provider: LocalCreationProvider) => `local-${provider}`;
export const geminiFlowShotExplorer = "gemini-flow-shot-explorer";

export function flowTemplateProjectUrl(settings?: CanvasCreationSettings) {
    const url = settings?.model === geminiFlowShotExplorer && settings.flowProjectUrl;
    return url && /^https:\/\/(?:flow\.google\.com\/project|labs\.google\/fx\/(?:[^/]+\/)?tools\/flow\/project)\/[a-z\d_-]+\/?(?:[?#].*)?$/i.test(url) ? url : undefined;
}

export const localCreationProvidersByKind: Record<LocalCreationKind, readonly LocalCreationProvider[]> = {
    text: ["antigravity", "codex", "gemini-web"],
    image: ["codex", "dreamina", "libtv", "lovart", "pippit", "gemini-web", "google-flow"],
    video: ["dreamina", "libtv", "lovart", "pippit", "gemini-web", "google-flow"],
    audio: ["libtv", "google-flow"],
};

export function localCreationModels(status: LocalCreationStatus | undefined, kind: LocalCreationKind) {
    if (kind === "text") return status?.models ?? [];
    if (kind === "image") return status?.imageModels ?? [];
    if (kind === "video") return status?.videoModels ?? [];
    return status?.audioModels ?? [];
}

export function localCreationConnected(status: LocalCreationStatus | undefined, provider: LocalCreationProvider, kind: LocalCreationKind) {
    return Boolean(kind === "audio" && (provider === "google-flow" || provider === "libtv") ? status?.audioConnected : status?.connected);
}

// A local CLI can enumerate a public catalog before an account is authorized.
export function disconnectedCatalogDetail(provider: LocalCreationProvider, status?: LocalCreationStatus) {
    const reason = status?.connected ? "该类型的生成服务尚未连接。" : status?.detail || "请在渠道设置中检查登录和授权。";
    return `${externalProviderLabel[provider]} 未连接，已识别的模型暂不可用。${reason}`;
}

export function browserCreationCatalogDetail(provider: CanvasWebProvider, kind: LocalCreationKind, status?: LocalCreationStatus) {
    if (!status) return "正在检测浏览器桥接…";
    if (status.browserUpgradeRequired) return status.detail;
    if (localCreationConnected(status, provider, kind)) {
        return "已连接，正在读取当前 Google 标签中的模型。";
    }
    if (provider === "google-flow" && kind === "audio") {
        return `请在 ${PRODUCT_NAME} 浏览器扩展中允许自动打开 Flow Music，并在 Chrome 登录。`;
    }
    return status.detail || "请打开并绑定已登录的浏览器标签。";
}

export function localCreationModelLabel(model: string, status?: LocalCreationStatus) {
    if (model === "@default") return "网页当前模型";
    if (model === geminiFlowShotExplorer) return "Google Flow 模板 · 镜头探索";
    const name = status?.modelNames?.[model];
    if (name) return name;
    if (model === "web-default") return "网页当前模型";
    if (model === "image_gen") return "Codex 生图（image_gen）";
    // Old tasks can predate saved display names. Only format plain, versioned
    // labels, leaving paths, user-defined IDs and the actual request untouched.
    if (/^[A-Z][a-zA-Z]+_\d+(?:\.\d+)+(?:_[a-z]+)*$/.test(model)) {
        return model.replace(/_(.)/g, (_, first: string) => " " + first.toUpperCase());
    }
    return model;
}

export const isLocalMediaCLI = (provider: LocalCreationProvider) => provider === "pippit" || provider === "dreamina" || provider === "lovart" || provider === "libtv";

export function canvasProviderSection(value: string | null): CanvasProviderSection | undefined {
    if (value && Object.hasOwn(externalProviderLabel, value)) return value as ExternalCreationProvider;
    if (value === "openai") return value;
}

export const openAIBillingURL = "https://platform.openai.com/settings/organization/billing/overview";

// The Flow and LibTV marks are their official application icons, packaged for offline previews.
export const localCreationProviderIcon: Record<LocalCreationStatusProvider, string> = {
    codex: "Codex",
    antigravity: "Antigravity",
    dreamina: "Jimeng",
    pippit: "Pippit",
    lovart: "Lovart",
    libtv: libtvIcon,
    "gemini-web": "Gemini",
    "google-flow": flowIcon,
};

// Configured icons take precedence. This fills in labels from catalogs that only return model IDs.
const modelBrands: Array<[RegExp, string]> = [
    [/^(gemini|imagen|veo|lyria|nano[- ]banana)(?:[\s./_-]|$)/i, "Gemini"],
    [/^(gpt|dall[- ]?e|sora|o[134])(?:[\s./_-]|$)/i, "OpenAI"],
    [/^(seedream|seedance|jimeng|doubao)(?:[\s./_-]|$)/i, "Jimeng"],
    [/^(hunyuan|hy-image)(?:[\s./_-]|$)/i, "Hunyuan"],
    [/^midjourney(?:[\s./_-]|$)/i, "Midjourney"],
    [/^(claude|anthropic)(?:[\s./_-]|$)/i, "Claude"],
    [/^deepseek(?:[\s./_-]|$)/i, "DeepSeek"],
    [/^grok(?:[\s./_-]|$)/i, "Grok"],
    [/^(qwen|qwenimage|wan)(?:[\s./_-]|$)/i, "Qwen"],
    [/^(kimi|moonshot)(?:[\s./_-]|$)/i, "Kimi"],
    [/^(glm|cogview|cogvideox)(?:[\s./_-]|$)/i, "Zhipu"],
    [/^(minimax|hailuo)(?:[\s./_-]|$)/i, "Minimax"],
    [/^kling(?:[\s./_-]|$)/i, "Kling"],
    [/^(flux|bfl)(?:[\s./_-]|$)/i, "Flux"],
    [/^luma(?:[\s./_-]|$)/i, "Luma"],
    [/^ideogram(?:[\s./_-]|$)/i, "Ideogram"],
    [/^vidu(?:[\s./_-]|$)/i, "Vidu"],
    [/^elevenlabs(?:[\s./_-]|$)/i, "ElevenLabs"],
    [/^suno(?:[\s./_-]|$)/i, "Suno"],
];

export function creationModelBrand(model: string) {
    for (const part of model.split("/").reverse()) {
        const brand = modelBrands.find(([pattern]) => pattern.test(part));
        if (brand) return brand[1];
    }
}

export function conversationMediaModels(provider: LocalCreationProvider, kind: Exclude<LocalCreationKind, "text">, status: LocalCreationStatus, current?: string): (string | undefined)[] {
    // The shot explorer needs a specific image node. A conversation preference has no bound source.
    const models = [...new Set(localCreationModels(status, kind).filter(model => model && model !== geminiFlowShotExplorer))];
    if (provider !== "google-flow" && provider !== "gemini-web") return models;
    // A catalog refresh must not invalidate a saved choice to use the active browser model.
    if (current === "@default") return [undefined, ...models];
    if (models.length) return models;
    // Match the node picker for old bridges and for Flow Music before its first catalog sync.
    if ((provider === "google-flow" && kind === "audio") ||
        (!status.catalogReady && (status.automaticTabs || provider === "gemini-web" || !status.flowSettings))) return [undefined];
    return [];
}
