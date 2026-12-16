import React, { useMemo } from "react";
import type { MouseEvent as ReactMouseEvent } from "react";
import { useShallow } from "zustand/react/shallow";
import { useCanvasBehaviorStore } from "@/stores/canvas/use-canvas-behavior-store";

import { canvasThemes } from "@/lib/canvas-theme";
import { useActiveTheme } from "@/stores/canvas/use-canvas-theme-store";
import { connectionHandleY } from "@/lib/canvas/canvas-connection-anchors";
import type { CanvasConnection, CanvasDisplayConnection, CanvasNodeData, ConnectionHandle, Position } from "@/types/canvas";
import "./canvas-connections.css";

export { connectionHandleY };

type ConnectionPathProps = {
    connection: CanvasConnection;
    from: CanvasNodeData;
    to: CanvasNodeData;
    active: boolean;
    spotlight?: boolean;
    visualMode?: "full" | "hover-only";
    hideVisual?: boolean;
    onSelect: (connectionId: string) => void;
    onContextMenu?: (event: ReactMouseEvent<SVGPathElement>, connectionId: string) => void;
};

function useWireAppearance() {
    const theme = canvasThemes[useActiveTheme()];
    const settings = useCanvasBehaviorStore(useShallow(({ settings }) => ({
        wireFlow: settings.wireFlow, wireWidth: settings.wireWidth, wireOpacity: settings.wireOpacity,
        wireColor: settings.wireColor, wireHitWidth: settings.wireHitWidth,
    })));
    return useMemo(() => {
        const { wireFlow, wireWidth, wireOpacity, wireColor, wireHitWidth } = settings;
        const accent = wireColor || theme.accent.primary;
        const restingColor = wireColor || theme.node.muted;
        const widthScale = wireWidth / 1.5;
        const opacityScale = wireOpacity / 0.62;
        const hover = {
            "--connection-hover-color": accent,
            "--connection-hover-width": 2.8 * widthScale,
            "--connection-hover-opacity": Math.min(1, 0.95 * opacityScale),
        } as React.CSSProperties;
        return { theme, wireFlow, wireHitWidth, accent, restingColor, widthScale, opacityScale, hover };
    }, [settings, theme]);
}

export const ConnectionPath = React.memo(function ConnectionPath(props: ConnectionPathProps) {
    return <ConnectionStroke {...props} appearance={useWireAppearance()} />;
});

// 整层只订阅一次主题和连线设置，平移、节点悬停等无关更新不重新遍历连线。
export const CanvasConnectionPaths = React.memo(function CanvasConnectionPaths({
    displayConnections, selectedConnectionId, relatedConnectionIds,
    spotlightConnections, reduceMediaEffects, onSelect, onContextMenu,
}: {
    displayConnections: CanvasDisplayConnection[];
    selectedConnectionId: string | null;
    relatedConnectionIds: ReadonlySet<string>;
    spotlightConnections?: boolean;
    reduceMediaEffects: boolean;
} & Pick<ConnectionPathProps, "onSelect" | "onContextMenu">) {
    const appearance = useWireAppearance();
    const compact = reduceMediaEffects && displayConnections.length >= 200 && !spotlightConnections;
    return displayConnections.map(({ connection, from, to }) => (
        <ConnectionStroke
            key={connection.id}
            connection={connection}
            from={from}
            to={to}
            active={selectedConnectionId === connection.id || relatedConnectionIds.has(connection.id)}
            spotlight={Boolean(spotlightConnections && selectedConnectionId !== connection.id)}
            compact={compact}
            appearance={appearance}
            onSelect={onSelect}
            onContextMenu={onContextMenu}
        />
    ));
});

