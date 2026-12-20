import { verifyEngine, type Live } from "./live";
import { nanoid } from "nanoid";
import { packWork, sameScene, sceneStats, unpackWork, type PrevisProject, type PrevisRevision, type StudioDocument, type Work } from "@/lib/canvas/previs-project";
import type { CanvasNodeData } from "@/types/canvas";
import { createPrevisAssets, getPrevisModelLinks, relinkPrevisModels, type PrevisAssetBridge } from "./assets";
import { createPrevisExport, type PrevisExportOptions } from "./outputs";
import type { Change, Media, Plan, Prepared, Stage } from "./workflow-types";

type Compilation = { document: StudioDocument; notes: string[]; plan?: Plan };
type Host = ReturnType<typeof createPrevisAssets> & {
    projectTitle: string;
    upstreamText: string;
    onClose(): void;
    onSave(document: StudioDocument): Promise<void>;
    beforeExport(document: StudioDocument): Promise<void>;
    exportCanvas: ReturnType<typeof createPrevisExport>;
};
export type Studio = PrevisAssetBridge & {
    live: Live;
    open(doc: StudioDocument | null, host: Host): Promise<void>;
    snapshot(): Promise<StudioDocument>;
    dispose(): void;
    compile(prepared: Prepared, previous?: StudioDocument, shots?: number[], scope?: Change["scope"]): Promise<Compilation>;
    local(script: string, format: string, duration?: number): Promise<Compilation>;
    stages(script: string): Stage[];
    sample(plan?: Plan, signal?: AbortSignal): Promise<Omit<Media, "assets"> & { plan: Plan }>;
    seek(shot: number, frame?: number): Promise<void>;
    export(items: string[], size: number, signal?: AbortSignal): Promise<unknown>;
};
export type SessionOptions = {
    request?: import("./agent").Request;
    docked?: boolean;
    onProgress?: (progress: string) => void;
    onSettled?: () => void;
} & Pick<PrevisExportOptions, "canvasId" | "document" | "domainProjectId"> & {
    node: CanvasNodeData;
    onClose: () => void;
    onFlush: () => void | Promise<void>;
};
export type Published = { project: PrevisProject; current?: PrevisRevision; work?: Work };
type Hooks = {
    preview?: (url: string) => void;
    publish: (value: Published) => void;
    progress: (message: string) => void;
    script: () => string;
    close: () => void;
};

export class StudioSession {
    project: PrevisProject;
    current?: PrevisRevision;
    work?: Work;
    disposed = false;
    private host: Host;
    private blank?: StudioDocument;

    constructor(readonly studio: Studio, readonly opts: SessionOptions, readonly hooks: Hooks) {
        this.project = opts.node.metadata?.previs || { version: 1, active: "", revisions: [] };
        const save = async (doc: StudioDocument) => {
            this.saveManual(doc);
            await opts.onFlush();
            hooks.progress("已保存到画布");
        };
        this.host = {
            ...createPrevisAssets(studio),
            projectTitle: opts.node.title,
            get upstreamText() { return hooks.script(); },
            onSave: save,
            beforeExport: save,
            onClose: hooks.close,
            exportCanvas: {
                check: needs => {
                    this.assertCurrent();
                    createPrevisExport(this.outputs(this.project.active || "new")).check(needs);
                },
                deliver: async (bundle, signal, onNode) => {
                    const total = await createPrevisExport(this.outputs()).deliver(bundle, signal, onNode);
                    await opts.onFlush();
                    hooks.progress(total ? "已回传 " + total + " 个节点" : "所选内容已在画布中");
                    return total;
                },
            },
        };
    }

    outputs(version = this.project.active): PrevisExportOptions {
        return {
            sourceId: this.opts.node.id, version,
            document: this.opts.document, canvasId: this.opts.canvasId, domainProjectId: this.opts.domainProjectId,
            plan: this.work?.prepared?.plan, drafts: this.work?.drafts,
            isCurrent: () => !this.disposed && (this.project.active || "new") === version,
            onProgress: (n, count) => this.hooks.progress("回传素材 " + n + " / " + count),
        };
    }

