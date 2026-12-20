import { useEffect, useState } from "react";

import { ProjectPreview, projectPreviewMediaCandidates } from "@/components/canvas/canvas-project-card";
import type { CanvasLibrarySummary } from "@/services/api/workspace-data";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

function coverHint(project: CanvasLibrarySummary) {
    if (project.summaryCover) return project.summaryCover;
    const shotIds: string[] = [];
    for (const node of project.previewNodes) {
        const studio = node.metadata?.previs;
        const previsKey = studio?.revisions?.find(item => item.id === studio.active)?.cover?.storageKey;
        if (previsKey) return { previsKey };
        for (const row of node.metadata?.storyboard?.rows ?? []) {
            if (shotIds.length === 3) break;
            if (row.imageNodeId) shotIds.push(row.imageNodeId);
        }
    }
    return { shotIds };
}

export function folderCovers(project: CanvasLibrarySummary) {
    const { previsKey, shotIds } = coverHint(project);
    const fallback = previewPair(project)[0] ?? [];
    if (previsKey) {
        const cover: CanvasNodeData = {
            id: project.id, type: CanvasNodeType.Image, title: project.title,
            position: { x: 0, y: 0 }, width: 160, height: 90, metadata: { storageKey: previsKey },
        };
        return [[cover, ...fallback]];
    }
    const shots = shotIds?.flatMap(id => {
        const shot = project.previewNodes.find(node => node.id === id && node.type === CanvasNodeType.Image);
        return shot && projectPreviewMediaCandidates([shot]).length ? [[shot]] : [];
    });
    return shots?.length ? shots : [fallback];
}

export function previewPair(project?: CanvasLibrarySummary) {
    if (!project) return [];

    const candidates = projectPreviewMediaCandidates(project.previewNodes, true);
    // A summary can contain several paths per node, including stale browser-only keys.
    // Prefer recoverable sources, then keep older alternatives for each shot.
    const unique = [...new Set([...candidates.filter(item => item.url), ...candidates].map(item => item.node))];
    const videos = unique.filter(node => node.type === CanvasNodeType.Video);
    const images = unique.filter(node => node.type === CanvasNodeType.Image);
    if (videos.length) return images.length ? [videos, images] : [videos];
    if (images.length < 2) return images.length ? [images] : [];
    return [images.filter((_, i) => i % 2 === 0), images.filter((_, i) => i % 2 === 1)];
}

function EmptyNodes() {
    return <svg className="catstv-home-nodes" viewBox="0 0 98 52" fill="none" aria-hidden="true">
        <rect x="1" y="1" width="32" height="20" rx="5" />
        <path d="M33 11C52 11 46 41 65 41" />
        <rect x="65" y="31" width="32" height="20" rx="5" />
        <circle cx="33" cy="11" r="2" /><circle cx="65" cy="41" r="2" />
    </svg>;
}

export function HomeCover({ id, sources, playing = false }: { id: string; sources?: CanvasNodeData[]; playing?: boolean }) {
    return sources?.length
        ? <ProjectPreview project={{ id, nodes: sources }} playVideo={playing} emptyVariant="libtv" />
        : <EmptyNodes />;
}

export function HomePreview({ id, nodes }: { id: string; nodes: CanvasNodeData[][] }) {
    const [play, setPlay] = useState(false);
    useEffect(() => {
        if (nodes[0]?.[0].type !== CanvasNodeType.Video) return;
        const media = window.matchMedia("(prefers-reduced-motion: reduce)");
        const update = () => setPlay(!document.hidden && !media.matches);
        update();
        media.addEventListener("change", update);
        document.addEventListener("visibilitychange", update);
        return () => {
            media.removeEventListener("change", update);
            document.removeEventListener("visibilitychange", update);
        };
    }, [nodes]);
    return <div className="catstv-home-display" aria-hidden="true">
        <div key={id} className="catstv-home-shots">
            {nodes.length ? nodes.map((sources, i) => {
                const node = sources[0];
                const ratio = node.width && node.height ? node.width / node.height : 16 / 9;
                return <div key={node.id} className="catstv-home-shot" style={{ aspectRatio: ratio, maxWidth: `${ratio * 50}cqw` }}>
                    <HomeCover id={id} sources={sources} playing={play && !i && node.type === CanvasNodeType.Video} />
                </div>;
            }) : <EmptyNodes />}
        </div>
    </div>;
}
