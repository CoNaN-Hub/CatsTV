import { useState } from "react";
import { createRoot } from "react-dom/client";

import { AppModal } from "@/components/ui/product/app-modal";
import { CanvasWebProviderHandoff, type CanvasWebProvider } from "@/pages/canvas/canvas-web-provider-handoff";

type Operation = { type: "copy" | "open" | "text" | "files"; provider?: CanvasWebProvider; value: string | string[] };
const operations: Operation[] = [];
Object.defineProperty(window, "handoffOperations", { value: operations });
Object.defineProperty(navigator, "clipboard", { value: { writeText: async (text: string) => { operations.push({ type: "copy", value: text }); } } });
window.runtime = { BrowserOpenURL: url => { operations.push({ type: "open", value: url }); } };

function Harness() {
    const [provider, setProvider] = useState<CanvasWebProvider>("gemini-web");
    const [canvasId, setCanvasId] = useState("canvas-a");
    return <AppModal open title="外部渠道" footer={null}>
        <button type="button" onClick={() => setProvider("google-flow")}>Flow 标签页</button>
        <button type="button" onClick={() => setCanvasId("canvas-b")}>画布 B</button>
        <CanvasWebProviderHandoff provider={provider} canvasId={canvasId} canvasTitle={canvasId === "canvas-a" ? "画布甲" : "画布乙"} prompt={" 合成提示词 & 数据\n第二行 "}
            onImportFiles={async (files, source) => {
                operations.push({ type: "files", provider: source, value: await Promise.all(files.map(async file => `${file.name}/${await file.text()}`)) });
            }} onImportText={(text, source) => { operations.push({ type: "text", provider: source, value: text }); }} />
    </AppModal>;
}

createRoot(document.getElementById("root")!).render(<Harness />);
