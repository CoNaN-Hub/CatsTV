import { useQuery } from "@tanstack/react-query";
import { GenerationCostLabel } from "@/components/generation/generation-cost-badge";
import { externalProviderLabel, localCreationConnected, localCreationModels } from "@/lib/creation-channels";
import { creditEstimateParams, getNativeCreditEstimate, getLocalCreationCredits, type LocalCreationCredits, type LocalCreationKind, type LocalCreationProvider, type LocalCreationStatus } from "@/services/api/local-creation";
import type { CanvasCreationSettings, CanvasNativeCreationRun } from "@/types/canvas";
import type { NativeModelControls } from "./use-native-model-settings";

type CostRun = Pick<CanvasNativeCreationRun, "id" | "provider" | "state" | "kind">;

type Props = {
    provider: LocalCreationProvider;
    canvasId: string;
    kind: LocalCreationKind;
    settings: CanvasCreationSettings;
    control?: Pick<NativeModelControls, "current" | "error" | "loading" | "unavailable">;
    hasReference?: boolean;
    invalid?: boolean;
    run?: CostRun;
    status?: LocalCreationStatus;
    checkingChannel?: boolean;
};

function statement(bill: LocalCreationCredits) {
    const parts: string[] = [];
    if (bill.deducted != null) parts.push(`实扣 ${bill.deducted} 积分`);
    if (bill.reserved) parts.push(`预扣 ${bill.reserved} 积分`);
    if (bill.returned) parts.push(`已退 ${bill.returned} 积分`);
    return parts.join("，");
}

export function NativeRunCredits({ canvasId, id, label = "本次" }: { canvasId: string; id: string; label?: string }) {
    const query = useQuery({
        queryKey: ["local-creation-credits", canvasId, id],
        queryFn: ({ signal }) => getLocalCreationCredits(canvasId, id, signal),
        staleTime: query => query.state.data?.deducted != null ? 300_000 : 15_000,
        retry: false, refetchOnWindowFocus: false,
    });
    const value = query.data && statement(query.data);
    if (value && !query.data?.reserved) return <span>{label}{value}</span>;
    if (query.isFetching) return <span>正在核对{label}账单…</span>;
    return <span>{label}{value || (query.isError ? "账单读取失败" : "账单尚未查到")} · {" "}
        <button type="button" onClick={() => void query.refetch()}>核对账单</button>
    </span>;
}

export function useNativeEstimate({ provider, kind, settings, control, status, hasReference, invalid }: Props) {
    const params = creditEstimateParams(kind, settings, hasReference, control?.current.effort);
    const connected = localCreationConnected(status, provider, kind);
    const valid = !invalid && !control?.error && !control?.unavailable;
    const inCatalog = !!settings.model && localCreationModels(status, kind).includes(settings.model);
    const enabled = connected && valid && !control?.loading && inCatalog;
    const query = useQuery({
        queryKey: ["local-credit-estimate", provider, params],
        queryFn: ({ signal }) => getNativeCreditEstimate(provider, params, signal),
        enabled, staleTime: 60_000, retry: false,
    });
    const data = enabled && !query.isError && !query.isPlaceholderData ? query.data : undefined;
    return { connected, valid, inCatalog, data, loading: control?.loading || (enabled && query.isLoading) };
}

function NextEstimate(props: Props) {
    const { provider, kind, settings } = props;
    const { loading, data, connected, valid, inCatalog } = useNativeEstimate(props);
    if (loading) return <span>正在估算积分…</span>;
    const rate = data?.credits;
    const channel = kind === "audio" && provider === "google-flow" ? "Flow Music" : externalProviderLabel[provider];
    const verified = rate && data.checkedOn && data.sourceUrl && data.detail &&
        Number.isFinite(rate.low) && rate.low > 0 && Number.isFinite(rate.high) && rate.high >= rate.low;
    const fallback = !connected ? "尚未确认渠道连接。" : !valid ? "请先核对模型和参数。"
        : !settings.model ? "未选定可核价的模型。" : !inCatalog ? "当前渠道目录中未找到该模型。" : "未取得可核实的报价。";
    const label = verified
        ? `预计消耗 ${rate.low === rate.high ? rate.low : rate.low + "–" + rate.high} 积分`
        : "积分无法估算";
    const detail = verified ? `${data.detail} 官网核对日期 ${data.checkedOn}。`
        : `${!rate && data?.detail || fallback} 以渠道实际收费为准。`;
    return <GenerationCostLabel className="text-xs leading-[18px] underline decoration-dotted underline-offset-4"
        display={{ label, tooltip: `${channel} · ${label}。${detail}` }} />;
}

export function NativeGenerationCost(props: Props) {
    const { provider, canvasId, kind, run, status } = props;
    if (kind === "text") return null;
    const current = run?.provider === provider && run.kind === kind ? run : undefined;
    const active = current?.state === "awaiting_confirmation" || current?.state === "submitting" || current?.state === "running" || current?.state === "pending";
    const last = current?.state === "completed" || current?.state === "failed";
    const connected = localCreationConnected(status, provider, kind);
    const balance = connected && status?.credits != null ? `余额 ${status.credits} 积分` : "";
    if (active && !balance) return null;
    return <div className="text-xs leading-[18px] tabular-nums text-[color:var(--user-ink-muted,currentColor)]" data-native-cost>
        <div role="status" className="flex flex-wrap items-center gap-x-2">
            {!active && (props.checkingChannel ? <span>正在检测渠道…</span> : <NextEstimate {...props} />)}
            {balance && <span>{balance}</span>}
        </div>
        {last && current.id && canvasId && provider === "pippit" && <NativeRunCredits canvasId={canvasId} id={current.id} label="上次" />}
    </div>;
}