const ConnectionStroke = React.memo(function ConnectionStroke({
    appearance,
    compact = false,
    connection,
    from,
    to,
    active,
    spotlight = false,
    visualMode = "full",
    hideVisual = false,
    onSelect,
    onContextMenu,
}: ConnectionPathProps & { appearance: ReturnType<typeof useWireAppearance>; compact?: boolean }) {
    const { theme, wireFlow, wireHitWidth, accent, restingColor, widthScale, opacityScale, hover } = appearance;
    const { pathD, startX, startY, endX, endY } = useMemo(
        () => canvasConnectionPath(connection, from, to),
        [connection, from, to],
    );
    const emphasized = active && !spotlight;
    // The public read-only LibTV overview uses hairline, low-contrast graph
    // wires at 10% zoom. Keep the fixture's wires visually faithful without
    // changing the normal interactive connection treatment.
    const denseReadonlyWire = connection.id.startsWith("libtv-dense-");
    // Hover-only paths stay mounted so crossing a wire never rebuilds SVG
    // filters/gradients or invalidates the live-drag geometry.
    const showVisual = !hideVisual;
    const showEmphasis = !hideVisual && emphasized && !denseReadonlyWire;
    const showFlow = showEmphasis && wireFlow;
    const gradientId = showFlow ? `canvas-flow-${connection.id.replace(/[^a-zA-Z0-9_-]/g, "")}` : "";
    // 密集连线的同色底线合并到主线，省去底线和端点，保留独立命中区与选中效果。
    const simple = compact && !active && !denseReadonlyWire;
    const lineOpacity = denseReadonlyWire ? 0.16 : Math.min(1, (spotlight ? 0.52 : emphasized ? 0.87 : 0.4) * opacityScale);
    const baseOpacity = denseReadonlyWire ? 0.12 : Math.min(1, (emphasized ? 0.07 : 0.03) * opacityScale);

    return (
        <g
            data-canvas-connection-id={connection.id}
            data-connection-visual-mode={visualMode}
            data-connection-active={active ? "true" : undefined}
            data-connection-spotlight={spotlight ? "true" : undefined}
            data-connection-dense={denseReadonlyWire ? "true" : undefined}
            style={hover}
        >
            {showFlow ? <defs>
                <linearGradient id={gradientId} gradientUnits="userSpaceOnUse" x1={startX} y1={startY} x2={endX} y2={endY}>
                    <stop offset="0%" stopColor={theme.node.muted} stopOpacity={0.18} />
                    <stop offset="48%" stopColor={accent} stopOpacity={0.58} />
                    <stop offset="100%" stopColor={accent} stopOpacity={0.34} />
                </linearGradient>
                {/* 流光头部的软化渐变：两端透明、中间亮，避免短划线看起来是硬色块 */}
                <linearGradient id={`${gradientId}-comet`} x1="0" y1="0" x2="1" y2="0">
                    <stop offset="0%" stopColor={accent} stopOpacity={0} />
                    <stop offset="45%" stopColor={accent} stopOpacity={0.95} />
                    <stop offset="100%" stopColor={accent} stopOpacity={0} />
                </linearGradient>
            </defs> : null}
            {/* 纯矢量半透明外晕：不使用 SVG/CSS blur filter，避免大画布缩放时分配数百 MB GPU 模糊纹理。 */}
            {showEmphasis ? <path
                d={pathD}
                stroke={accent}
                strokeWidth={7 * widthScale}
                vectorEffect="non-scaling-stroke"
                strokeOpacity={0.14}
                fill="none"
                strokeLinecap="round"
                style={{ pointerEvents: "none" }}
            /> : null}
            <path
                data-connection-id={connection.id}
                data-connection-active={active ? "true" : "false"}
                d={pathD}
                stroke="transparent"
                strokeWidth={wireHitWidth}
                vectorEffect="non-scaling-stroke"
                fill="none"
                style={{ cursor: "pointer", pointerEvents: "stroke" }}
                onClick={(event) => {
                    event.stopPropagation();
                    onSelect(connection.id);
                }}
                onContextMenu={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    onContextMenu?.(event, connection.id);
                }}
            />
            {showVisual && !simple ? <path
                d={pathD}
                stroke={restingColor}
                strokeWidth={denseReadonlyWire ? 0.75 : (emphasized ? 2 : 1.65) * widthScale}
                vectorEffect="non-scaling-stroke"
                strokeOpacity={baseOpacity}
                fill="none"
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeDasharray={denseReadonlyWire ? "2 12" : from.type === "text" ? "2 6" : undefined}
                style={{ pointerEvents: "none" }}
            /> : null}
            {/* 主线。平移、缩放期间连线组里只保留这一条（见 globals.css），其余几层手势结束后再画。 */}
            {showVisual ? <path
                className="canvas-connection-line"
                d={pathD}
                stroke={spotlight || emphasized ? accent : restingColor}
                strokeWidth={denseReadonlyWire ? 0.75 : (spotlight ? 1.8 : emphasized ? 2 : 1.65) * widthScale}
                vectorEffect="non-scaling-stroke"
                strokeOpacity={simple ? lineOpacity + (1 - lineOpacity) * baseOpacity : lineOpacity}
                fill="none"
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeDasharray={denseReadonlyWire ? "2 12" : from.type === "text" ? "2 6" : undefined}
                style={{ pointerEvents: "none" }}
            /> : null}
            {showVisual && !simple ? <>
                <circle cx={startX} cy={startY} r={denseReadonlyWire ? 0.35 : spotlight ? 2.5 : emphasized ? 3.5 : 2} fill={spotlight || emphasized ? accent : restingColor} fillOpacity={denseReadonlyWire ? 0.12 : spotlight ? 0.56 : emphasized ? 0.9 : 0.56} vectorEffect="non-scaling-stroke" style={{ pointerEvents: "none" }} />
                <circle cx={endX} cy={endY} r={denseReadonlyWire ? 0.35 : spotlight ? 2.5 : emphasized ? 3.5 : 2} fill={spotlight || emphasized ? accent : restingColor} fillOpacity={denseReadonlyWire ? 0.12 : spotlight ? 0.56 : emphasized ? 0.9 : 0.56} vectorEffect="non-scaling-stroke" style={{ pointerEvents: "none" }} />
            </> : null}
            {showFlow ? <path
                className="canvas-connection-flow"
                d={pathD}
                stroke={`url(#${gradientId})`}
                strokeWidth={2.2 * widthScale}
                vectorEffect="non-scaling-stroke"
                strokeOpacity="0.84"
                strokeDasharray="18 26"
                fill="none"
                strokeLinecap="round"
                strokeLinejoin="round"
                style={{ pointerEvents: "none" }}
            /> : null}
            {/* 流光：一小段高亮沿路径跑。周期与虚线流动刻意不同（2.1s vs 1.25s），
                两者错拍才像有光在走；同频会锁成一条整体平移的虚线。 */}
            {showFlow ? <path
                className="canvas-connection-comet"
                d={pathD}
                stroke={`url(#${gradientId}-comet)`}
                strokeWidth={2.6 * widthScale}
                vectorEffect="non-scaling-stroke"
                strokeDasharray="16 118"
                fill="none"
                strokeLinecap="round"
                style={{ pointerEvents: "none" }}
            /> : null}
        </g>
    );
});

