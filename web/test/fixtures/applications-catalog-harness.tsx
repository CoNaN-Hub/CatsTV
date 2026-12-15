import { App, ConfigProvider, theme } from "antd";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router";
import "@/styles/globals.css";
import "@/styles/catstv-local-overrides.css";
import "@/styles/workspace-product.css";
import ToolsPage from "@/pages/tools";
import { defaultFeatureAvailability, useUserStore } from "@/stores/use-user-store";

const options = new URLSearchParams(location.search);
const dark = options.get("theme") !== "light";
document.documentElement.classList.toggle("dark", dark);
useUserStore.getState().setFeatures({ ...defaultFeatureAvailability, pluginCenterEnabled: !options.has("noPlugins") });

createRoot(document.getElementById("root")!).render(<ConfigProvider theme={{ algorithm: dark ? theme.darkAlgorithm : theme.defaultAlgorithm }}>
    <App><BrowserRouter><div className="app-user-workspace app-product-workspace" style={{ height: "100dvh" }}>
        <ToolsPage />
    </div></BrowserRouter></App>
</ConfigProvider>);
