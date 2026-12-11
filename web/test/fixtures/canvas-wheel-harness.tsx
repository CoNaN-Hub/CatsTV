import React, { useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { App } from "antd";
import { CanvasBehaviorSettings, type CanvasBehaviorSection } from "../../src/pages/settings/canvas-behavior-settings";
import { ConnectionPath } from "../../src/components/canvas/canvas-connections";
import { publishGenerationTaskTelemetry } from "../../src/stores/use-generation-task-telemetry";
import { useCanvasBehaviorStore } from "../../src/stores/canvas/use-canvas-behavior-store";
import { CanvasNodeType, type CanvasNodeData } from "../../src/types/canvas";
import { InfiniteCanvas } from "../../src/components/canvas/infinite-canvas";
import { parseCanvasWheelBehavior } from "../../src/lib/canvas/canvas-wheel";

const query = new URLSearchParams(window.location.search);
const initialSettingsSection = query.get("settings") as CanvasBehaviorSection | null;
const configuredWheelBehavior = parseCanvasWheelBehavior(query.get("wheel"));
const from: CanvasNodeData = { id: "from", type: CanvasNodeType.Text, title: "From", width: 80, height: 80, position: { x: 100, y: 100 } };
const to: CanvasNodeData = { ...from, id: "to", title: "To", position: { x: 300, y: 160 } };

function Harness() {
    const containerRef = useRef<HTMLDivElement>(null);
    const [section, setSection] = useState(initialSettingsSection);
    const [menuCount, setMenuCount] = useState(0);
    const wheelBehavior = useCanvasBehaviorStore((state) => section ? state.settings.wheelBehavior : configuredWheelBehavior);
    const [viewport, setViewport] = useState({ x: 0, y: 0, k: 1 });
    const live = useRef(viewport);
    Object.assign(window, {
        commitWheelViewport: () => flushSync(() => setViewport(live.current)),
        publishHarnessTask: (id: string) => publishGenerationTaskTelemetry({ id, status: "succeeded", completedAt: new Date().toISOString() }),
    });
    return <>
        <InfiniteCanvas containerRef={containerRef} viewport={viewport} wheelBehavior={wheelBehavior}
            onViewportChange={setViewport} onViewportPreviewChange={(next) => { live.current = next; }}
            onContextMenu={(event) => { event.preventDefault(); setMenuCount((count) => count + 1); }}>
            <div id="node" style={{ position: "absolute", left: 200, top: 100, width: 100, height: 80, background: "red" }} />
            {section && <svg width="800" height="600" style={{ pointerEvents: "none" }}>
                <ConnectionPath connection={{ id: "wire", fromNodeId: "from", toNodeId: "to" }} from={from} to={to} active onSelect={() => {}} />
            </svg>}
        </InfiniteCanvas>
        {section && <aside style={{ position: "fixed", left: 805, top: 0, width: 455 }}>
            <button type="button" onClick={() => setSection("canvas")}>Canvas tab</button>
            <button type="button" onClick={() => setSection("interaction")}>Interaction tab</button>
            <button type="button" onClick={() => setSection("sound")}>Sound tab</button>
            <output data-context-menu-count>{menuCount}</output>
            <CanvasBehaviorSettings section={section} />
        </aside>}
    </>;
}
createRoot(document.getElementById("root")!).render(<App><Harness /></App>);
