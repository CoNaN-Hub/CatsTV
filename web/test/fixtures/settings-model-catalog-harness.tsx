import { App } from "antd";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { useState } from "react";
import { BrowserRouter } from "react-router";

import { CanvasAssistantModelPicker } from "@/pages/canvas/canvas-assistant-model-picker";
import { ModelChannelDisplaySettings } from "@/pages/settings/model-channel-display-settings";
import { modelCatalogs, SettingsModelCatalog } from "@/pages/settings/settings-model-catalog";
import { hydrateModelConfig } from "@/services/model-config-repository";
import { normalizeConfigSnapshot, useConfigStore } from "@/stores/use-config-store";

function Harness() {
    const config = useConfigStore(state => state.config);
    const [section, setSection] = useState<"text" | "3d">("text");
    const [selected, setSelected] = useState("");
    if (new URLSearchParams(location.search).has("visibility")) {
        return <App><BrowserRouter>
            <ModelChannelDisplaySettings config={config} />
            <CanvasAssistantModelPicker busy={false} />
        </BrowserRouter></App>;
    }
    return <App>
        <button type="button" onClick={() => setSection("3d")}>3D</button>
        <SettingsModelCatalog key={section} section={section} config={config} models={modelCatalogs(config)[section]}
            onManage={(channel, model) => setSelected([channel, model].filter(Boolean).join("/"))} />
        <output aria-label="选中的配置">{selected}</output>
    </App>;
}

void hydrateModelConfig().then(({ config }) => {
    useConfigStore.getState().replaceConfig(normalizeConfigSnapshot({ config }).config);
    createRoot(document.getElementById("root")!).render(<QueryClientProvider client={new QueryClient()}><Harness /></QueryClientProvider>);
});
