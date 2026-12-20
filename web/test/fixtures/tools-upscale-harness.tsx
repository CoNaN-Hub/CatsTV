import { useState } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { setActiveUserScope } from "@/lib/user-scope";
import { ToolUpscaleAi } from "@/pages/tools/tool-upscale-ai";
import type { AiToolControlsProps, ToolSource } from "@/pages/tools/tools-ai-contract";
import { createModelChannel, useConfigStore } from "@/stores/use-config-store";

const source: ToolSource = { kind: "video", name: "参考视频", url: "/api/resources/owned-source/file", resourceId: "owned-source" };
setActiveUserScope("tools-upscale-test");
useConfigStore.setState(state => ({ config: { ...state.config, channels: [createModelChannel({ id: "catstv", pinned: true, enabled: true, credentialRef: "catstv", baseUrl: "https://beeftv.app", models: [] })] } }));

function Harness() {
    const [busy, setBusy] = useState(false);
    const [status, setStatus] = useState("");
    const run: AiToolControlsProps["run"] = action => {
        setBusy(true);
        const controller = new AbortController();
        void action({ signal: controller.signal, report: setStatus, trackTask: () => {} }).then(results => {
            setStatus(results[0]?.resourceId || "未返回结果");
        }).catch(error => { setStatus(error.message); }).finally(() => { setBusy(false); });
    };
    return <>
        <ToolUpscaleAi source={source} previewUrl={source.url} originCanvasId="original-canvas" sourceNodeId="original-node" busy={busy} run={run} />
        <output>{status}</output>
    </>;
}

createRoot(document.getElementById("root")!).render(<MemoryRouter><Harness /></MemoryRouter>);
