import { useQuery } from "@tanstack/react-query";
import { getModelOptions } from "@/services/api/local-creation";
import type { CanvasCreationSettings } from "@/types/canvas";

type Props = {
    kind: "image" | "video";
    settings: CanvasCreationSettings;
    onChange: (settings: CanvasCreationSettings) => void;
};

function resolutions(kind: Props["kind"], model = "") {
    if (kind === "video") {
        if (model === "seedance2.5") return ["480p", "720p", "1080p"];
        if (model === "seedance2.0_vip") return ["720p", "1080p", "4k"];
        return ["720p"];
    }
    if (model === "3.0" || model === "3.1") return ["1k", "2k"];
    if (model.toLowerCase() === "5.0pro") return ["1.5k", "2k", "4k"];
    return ["2k", "4k"];
}

export function dreaminaGenerationFields(kind: Props["kind"], model = "") {
    return {
        ratios: kind === "image" ? ["1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3", "21:9"] : ["1:1", "16:9", "9:16", "4:3", "3:4", "21:9"],
        sizes: resolutions(kind, model),
        maximum: model === "seedance2.5" ? 30 : 15,
    };
}

export function CanvasDreaminaGenerationOptions({ kind, settings, onChange }: Props) {
    const model = settings.model || "";
    const query = useQuery({
        queryKey: ["model-options", "dreamina", kind, model], staleTime: 300_000, retry: 1,
        queryFn: ({ signal }) => getModelOptions("dreamina", kind, model, signal),
    });
    const preset = dreaminaGenerationFields(kind, model);
    const ratios = query.data?.ratios?.length ? query.data.ratios : preset.ratios;
    const sizes = query.data?.resolutions?.length ? query.data.resolutions : preset.sizes;
    const durations = query.data?.durations?.length ? query.data.durations :
        Array.from({ length: preset.maximum - 3 }, (_, index) => index + 4);
    return <>
        <label>画幅<select aria-label="即梦画幅" value={settings.ratio || ""} onChange={event => onChange({ ...settings, ratio: event.target.value || undefined })}>
            <option value="">渠道默认</option>{ratios.map(value => <option key={value}>{value}</option>)}
        </select></label>
        <label>分辨率<select aria-label="即梦分辨率" value={sizes.includes(settings.resolution || "") ? settings.resolution : ""}
            onChange={event => onChange({ ...settings, resolution: event.target.value || undefined })}>
            <option value="">渠道默认</option>{sizes.map(value => <option key={value}>{value}</option>)}
        </select></label>
        {kind === "video" && <label>时长<select aria-label="即梦视频时长" value={settings.durationSeconds || ""}
            onChange={event => onChange({ ...settings, durationSeconds: Number(event.target.value) || undefined })}>
            <option value="">渠道默认</option>{durations.map(seconds =>
                <option value={seconds} key={seconds}>{seconds} 秒</option>)}
        </select></label>}
        {!query.isFetching && (!query.data?.ratios?.length || !query.data.resolutions?.length || (kind === "video" && !query.data.durations?.length)) &&
            <p className="canvas-native-settings-note">即梦 CLI 未返回的规格使用预设。<button type="button" onClick={() => void query.refetch()}>重新读取</button></p>}
    </>;
}
