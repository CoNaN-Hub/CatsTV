import { useState } from "react";
import { createRoot } from "react-dom/client";

import { ToolVideoFrames } from "../../src/pages/tools/tool-video-frames";
import { runMediaTool } from "../../src/pages/tools/tools-media";

const videoUrl = location.origin + "/fixture.webm";

function Harness() {
    const [busy, setBusy] = useState(false);
    const [frames, setFrames] = useState<Array<{ name: string; url: string }>>([]);
    const [error, setError] = useState("");
    return <>
        <ToolVideoFrames previewUrl={videoUrl} sourceName="测试视频" previewError="" busy={busy} sourceControls={null} onDropFile={() => {}}
            onCapture={(frameTimesMs, durationMs) => {
                setBusy(true);
                void runMediaTool("video-frame", { kind: "video", name: "镜头", url: videoUrl, durationMs }, {
                    crop: { x: 0, y: 0, width: 1, height: 1 },
                    longEdge: 1920,
                    rows: 2,
                    columns: 2,
                    seconds: 0,
                    frameTimesMs,
                }).then((results) => setFrames(results.map(({ file }) => ({ name: file.name, url: URL.createObjectURL(file) }))))
                    .catch((failure: Error) => setError(failure.message)).finally(() => setBusy(false));
            }} />
        {error ? <p role="alert">{error}</p> : null}
        {frames.map(({ name, url }) => <img key={name} alt={name} src={url} />)}
    </>;
}

createRoot(document.getElementById("root")!).render(<Harness />);
