import { ConfigProvider } from "antd";
import { useState } from "react";
import { createRoot } from "react-dom/client";

import { ToolFileConversion } from "../../src/pages/tools/tool-file-conversion";

function Harness() {
    const [busy, setBusy] = useState(false);
    const [failure, setFailure] = useState("");
    return <ConfigProvider>
        <ToolFileConversion previewUrl="" busy={busy} sourceControls={null}
            onChooseFile={() => {}} run={(action) => {
                setBusy(true);
                void action({
                    signal: new AbortController().signal,
                    report: () => {},
                    trackTask: () => {},
                }).catch((error: Error) => setFailure(error.message)).finally(() => setBusy(false));
            }} />
        {failure ? <p role="alert">{failure}</p> : null}
    </ConfigProvider>;
}

createRoot(document.getElementById("root")!).render(<Harness />);
