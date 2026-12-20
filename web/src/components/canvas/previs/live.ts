import { sameScene, type StudioDocument } from "@/lib/canvas/previs-project";
import type { Studio } from "./session";
import type { Prepared } from "./workflow-types";

type Row = { id: string; name?: string };
type Revision = number;
export type Live = {
    run(command: {
        op: "editorPlayback" | "capabilities" | "inspect" | "apply" | "capture";
        args?: Record<string, unknown>;
        baseRevision?: Revision;
        label?: string;
    }): Promise<{ result?: unknown; revision?: Revision; ok?: boolean; error?: string }>;
};

export const engine = "TrumanMap P1";

export async function verifyEngine(live: Live) {
    const reply = await live?.run?.({ op: "capabilities" });
    const actual = (reply?.result as { engine?: string } | undefined)?.engine;
    if (reply?.ok === false || reply?.error || actual !== engine) {
        throw new Error(reply?.error || `需要 ${engine}，当前${actual || "无法识别编辑器版本"}。请刷新画布或更新本机编辑器。`);
    }
}

const gestures = new Map([["点头", "nod"], ["挥手", "wave"], ["鞠躬", "bow"], ["说话", "talk"], ["回头", "turnBack"]]);

// Keep locomotion and cuts in the original tracks. Layer timed gestures on the
// final cast IDs. Only replace generated gestures inside the repaired cuts.
export function perform(doc: StudioDocument, plan: Prepared["plan"], shots?: number[]) {
    const ranges = plan.shots.filter((_, i) => shots?.includes(i + 1));
    const selected = (start: number, end: number) => !shots?.length ||
        ranges.some(s => start >= s.start - 1e-6 && end <= s.start + s.seconds + 1e-6);
    const prefix = "catstv-performance-";
    const acts = (doc.stage?.acts ?? []).filter(a => !a.id.startsWith(prefix) || !selected(a.start, a.end));
    const cast = doc.objects as (Row & { asset?: { shape?: string } })[];
    for (const action of plan.actions) {
        const actor = cast.find(o => o.name === action.who && o.asset?.shape === "riggedPerson");
        const start = action.at;
        const end = Math.min(plan.duration, start + action.seconds);
        if (!actor || end <= start || !selected(start, end)) continue;
        const kind = gestures.get(action.do);
        if (!kind) continue;
        const id = prefix + actor.id + "-" + start + "-" + kind;
        if (!acts.some(a => a.id === id)) acts.push({ id, actor: actor.id, kind, start, end });
    }
    if (doc.stage || acts.length) doc.stage = { parts: [], cinema: false, ...doc.stage, acts };
    return doc;
}

const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export function delta(before: StudioDocument, after: StudioDocument) {
    const args: Record<string, unknown> = {};
    function diff(key: string, remove: string, a: unknown[] = [], b: unknown[] = []) {
        const old = new Map((a as Row[]).map(row => [row.id, row]));
        const changed = (b as Row[]).filter(row => {
            const previous = old.get(row.id);
            old.delete(row.id);
            return !equal(row, previous);
        });
        if (changed.length) args[key] = changed;
        if (old.size) args[remove] = [...old.keys()];
    }
    diff("objects", "removeObjects", before.objects, after.objects);
    diff("tracks", "removeTracks", before.life?.tracks, after.life?.tracks);
    diff("cameras", "removeCameras", before.cameras, after.cameras);
    const fields: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(after)) {
        if (["objects", "cameras", "version", "life"].includes(key)) continue;
        if (!equal(value, Reflect.get(before, key))) fields[key] = value;
    }
    // The bridge JSON-clones requests, so undefined cannot clear a previous performance.
    if (before.stage && !after.stage) fields.stage = { acts: [], parts: [], cinema: false };
    // Tracks are merged by id, independently of playback settings.
    const settings = (doc: StudioDocument) => ({ ...doc.life, tracks: undefined });
    if (after.life && !equal(settings(before), settings(after))) {
        const life = { ...after.life };
        delete life.tracks;
        fields.life = life;
        // applyPatch merges the previous tracks only when a track key is present.
        args.tracks ??= [];
    }
    if (Object.keys(fields).length) args.fields = fields;
    return args;
}

// The compiler generates fresh UUIDs. Reuse the same cast and set identities
// across consecutive passes, including references in movement and camera data.
function align(doc: StudioDocument, prior: StudioDocument) {
    const ids = new Map<string, string>();
    const groups = new Map<string, string[]>();
    const key = (row: Row & { asset?: { shape?: string } }) => JSON.stringify([row.name, row.asset?.shape]);
    for (const row of prior.objects as Row[]) {
        const group = groups.get(key(row)) ?? [];
        group.push(row.id);
        groups.set(key(row), group);
    }
    for (const row of doc.objects as Row[]) {
        const id = groups.get(key(row))?.shift();
        if (id && id !== row.id) ids.set(row.id, id);
    }
    return JSON.parse(JSON.stringify(doc, (_, v) => typeof v === "string" ? ids.get(v) ?? v : v)) as StudioDocument;
}

export async function inspect(live: Live) {
    if (!live?.run) throw new Error("当前编辑器未提供白模现场接口，请更新三维编辑器");
    const { result, revision, error, ok } = await live.run({ op: "inspect" });
    const document = result as StudioDocument;
    if (ok === false || !Array.isArray(document?.objects) || revision == null) throw new Error(error || "无法读取现场版本");
    return { document, revision };
}

export async function apply(studio: Studio, before: StudioDocument, after: StudioDocument, label: string, signal: AbortSignal) {
    signal.throwIfAborted();
    const state = await inspect(studio.live);
    signal.throwIfAborted();
    if (!sameScene(before, state.document)) throw new Error("现场已被编辑，已停止排演并保留修改，请重新复核");
    const args = delta(before, after);
    if (!Object.keys(args).length) return state.document;
    const reply = await studio.live.run({ op: "apply", baseRevision: state.revision, args, label });
    if (reply.ok === false || reply.error) throw new Error(reply.error || "现场更新失败");
    const next = await inspect(studio.live);
    if (reply.revision != null && reply.revision !== next.revision) throw new Error("现场版本已改变，请重新复核");
    return next.document;
}

export type Phase = "总导演" | "场景设计师" | "表演导演" | "摄影指导";
export class Rehearsal {
    constructor(private studio: Studio, private signal: AbortSignal, public document: StudioDocument) {}

    async step(phase: Phase, prepared: Prepared) {
        this.signal.throwIfAborted();
        const staging = !prepared.acting;
        const result = await this.studio.compile(staging
            ? { ...prepared, plan: { ...prepared.plan, actions: [] } } : prepared);
        const doc = phase === "总导演" ? result.document : align(result.document, this.document);
        if (staging) delete doc.life;
        if (phase === "表演导演") perform(doc, prepared.plan);
        if (phase !== "摄影指导") delete doc.cameras;
        // The final pass only introduces program cameras. Keep the actual
        // performance, including clip IDs and the editor's current playhead.
        const target = phase === "摄影指导" ? { ...this.document, cameras: doc.cameras } : doc;
        this.document = await apply(this.studio, this.document, target, phase, this.signal);
        this.signal.throwIfAborted();
        return result.notes;
    }
}
