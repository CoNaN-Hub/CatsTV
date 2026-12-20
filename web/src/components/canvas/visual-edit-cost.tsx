import { useQuery } from "@tanstack/react-query";
import type { EditRoute } from "@/lib/canvas/image-edit";
import { creditEstimateParams, getNativeCreditEstimate } from "@/services/api/local-creation";
import type { ToolChannelModel } from "@/services/tool-generation/tool-channels";

// Reference billing differs from text-to-video. Only the verified paired-frame
// path may ask for that tariff. No prompt, image ID or account data is sent.
export function MotionCost({ model, route }: { model: ToolChannelModel; route: EditRoute }) {
    const image = route.motionKind === "image";
    const params = creditEstimateParams(image ? "image" : "video", {
        model: model.rawModel, ratio: route.ratio, resolution: route.resolution, durationSeconds: route.duration,
    }, true, route.effort) + (image ? "" : "&loopFrames=true");
    const quote = useQuery({
        queryKey: ["local-credit-estimate", model.provider, params],
        queryFn: ({ signal }) => getNativeCreditEstimate(model.provider, params, signal),
        staleTime: 60_000, retry: false,
    });
    const data = !quote.isError && !quote.isPlaceholderData ? quote.data : undefined;
    const rate = data?.credits;
    const verified = rate && data.checkedOn && data.sourceUrl && data.detail &&
        Number.isFinite(rate.low) && rate.low > 0 && Number.isFinite(rate.high) && rate.high >= rate.low;
    const label = verified ? "预计消耗 " + (rate.low === rate.high ? rate.low : rate.low + "–" + rate.high) + " 积分"
        : quote.isLoading ? "正在估算积分…" : "积分无法估算";
    return <small role="status" title={data?.detail}>
        将原图交给所选渠道处理一次。{label}{verified ? "（会员参考价，" + data.checkedOn + " 核对）" : "，以渠道报价为准。"}
    </small>;
}
