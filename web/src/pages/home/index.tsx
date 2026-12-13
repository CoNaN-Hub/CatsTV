import { useMemo } from "react";

import { canvasWorkspaceProjectId } from "@/lib/canvas/canvas-workspace-project";
import { useCanvasStore } from "@/stores/canvas/use-canvas-store";
import { useUserStore } from "@/stores/use-user-store";
import type { CanvasLibrarySummary } from "@/services/api/workspace-data";
import { HomeDashboard } from "./home-dashboard";
import "./home-dashboard.css";

export default function HomePage() {
    const sessionHydrated = useUserStore((state) => state.hydrated);
    const localProjects = useCanvasStore((state) => state.projects);
    const localHydrated = useCanvasStore((state) => state.hydrated);
    const projects = useMemo(() => {
        const recent = new Map<string, CanvasLibrarySummary>();
        for (const canvas of [...localProjects].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))) {
            const group = canvasWorkspaceProjectId(canvas);
            if (recent.has(group)) continue;
            recent.set(group, {
                ...canvas,
                title: canvas.canvasTitle && canvas.canvasTitle !== "画布 1" ? canvas.canvasTitle : canvas.title,
                nodeCount: canvas.summaryNodeCount ?? canvas.nodes.length,
                previewNodes: canvas.nodes,
            });
            if (recent.size === 10) break;
        }
        return [...recent.values()];
    }, [localProjects]);

    return <HomeDashboard projects={projects} loading={!sessionHydrated || !localHydrated} />;
}
