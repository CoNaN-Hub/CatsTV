import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { App } from "antd";
import { useFocusMode } from "@/hooks/use-focus-mode";
import { useShallow } from "zustand/react/shallow";
import { useCanvasBehaviorStore } from "@/stores/canvas/use-canvas-behavior-store";
import { DEFAULT_CANVAS_BACKGROUND_MODE, normalizeCanvasAppearance, resolveCanvasAppearance, writeCanvasAppearanceDefault, type CanvasAppearance } from "@/lib/canvas/canvas-appearance";
import type { CanvasWheelBehavior } from "@/lib/canvas/canvas-wheel";
import { persistCanvasMediaPerformanceMode, readCanvasMediaPerformanceMode } from "@/lib/canvas/canvas-performance-mode";
import { canvasThemes, type CanvasBackgroundMode } from "@/lib/canvas-theme";
import { useCanvasThemeStore } from "@/stores/canvas/use-canvas-theme-store";
import type { CanvasMediaPerformanceMode, CanvasToolMode } from "@/types/canvas";

// Settings and their persistence have one owner shared by the toolbar and zoom controls.
export function useCanvasPreferences() {
    const { message } = App.useApp();
    const colorTheme = useCanvasThemeStore(state => state.theme);
    const setAppearanceTheme = useCanvasThemeStore(state => state.setAppearance);
    const theme = canvasThemes[colorTheme];
    const { isMiniMapOpen, snapToGrid, showConnections, wheelBehavior, blankDrag } = useCanvasBehaviorStore(useShallow(({ settings }) => ({
        isMiniMapOpen: settings.minimapOpen, snapToGrid: settings.snapToGrid,
        showConnections: settings.showConnections, wheelBehavior: settings.wheelBehavior, blankDrag: settings.blankDrag,
    })));
    const updateBehavior = useCanvasBehaviorStore((state) => state.update);
    const [canvasAppearance, setCanvasAppearance] = useState<CanvasAppearance>({ mode: "follow" });
    const [backgroundMode, setBackgroundMode] = useState<CanvasBackgroundMode>(DEFAULT_CANVAS_BACKGROUND_MODE);
    const [showImageInfo, setShowImageInfo] = useState(false);
    const [localTool, setLocalTool] = useState<CanvasToolMode>("box-select");
    const canvasTool = blankDrag === "tool" ? localTool : blankDrag === "pan" ? "move" : "box-select";
    const setCanvasTool = useCallback((tool: CanvasToolMode) => {
        setLocalTool(tool);
        if (blankDrag !== "tool") updateBehavior({ blankDrag: tool === "move" ? "pan" : "marquee" });
    }, [blankDrag, updateBehavior]);
    const [mediaPerformanceMode, setMediaPerformanceMode] = useState<CanvasMediaPerformanceMode>(readCanvasMediaPerformanceMode);
    const { focusMode, enterFocusMode, exitFocusMode, toggleFocusMode } = useFocusMode();
    const [focusDockRevealed, setFocusDockRevealed] = useState(false);
    const prevFocusModeRef = useRef(focusMode);
    useEffect(() => {
        const entered = focusMode && !prevFocusModeRef.current;
        prevFocusModeRef.current = focusMode;
        if (entered) setFocusDockRevealed(false);
    }, [focusMode]);
    useEffect(() => { persistCanvasMediaPerformanceMode(mediaPerformanceMode); }, [mediaPerformanceMode]);
    const resolvedCanvasAppearance = useMemo(() => resolveCanvasAppearance(canvasAppearance, colorTheme), [canvasAppearance, colorTheme]);
    const applyCanvasAppearance = useCallback((next: CanvasAppearance) => {
        const normalized = normalizeCanvasAppearance(next, colorTheme);
        setCanvasAppearance(normalized);
        setAppearanceTheme(normalized);
    }, [colorTheme, setAppearanceTheme]);
    const saveCanvasAppearanceDefault = useCallback((next: CanvasAppearance) => {
        writeCanvasAppearanceDefault({ appearance: next, backgroundMode });
        message.success("已保存为当前账号在本机的新建画布默认外观");
    }, [backgroundMode, message]);
    const changeSnapToGrid = useCallback((enabled: boolean) => updateBehavior({ snapToGrid: enabled }), [updateBehavior]);
    const changeConnections = useCallback((visible: boolean) => updateBehavior({ showConnections: visible }), [updateBehavior]);
    const changeWheelBehavior = useCallback((behavior: CanvasWheelBehavior) => updateBehavior({ wheelBehavior: behavior }), [updateBehavior]);
    const toggleConnections = useCallback(() => changeConnections(!useCanvasBehaviorStore.getState().settings.showConnections), [changeConnections]);
    const toggleMiniMap = useCallback(() => updateBehavior({ minimapOpen: !useCanvasBehaviorStore.getState().settings.minimapOpen }), [updateBehavior]);
    return {
        isMiniMapOpen: isMiniMapOpen && !focusMode, snapToGrid, showConnections, wheelBehavior, canvasTool, setCanvasTool,
        canvasAppearance, setCanvasAppearance, backgroundMode, setBackgroundMode, showImageInfo, setShowImageInfo,
        mediaPerformanceMode, setMediaPerformanceMode, colorTheme, theme, resolvedCanvasAppearance,
        applyCanvasAppearance, saveCanvasAppearanceDefault, changeSnapToGrid, changeConnections, changeWheelBehavior,
        toggleConnections, toggleMiniMap, setShowConnections: changeConnections, focusMode, enterFocusMode, exitFocusMode, toggleFocusMode,
        focusDockRevealed, setFocusDockRevealed,
    };
}
