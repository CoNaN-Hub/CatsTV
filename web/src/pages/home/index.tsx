import { useMemo } from "react";

import { useCanvasStore } from "@/stores/canvas/use-canvas-store";
import { useUserStore } from "@/stores/use-user-store";
import type { CanvasLibrarySummary } from "@/services/api/workspace-data";
import { HomeDashboard } from "./home-dashboard";
import "./home-dashboard.css";

export default function HomePage() {
    const sessionHydrated = useUserStore((state) => state.hydrated);
    const localProjects = useCanvasStore((state) => state.projects);
    const localHydrated = useCanvasStore((state) => state.hydrated);
    const projects = useMemo<CanvasLibrarySummary[]>(() => [...localProjects]
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
        .slice(0, 6)
        .map(canvas => ({
            ...canvas,
            title: canvas.canvasTitle && canvas.canvasTitle !== "画布 1" ? canvas.canvasTitle : canvas.title,
            nodeCount: canvas.summaryNodeCount ?? canvas.nodes.length,
            previewNodes: canvas.nodes,
        })), [localProjects]);

    return <HomeDashboard projects={projects} loading={!sessionHydrated || !localHydrated} />;
}
