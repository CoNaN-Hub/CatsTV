import { deflateSync, inflateSync, strFromU8, strToU8 } from "fflate";
import type { CanvasConnection, CanvasNodeData } from "@/types/canvas";
import type { Drafts, Prepared, Review } from "@/components/canvas/previs/workflow-types";

export type StudioDocument = {
    version: 1;
    objects: unknown[];
    view: unknown;
    stage?: {
        acts: { id: string; actor: string; kind: string; start: number; end: number }[];
        parts: unknown[];
        cinema: boolean;
        origin?: number;
    };
    life?: { time?: number; running?: boolean; tracks?: unknown[] };
    time?: { hour?: number; paused?: boolean };
    film?: { format?: string };
    cameras?: { enabled?: boolean; shots?: ({ start: number; end: number } & Take)[] }[];
};
export type Work = {
    document: StudioDocument;
    prepared?: Prepared;
    notes: string[];
    review?: Review;
    sampled?: number;
    drafts?: Drafts;
};
export type PrevisRevision = {
    id: string;
    label: string;
    packed: string;
    script: string;
    format: string;
    seconds: number;
    shots: number;
    locked: number[];
    cover?: { storageKey: string };
    modelLinks: { storageKey: string; path?: string }[];
    status?: Review["status"];
};
export type PrevisProject = {
    conversation?: import("@/components/canvas/previs/agent").Exchange[];
    version: 1;
    active: string;
    revisions: PrevisRevision[];
};

// Only JSON goes into the canvas document. Media live in the workspace store.
const maxBytes = 32 * 1024 * 1024;
export function packWork(value: Work) {
    const raw = strToU8(JSON.stringify(value));
    if (raw.length > maxBytes) throw new Error("工程超过 32 MB，请分场保存");
    const deflated = deflateSync(raw, { level: 3 });
    return raw.length + "." + btoa(strFromU8(deflated, true));
}
export function unpackWork(packed: string): Work {
    const separator = packed.indexOf(".");
    const length = Number(packed.slice(0, separator));
    if (separator < 1 || !Number.isSafeInteger(length) || length <= 0 || length > maxBytes) throw new Error("无法识别白模工程版本");
    const raw = inflateSync(strToU8(atob(packed.slice(separator + 1)), true), { out: new Uint8Array(length) });
    const value: Work = JSON.parse(strFromU8(raw));
    if (!Array.isArray(value?.document?.objects) || !Array.isArray(value.notes)) throw new Error("白模工程内容不完整");
    return value;
}

export function sameScene(a: StudioDocument, b: StudioDocument) {
    // Navigating the editor doesn't alter the program cameras or invalidate review evidence.
    const content = (doc: StudioDocument) => JSON.stringify({
        ...doc, view: null, gridVisible: null,
        life: doc.life && { ...doc.life, time: null, running: null },
        time: doc.time && !doc.time.paused ? { ...doc.time, hour: null } : doc.time,
    });
    return content(a) === content(b);
}

export function sceneStats(work: Work) {
    const cuts = work.document.cameras?.flatMap(camera => camera.shots ?? []) ?? [];
    const plan = work.prepared?.plan;
    return {
        format: work.document.film?.format || plan?.format || "16:9",
        shots: plan?.shots.length ?? cuts.length,
        seconds: plan?.duration ?? Math.max(0, ...cuts.map(shot => shot.end)),
    };
}

export function previsInputs(source: CanvasNodeData, nodes: CanvasNodeData[], connections: CanvasConnection[]) {
    const ids = new Set(connections.filter(edge => edge.toNodeId === source.id).map(edge => edge.fromNodeId));
    const inputs = nodes.filter(n => ids.has(n.id));
    const text: string[] = [];
    const refs: string[] = [];
    const images: CanvasNodeData[] = [];
    for (const n of inputs) {
        const m = n.metadata;
        const rows = m?.storyboard?.rows;
        if (rows?.length) {
            text.push(rows.map(row => [
                [row.plotDescription || row.videoMotionPrompt || row.imageGenerationPrompt, row.performanceBlocking,
                    row.shotSize, row.camera, row.motion, row.durationSeconds && row.durationSeconds + "秒"].filter(Boolean).join(" "),
                row.dialogue,
            ].filter(Boolean).join("\n")).join("\n"));
        } else if ((n.type === "text" || n.type === "script") && (!m?.workflowKind || ["script", "story_input", "free"].includes(m.workflowKind))) {
            text.push(m?.content || m?.workflowDescription || m?.prompt || "");
        } else {
            const description = m?.workflowDescription || m?.prompt || (n.type === "text" ? m?.content : "");
            refs.push([n.title, description].filter(Boolean).join(" · "));
            if (n.type === "image" && (m?.storageKey || m?.content)) images.push(n);
        }
    }
    return {
        script: text.filter(Boolean).join("\n\n") || source.metadata?.workflowDescription || source.metadata?.prompt || "",
        refs, images, inputs,
    };
}

// Translate a single take along its original viewing axis. Move every rail
// point by the same vector so a dolly move keeps its path and timing.
type Point = { x: number; y: number; z: number };
type Take = { frame: { position: Point; target: Point }; path?: Point[] };
export function adjustPrevisCamera(work: Work, target: number, locks: number[], direction: "in" | "out"): Work {
    const prepared = work.prepared && structuredClone(work.prepared);
    const cut = prepared?.plan.shots[target - 1];
    if (!cut || !prepared) throw new Error("请先复核当前时间轴并选中一个镜头");
    if (locks.includes(target)) throw new Error("此镜头已锁定");
    const document = structuredClone(work.document);
    const candidates = document.cameras?.filter(c => c.enabled !== false).flatMap(c => c.shots || [])
        .filter(t => t.start < cut.start + cut.seconds - 0.002 && t.end > cut.start + 0.002) || [];
    const take = candidates[0];
    if (candidates.length !== 1 || !take?.frame || Math.abs(take.start - cut.start) > 0.002 || Math.abs(take.end - cut.start - cut.seconds) > 0.002) {
        throw new Error("此处有交叠机位或切点，请在三维时间轴中直接调整");
    }
    const { position: from, target: to } = take.frame;
    const delta = direction === "in" ? -0.18 : 0.22;
    const shift = (p: Point) => ({
        x: p.x + (from.x - to.x) * delta, y: p.y + (from.y - to.y) * delta, z: p.z + (from.z - to.z) * delta,
    });
    take.frame.position = shift(from);
    if (take.path) take.path = take.path.map(shift);
    return { document, prepared, notes: work.notes };
}
