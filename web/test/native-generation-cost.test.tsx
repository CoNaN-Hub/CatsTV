import { expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { NativeGenerationCost } from "@/pages/canvas/native-generation-cost";
import { creditEstimateParams } from "@/services/api/local-creation";
import type { CanvasNativeCreationRun } from "@/types/canvas";

const video: CanvasNativeCreationRun = {
    id: "first-job", state: "completed", provider: "pippit", kind: "video",
    model: "seedance", durationSeconds: 30, sourceMedia: "shot",
};

function render(run?: CanvasNativeCreationRun, bill?: object, credits: number | undefined = 0, provider = video.provider) {
    const client = new QueryClient();
    if (bill) client.setQueryData(["local-creation-credits", "current", video.id], bill);
    const result = renderToStaticMarkup(<QueryClientProvider client={client}>
        <NativeGenerationCost provider={provider} canvasId="current" kind="video" settings={{ durationSeconds: 10 }}
            run={run} status={{ available: true, connected: true, credits, detail: "" }} />
    </QueryClientProvider>);
    client.clear();
    return result;
}

test("提交之前说明无报价的渠道，并保留零余额", () => {
    const html = render();
    expect(html).toContain("无法估算");
    expect(html).toContain("小云雀");
    expect(html).toContain("余额 0 积分");
    expect(html).not.toContain("实扣");
});

test("历史实扣与当前设置分开，切换任务、渠道不会串用旧账单", () => {
    const bill = { deducted: 450 };
    const current = render(video, bill, 812);
    expect(current).toContain("上次实扣 450 积分");
    expect(current).toContain("余额 812 积分");
    expect(current).toContain("无法估算");
    expect(render({ ...video, id: "second-job" }, bill)).not.toContain("450");
    expect(render(video, bill, 10, "lovart")).not.toContain("450");
    expect(render(video, { deducted: 0 })).toContain("上次实扣 0 积分");
});

test("尚未结算、预扣和渠道待确认均不冒充实扣", () => {
    expect(render(video, {})).not.toContain("实扣 0");
    expect(render(video, { reserved: 4 })).toContain("预扣 4 积分");
    const lovart = render({ ...video, provider: "lovart", state: "awaiting_confirmation", confirmationCredits: 12 }, {}, 100, "lovart");
    expect(lovart).not.toContain("无法估算");
    expect(lovart).not.toContain("实扣");
});

test("网页接入未取到单价时同样明示无法估算，生成中不挂下一次的预估", () => {
    for (const provider of ["google-flow", "gemini-web"] as const) {
        expect(render(undefined, undefined, 10, provider)).toContain("无法估算");
        expect(render({ ...video, provider, state: "running" }, undefined, 10, provider)).not.toContain("无法估算");
    }
});

test("本机估算只携带公开计费选项，参考素材和扩展参数只传存在标志", () => {
    const params = new URLSearchParams(creditEstimateParams("image", {
        model: "图片模型 2.5 Pro", ratio: "16:9", resolution: "2K", voice: "private-voice",
        modelParams: { seed: "872346", custom: "private-string" }, firstFrame: { jobId: "internal", resourceId: "private-file" },
        flowProjectUrl: "https://example.test/secret", referenceNodeId: "internal-node", referenceResourceId: "internal-file",
    }, false, "low"));
    expect(Object.fromEntries(params)).toEqual({ kind: "image", model: "图片模型 2.5 Pro", ratio: "16:9", resolution: "2K",
        effort: "low", durationSeconds: "0", hasReference: "true", otherOptions: "true" });
});

test("模型已离开目录、来源缺失或异常数字时，即使缓存存在也不显示价格", () => {
    const settings = { model: "Seedance_2.5", resolution: "720p", durationSeconds: 10 };
    const verified = { credits: { low: 200, high: 260 }, detail: "测试报价", checkedOn: "2026-12-18", sourceUrl: "https://www.xiaoyunque.com/home" };
    const display = (models: string[], quote = verified) => {
        const client = new QueryClient();
        client.setQueryData(["local-credit-estimate", "pippit", creditEstimateParams("video", settings)], quote);
        const result = renderToStaticMarkup(<QueryClientProvider client={client}>
            <NativeGenerationCost provider="pippit" canvasId="current" kind="video" settings={settings}
                status={{ available: true, connected: true, catalogReady: true, videoModels: models, detail: "" }} />
        </QueryClientProvider>);
        client.clear();
        return result;
    };
    const models = [settings.model];
    expect(display(models)).toContain("预计消耗 200–260 积分");
    expect(display([])).toContain("无法估算");
    expect(display(["another-model"])).toContain("无法估算");
    expect(display(models, { ...verified, sourceUrl: "" })).toContain("无法估算");
    expect(display(models, { ...verified, credits: { low: 260, high: 200 } })).toContain("无法估算");
    expect(display(models, { ...verified, credits: { low: 0, high: 0 } })).toContain("无法估算");
});
