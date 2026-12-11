import { Button } from "antd";
import { useLocalCreationStatus } from "@/hooks/use-local-creation-status";
import type { CanvasProviderSection } from "@/lib/creation-channels";
import { usdBalance, useCanvasProviderDisplay } from "@/stores/use-canvas-provider-display";

export function CanvasProviderBalances({ onOpen }: { onOpen: (provider: CanvasProviderSection) => void }) {
    const dreaminaVisible = useCanvasProviderDisplay(state => state.dreaminaVisible);
    const openAIVisible = useCanvasProviderDisplay(state => state.openAIVisible);
    const openAIBalance = useCanvasProviderDisplay(state => state.openAIBalance);
    const query = useLocalCreationStatus("dreamina", dreaminaVisible);
    const credits = query.data?.credits;
    return <>
        {dreaminaVisible && <Button type="text" size="small" aria-label="即梦积分" title="点击刷新即梦积分"
            loading={query.isFetching} onClick={() => {
                if (!query.data?.connected) onOpen("dreamina");
                else void query.refetch();
            }}>即梦 {credits === undefined ? "—" : credits.toLocaleString("zh-CN")}</Button>}
        {openAIVisible && <Button type="text" size="small" aria-label="OpenAI API 余额"
            title={openAIBalance ? "最近手动记录的 API 余额" : "打开 OpenAI 账单设置"}
            onClick={() => onOpen("openai")}>OpenAI {openAIBalance ? usdBalance.format(openAIBalance.amount) : "—"}</Button>}
    </>;
}
