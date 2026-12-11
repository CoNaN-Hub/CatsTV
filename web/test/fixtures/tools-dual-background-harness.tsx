import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { createRoot } from "react-dom/client";

import { ToolDualBackground } from "@/pages/tools/tool-dual-background";
import type { AiToolControlsProps, AiToolResult } from "@/pages/tools/tools-ai-contract";

function Harness() {
    const [busy, setBusy] = useState(false);
    const [result, setResult] = useState<AiToolResult>();
    const [error, setError] = useState("");
    const request = useRef<AbortController | null>(null);
    const run: AiToolControlsProps["run"] = (action) => {
        const controller = new AbortController();
        request.current = controller;
        setBusy(true);
        setError("");
        void action({ signal: controller.signal, report: () => {}, trackTask: () => {} })
            .then(([item]) => setResult(item))
            .catch((error: unknown) => {
                if (!controller.signal.aborted) setError(String(error));
            }).finally(() => setBusy(false));
    };
    return <>
        <ToolDualBackground previewUrl="" busy={busy} result={result} onClearResult={() => setResult(undefined)}
            onCancelProcessing={() => request.current?.abort()} resultActions={result ? <button>发送到画布</button> : undefined} run={run} />
        {error ? <p role="alert">{error}</p> : null}
    </>;
}

createRoot(document.getElementById("root")!).render(<QueryClientProvider client={new QueryClient()}><Harness /></QueryClientProvider>);