export function canvasConnectionPath(connection: CanvasConnection, from: CanvasNodeData, to: CanvasNodeData) {
    if (connection.pathD && from.type !== "script" && to.type !== "script") return { pathD: connection.pathD, startX: from.position.x + from.width, startY: from.position.y + from.height / 2, endX: to.position.x, endY: to.position.y + to.height / 2 };
    const startX = from.position.x + from.width;
    const startY = connectionHandleY(from, connection.fromHandleId);
    const endX = to.position.x;
    const endY = connectionHandleY(to, connection.toHandleId);
    const dx = Math.abs(endX - startX);
    const curvature = Math.max(dx * 0.5, 50);
    return { pathD: `M ${startX} ${startY} C ${startX + curvature} ${startY}, ${endX - curvature} ${endY}, ${endX} ${endY}`, startX, startY, endX, endY };
}

export function activeConnectionPath(node: CanvasNodeData | undefined, handle: ConnectionHandle, mouseWorld: Position, target?: CanvasNodeData) {
    if (!node) return "";
    const startX = handle.handleType === "source" ? node.position.x + node.width : mouseWorld.x;
    const startY = handle.handleType === "source" ? connectionHandleY(node, handle.handleId) : mouseWorld.y;
    const endX = handle.handleType === "source" ? mouseWorld.x : node.position.x;
    const endY = handle.handleType === "source" ? mouseWorld.y : connectionHandleY(node, handle.handleId);
    const snappedStartX = handle.handleType === "target" && target ? target.position.x + target.width : startX;
    const snappedStartY = handle.handleType === "target" && target ? connectionHandleY(target) : startY;
    const snappedEndX = handle.handleType === "source" && target ? target.position.x : endX;
    const snappedEndY = handle.handleType === "source" && target ? connectionHandleY(target) : endY;
    const distance = Math.max(100, Math.abs(snappedEndX - snappedStartX));
    return `M ${snappedStartX} ${snappedStartY} C ${snappedStartX + distance * 0.5} ${snappedStartY}, ${snappedEndX - distance * 0.5} ${snappedEndY}, ${snappedEndX} ${snappedEndY}`;
}
