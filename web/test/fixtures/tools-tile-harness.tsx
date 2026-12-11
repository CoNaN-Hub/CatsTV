import { useState } from "react";
import { createRoot } from "react-dom/client";

import { ToolImageTile } from "@/pages/tools/tool-image-tile";
import type { AiToolControlsProps, ToolSource } from "@/pages/tools/tools-ai-contract";

function Harness() {
    const [source, setSource] = useState<ToolSource>();
    const [result, setResult] = useState("");
    const [error, setError] = useState("");
    const load = () => setSource({ url: "/sample.svg", name: "双色纹理.svg", kind: "image" });
    const run: AiToolControlsProps["run"] = (action) => {
        void action({ signal: new AbortController().signal, report: () => {}, trackTask: () => {} })
            .then(([item]) => setResult(URL.createObjectURL(item.file)))
            .catch((cause: unknown) => setError(String(cause)));
    };

    return <>
        <ToolImageTile source={source} previewUrl={source?.url ?? ""} busy={false}
            sourceControls={<div>
                <button type="button" onClick={load}>上载样图</button>
                <button type="button" onClick={() => setSource({ url: "/sample2.svg", name: "绿色纹理.svg", kind: "image" })}>换另一张样图</button>
            </div>} onChooseFile={load} run={run} />
        {result ? <img src={result} alt="导出结果" /> : null}
        {error ? <p role="alert">{error}</p> : null}
    </>;
}

createRoot(document.getElementById("root")!).render(<Harness />);