    assertCurrent() {
        const node = this.opts.document.nodesRef.current.find(n => n.id === this.opts.node.id);
        if (this.disposed || !node) throw new Error("白模节点已关闭或移除");
        if (node.metadata?.locked) throw new Error("请先解锁白模节点");
        const saved = node.metadata?.previs;
        if ((saved?.active ?? "") !== this.project.active || (saved?.revisions.length ?? 0) !== this.project.revisions.length ||
            saved?.revisions.some((r, i) => r.id !== this.project.revisions[i].id || r.packed !== this.project.revisions[i].packed)) {
            throw new Error("画布中的白模工程已经更新，请重新打开，避免覆盖其他修改");
        }
    }

    private commit(project: PrevisProject, work?: Work) {
        this.assertCurrent();
        const { document, node } = this.opts;
        const current = project.revisions.find(r => r.id === project.active);
        document.setNodes(document.nodesRef.current.map(n => n.id !== node.id ? n : {
            ...n, metadata: { ...n.metadata, previs: project, status: "success" },
        }));
        this.project = project;
        this.current = current;
        this.work = work;
        this.hooks.publish({ project, current, work });
    }

    async start() {
        const current = this.project.revisions.find(r => r.id === this.project.active);
        const work = current && unpackWork(current.packed);
        if (current && work) relinkPrevisModels(work.document, current.modelLinks);
        await this.open(work?.document ?? null);
        if (!current) this.blank = await this.studio.snapshot();
        this.current = current;
        this.work = work;
        this.hooks.publish({ project: this.project, current, work });
    }

    async open(document: StudioDocument | null) {
        this.assertCurrent();
        await this.studio.open(document, this.host);
        await verifyEngine(this.studio.live);
    }

    // The editor remounts for imports and rehearsals. If opening or compiling
    // fails, the half-loaded stage must never become the next autosave.
    async replaceStage(action: () => Promise<void>) {
        const prior = this.work?.document ?? this.blank ?? null;
        try {
            await action();
        } catch (error) {
            if (!this.disposed) await this.open(prior);
            throw error;
        }
    }

    async restore(id: string) {
        const revision = this.project.revisions.find(r => r.id === id);
        if (!revision) throw new Error("找不到所选版本");
        const work = unpackWork(revision.packed);
        relinkPrevisModels(work.document, revision.modelLinks);
        await this.replaceStage(async () => {
            await this.open(work.document);
            this.commit({ ...this.project, active: id }, work);
        });
    }

    save(work: Work, label: string, locks: number[] = [], replace = false, cover?: string) {
        const { current, project } = this;
        const reuse = replace && current && this.work && sameScene(work.document, this.work.document);
        const id = reuse ? current.id : nanoid();
        const stats = sceneStats(work);
        const revision: PrevisRevision = {
            id, label: reuse ? current.label : label, ...stats, packed: packWork(work),
            script: this.hooks.script(), locked: locks.filter(n => n <= stats.shots),
            modelLinks: getPrevisModelLinks(work.document),
            cover: cover ? { storageKey: cover } : reuse ? current.cover : undefined, status: work.review?.status,
        };
        const revisions = reuse ? project.revisions.map(r => r.id === id ? revision : r) : [...project.revisions, revision];
        this.commit({ ...project, active: id, revisions }, work);
    }

    record(text: string, reply: string, tool?: import("./agent").Request) {
        const conversation = [...(this.project.conversation ?? []), { text, reply, tool }].slice(-15);
        this.commit({ ...this.project, conversation }, this.work);
    }

    saveManual(doc: StudioDocument, skipBlank = false) {
        const { current, work } = this;
        if (skipBlank && !current && this.blank && (sameScene(doc, this.blank) ||
            (!doc.objects.length && !doc.cameras?.length && !doc.life?.tracks?.length))) return;
        const same = work && sameScene(doc, work.document);
        if (same && current?.script === this.hooks.script() && JSON.stringify(doc.view) === JSON.stringify(work.document.view)) return;
        const next = same ? { ...work, document: doc } : { document: doc, notes: [] };
        this.save(next, "手动编辑", current?.locked, Boolean(same && current?.script === this.hooks.script()));
    }

    async checkpoint(skipBlank = false) {
        this.saveManual(await this.studio.snapshot(), skipBlank);
    }

    toggleLock(shot: number) {
        if (!this.current || !this.work) return;
        const locks = new Set(this.current.locked);
        if (locks.has(shot)) locks.delete(shot); else locks.add(shot);
        this.save(this.work, this.current.label, [...locks], true);
    }

    dispose() {
        this.disposed = true;
        this.studio.dispose();
    }
}
