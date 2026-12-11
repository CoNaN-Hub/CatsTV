import { useState } from "react";
import { createRoot } from "react-dom/client";

import { ToolTextureEnhance } from "@/pages/tools/tool-texture-enhance";
import type { AiToolResult } from "@/pages/tools/tools-ai-contract";

function Harness() {
    const [busy, setBusy] = useState(false);
    const [result, setResult] = useState<AiToolResult>();
    const [receipt, setReceipt] = useState("");
    return <>
        <ToolTextureEnhance source={{ kind: "image", name: "样本.png", url: "/sample.svg" }}
            previewUrl="/sample.svg" busy={busy} sourceControls={null} onChooseFile={() => {}}
            result={result} resultActions={<button type="button">下载测试结果</button>}
            run={async (action) => {
                setBusy(true);
                try {
                    const [next] = await action({ signal: new AbortController().signal, report: () => {}, trackTask: () => {} });
                    const bitmap = await createImageBitmap(next.file);
                    setReceipt(`${next.file.name} ${bitmap.width}×${bitmap.height}`);
                    bitmap.close();
                    setResult(next);
                } catch (error) {
                    setReceipt(String(error));
                } finally {
                    setBusy(false);
                }
            }} />
        <output aria-label="测试结果">{receipt}</output>
    </>;
}

createRoot(document.getElementById("root")!).render(<Harness />);
