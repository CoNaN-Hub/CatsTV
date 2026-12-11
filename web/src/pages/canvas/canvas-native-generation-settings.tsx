import { Popover } from "antd";
import { Settings2 } from "lucide-react";

import type { LocalCreationKind, LocalCreationProvider } from "@/services/api/local-creation";
import type { CanvasCreationSettings, CanvasNodeMetadata } from "@/types/canvas";
import { CanvasDreaminaGenerationOptions, dreaminaGenerationFields } from "./canvas-dreamina-generation-options";

const imageRatios = ["1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3", "21:9"];
const videoRatios = ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"];
const imageResolutions = ["1K", "2K", "4K"];
const videoResolutions = ["360p", "480p", "720p", "1080p", "4K"];

function mediaFields(provider: LocalCreationProvider, kind: LocalCreationKind) {
    const image = kind === "image";
    if (provider === "gemini-web" || (kind !== "image" && kind !== "video")) return undefined;
    if (provider === "google-flow") {
        return image
            ? { ratios: imageRatios, resolutions: imageResolutions, duration: false }
            : { ratios: videoRatios.slice(0, 2), resolutions: videoResolutions, duration: true };
    }
    return {
        ratios: image ? imageRatios : videoRatios,
        resolutions: image ? imageResolutions : videoResolutions,
        duration: !image,
    };
}

export function settingsForNativeModel(provider: LocalCreationProvider, kind: LocalCreationKind, model: string | undefined,
    previous: CanvasCreationSettings, metadata?: CanvasNodeMetadata, supportsVoice = false): CanvasCreationSettings {
    if (model && previous.model === model) return previous;
    if (provider === "libtv" && kind === "audio") return { model, voice: supportsVoice ? previous.voice : undefined };
    const fields = mediaFields(provider, kind);
    if (!fields) return { model };
    const dreamina = provider === "dreamina" && (kind === "image" || kind === "video") ? dreaminaGenerationFields(kind, model) : undefined;
    const size = metadata?.size ?? "";
    const firstExplicitRatio = previous.ratio ?? size.match(/\d{1,2}:\d{1,2}/)?.[0];
    const firstExplicitResolution = previous.resolution ?? (kind === "video" ? metadata?.vquality : size.match(/\d{1,2}K\b/i)?.[0]);
    const ratio = (dreamina?.ratios ?? fields.ratios).find(value => value === firstExplicitRatio);
    const resolution = (dreamina?.sizes ?? fields.resolutions).find(value => value.toLowerCase() === firstExplicitResolution?.toLowerCase());
    const duration = previous.durationSeconds ?? Number(metadata?.seconds);
    return {
        model, ratio, resolution,
        durationSeconds: fields.duration && Number.isInteger(duration) && duration >= (dreamina ? 4 : 1) &&
            duration <= (dreamina?.maximum ?? 60) ? duration : undefined,
        thinking: provider === "google-flow" && kind === "image" ? previous.thinking : undefined,
    };
}

type Props = {
    provider: LocalCreationProvider;
    kind: LocalCreationKind;
    settings: CanvasCreationSettings;
    allowVoice: boolean;
    onChange: (settings: CanvasCreationSettings) => void;
};

export function CanvasNativeGenerationSettings({ provider, kind, settings, allowVoice, onChange }: Props) {
    if (kind === "text") return null;
    const fields = mediaFields(provider, kind);
    const flowImage = provider === "google-flow" && kind === "image";
    const summary = [
        settings.ratio, settings.resolution?.toUpperCase(), settings.durationSeconds ? `${settings.durationSeconds} 秒` : undefined,
        settings.thinking ? ({ low: "低", medium: "中", high: "高" } as Record<string, string>)[settings.thinking] : undefined,
        allowVoice && settings.voice ? "已指定音色" : undefined,
    ].filter(Boolean).join(" · ") || "渠道默认";
    const select = (label: string, key: "ratio" | "resolution" | "thinking", values: string[], labels?: string[]) =>
        <label>{label}<select aria-label={label} value={settings[key] ?? ""}
            onChange={event => onChange({ ...settings, [key]: event.target.value || undefined })}>
            <option value="">渠道默认</option>
            {settings[key] && !values.includes(settings[key]) && <option value={settings[key]}>{settings[key]}</option>}
            {values.map((value, index) => <option key={value} value={value}>{labels?.[index] ?? value}</option>)}
        </select></label>;
    const controls = provider === "dreamina" && (kind === "image" || kind === "video") ? (
        <CanvasDreaminaGenerationOptions kind={kind} settings={settings} onChange={onChange} />
    ) : fields ? <>
        {select("画幅", "ratio", fields.ratios)}
        {select("分辨率", "resolution", fields.resolutions)}
        {fields.duration && <label>时长（秒）<input type="number" aria-label="时长（秒）" min={1} max={60} step={1}
            placeholder="渠道默认" value={settings.durationSeconds ?? ""} onChange={event => {
                const seconds = event.target.valueAsNumber;
                if (!event.target.value || Number.isInteger(seconds) && seconds >= 1 && seconds <= 60) {
                    onChange({ ...settings, durationSeconds: seconds || undefined });
                }
            }} /></label>}
        {flowImage && select("思考等级", "thinking", ["low", "medium", "high"], ["低", "中", "高"])}
        {(provider === "lovart" || provider === "libtv" || provider === "google-flow") &&
            <p className="canvas-native-settings-note">可用规格随模型变化，由渠道校验。</p>}
    </> : allowVoice ? (
        <label>音色 ID<input aria-label="LibTV 音色 ID" maxLength={128} value={settings.voice ?? ""}
            onChange={event => onChange({ ...settings, voice: event.target.value })} /></label>
    ) : <p className="canvas-native-settings-note">{kind === "audio"
        ? "音频规格由当前模型决定。"
        : "Gemini 网页当前模型决定生成规格。可以在提示词中描述画面比例。"}</p>;

    return <Popover trigger="click" placement="topRight" destroyOnHidden
        content={<div className="canvas-native-node-selectors" data-canvas-no-zoom onPointerDown={event => event.stopPropagation()}>{controls}</div>}>
        <button type="button" aria-label={`高级设置：${summary}`} title={`高级设置 · ${summary}`}
            className="canvas-node-composer-settings-trigger canvas-node-composer-model-parameters">
            <Settings2 size={14} aria-hidden /><span className="truncate">{summary}</span>
        </button>
    </Popover>;
}
