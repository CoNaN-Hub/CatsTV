import { useState } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { QueryClientProvider } from "@tanstack/react-query";

import { appQueryClient } from "@/lib/query-client";
import { defaultModelCapabilityConfig } from "@/lib/model-capabilities";
import { setActiveUserScope } from "@/lib/user-scope";
import { ToolImageAi } from "@/pages/tools/tool-image-ai";
import { CanvasImageMaskEditor } from "@/components/canvas/canvas-node-mask-edit-dialog";
import type { AiToolControlsProps, ToolSource } from "@/pages/tools/tools-ai-contract";
import { useAssetStore } from "@/stores/use-asset-store";
import { createModelChannel, encodeChannelModel, useConfigStore } from "@/stores/use-config-store";

const source: ToolSource = { kind: "image", name: "原图.png", url: "/api/resources/original/file", resourceId: "original" };
const interfaceType = "openai-image";
const capabilityConfig = defaultModelCapabilityConfig(interfaceType, "fixture-model");
capabilityConfig.image!.references.maxImages = 4;
const channel = createModelChannel({
    id: "tool-image-test", scope: "system", interfaceType, models: ["fixture-model"], apiKey: "test-key",
    modelProfiles: [{ model: "fixture-model", protocol: interfaceType, capability: "image", capabilityConfig, imageCapabilitiesVersion: "test-v1" }],
});
const model = encodeChannelModel(channel.id, "fixture-model");
const params = new URLSearchParams(location.search);
setActiveUserScope("tools-image-editor-test");
useConfigStore.setState(({ config }) => ({ config: { ...config, model, imageModel: model, channels: params.has("offline") ? [] : [channel] } }));
useAssetStore.setState({
    assets: [{
        id: "library-ref", kind: "image", category: "material", title: "素材库样图", tags: [],
        data: { storageKey: "resource:library-ref", dataUrl: "/api/resources/library-ref/file", width: 1, height: 1, bytes: 68, mimeType: "image/png" },
        coverUrl: "/api/resources/library-ref/file", createdAt: "2026-12-10T00:00:00Z", updatedAt: "2026-12-10T00:00:00Z",
    }],
});

function Harness() {
    const [input, setInput] = useState<ToolSource | undefined>(source);
    const [busy, setBusy] = useState(false);
    const [status, setStatus] = useState("");
    if (params.has("canvas")) return <div data-canvas-viewport="" style={{ marginLeft: 320, width: 720, height: 680, overflow: "hidden" }}>
        <div style={{ position: "relative", marginTop: 100, width: 512, height: 288, transform: "scale(0.35)", transformOrigin: "top left" }}>
        <CanvasImageMaskEditor config={useConfigStore.getState().config} imageDimensions={{ width: 512, height: 288 }}
            scale={0.35} onCancel={() => {}} onConfirm={({ prompt, maskDataUrl, generationConfig }) => {
                document.querySelector("output")!.dataset.mask = maskDataUrl;
                setStatus([generationConfig?.imageModel, prompt, maskDataUrl.split(",")[0]].join(" "));
            }} />
        </div>
        <output>{status}</output>
    </div>;
    const run: AiToolControlsProps["run"] = (action) => {
        setBusy(true);
        void action({ signal: new AbortController().signal, report: setStatus, trackTask: () => {} })
            .then(([result]) => setStatus(result?.resourceId || result?.file?.name || "未返回结果"))
            .catch((error) => setStatus(error.message))
            .finally(() => setBusy(false));
    };
    return <>
        <ToolImageAi masked={params.has("mask")} product={params.has("product")} source={input} previewUrl={input?.url || ""} busy={busy} run={run}
            onClearSource={() => setInput(undefined)}
            sourceControls={<button type="button" onClick={() => setInput(source)}>恢复原图</button>} />
        <output>{status}</output>
    </>;
}

createRoot(document.getElementById("root")!).render(
    <QueryClientProvider client={appQueryClient}><MemoryRouter><Harness /></MemoryRouter></QueryClientProvider>,
);
