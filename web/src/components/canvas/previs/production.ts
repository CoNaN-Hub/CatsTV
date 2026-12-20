import { apply, inspect, perform, Rehearsal } from "./live";
import { sameScene } from "@/lib/canvas/previs-project";
import { resolveImageUrl } from "@/services/image-storage";
import type { previsInputs, StudioDocument, Work } from "@/lib/canvas/previs-project";
import { localDrafts } from "./workflow-local";
import { getPrevisMaterials } from "./outputs";
import { savePrevisCover } from "./assets";
import type { StudioSession } from "./session";
import { finish, fromPlan, prepare, revise, type Change, type Media, type Plan, type Prepared, type Review, type RunOptions } from "./workflow";

type Inputs = ReturnType<typeof previsInputs>;
export type Settings = {
    script: string; format: string; duration?: number; direction: string; style: string;
    model: string; visionModel: string; automatic: boolean; inputs: Inputs;
};
const ownerScope = {
    "trumanmap-director": "plan", "acting-director": "acting", cinematography: "camera", "scene-designer": "scene",
} as const;
export const owners = {
    "trumanmap-director": "总导演", "acting-director": "表演导演", cinematography: "摄影指导", "scene-designer": "场景设计师", host: "手动调整",
};

export function nextRepair(review: Review, locked: number[]) {
    const issues = review.issues.filter(i => i.owner !== "host" && !locked.includes(i.shot) && (i.owner !== "scene-designer" || !locked.length));
    const owner = issues[0]?.owner;
    if (!owner || owner === "host") return;
    const group = issues.filter(i => i.owner === owner);
    return {
        scope: ownerScope[owner],
        shots: owner === "scene-designer" ? [] : [...new Set(group.map(i => i.shot))],
        direction: group.map(i => "第 " + i.shot + " 镜第 " + i.frame + " 帧 " + i.problem + " " + i.fix).join("\n"),
    };
}

export class Production {
    readonly run: RunOptions;
    constructor(readonly session: StudioSession, readonly settings: Settings, readonly signal: AbortSignal) {
        const { script, model, visionModel } = settings;
        this.run = { canvasId: session.opts.canvasId, model, visionModel, signal, stages: session.studio.stages(script), progress: session.hooks.progress };
    }

    async generate(local: boolean) {
        const { script, format, duration, inputs, direction } = this.settings;
        if (!script.trim()) throw new Error("请输入剧本或连接上游文本");
        const { studio, current } = this.session;
        if (current?.locked.length) throw new Error("有镜头已锁定，请在复核中局部返修，或解锁后重新排演");
        await this.session.checkpoint(true);
        if (local) {
            this.run.progress("按对白和场景规则排演");
            await this.session.replaceStage(async () => {
                const result = await studio.local(script, format, duration);
                this.signal.throwIfAborted();
                if (result.plan) {
                    const target = perform({ ...result.document }, result.plan);
                    result.document = await apply(studio, result.document, target, "表演导演", this.signal);
                }
                this.session.save({ ...result, prepared: result.plan && fromPlan(result.plan) }, "本地排演");
            });
        } else {
            const initial = await inspect(studio.live);
            const baseline = this.session.work;
            const rehearsal = new Rehearsal(studio, this.signal, initial.document);
            this.run.images = (await Promise.all(inputs.images.map(n => resolveImageUrl(n.metadata?.storageKey, n.metadata?.content, { renderable: true })))).filter(Boolean);
            const instructions = [direction, ...inputs.refs].filter(Boolean).join("\n");
            let notes: string[] = [];
            try {
                const prepared = await prepare({ script, format, duration, direction: instructions }, this.run, async (phase, partial) => {
                    this.session.assertCurrent();
                    if (baseline !== this.session.work) throw new Error("现场已另存，已停止排演");
                    this.run.progress(phase + " · 更新现场");
                    notes = await rehearsal.step(phase, partial);
                    await this.preview();
                });
                this.session.save({ document: rehearsal.document, prepared, notes }, "AI 排演");
            } catch (error) {
                // Only undo our own partial pass. A concurrent editor change wins.
                if (!this.session.disposed && baseline === this.session.work && rehearsal.document !== initial.document) {
                    await apply(studio, rehearsal.document, initial.document, "撤回未完成排演", new AbortController().signal);
                }
                throw error;
            }
        }
        await this.inspect(false, !local && this.settings.automatic, local);
    }

    private async preview() {
        const { studio, hooks } = this.session;
        if (!hooks.preview) return;
        this.signal.throwIfAborted();
        const capture = await studio.live.run({ op: "capture", args: { width: 480 } });
        this.signal.throwIfAborted();
        const url = (capture.result as { dataUrl?: string })?.dataUrl;
        if (url?.startsWith("data:image/")) hooks.preview(url);
    }

    async stage(prepared: Prepared, label: string, change?: Pick<Change, "shots" | "scope">) {
        const { studio, work, current } = this.session;
        this.run.progress("编排演员、场景和机位");
        const before = work?.document ?? (await inspect(studio.live)).document;
        const result = await studio.compile(prepared, change ? work?.document : undefined, change?.shots.length ? change.shots : undefined, change?.scope);
        this.signal.throwIfAborted();
        this.session.assertCurrent();
        if (work !== this.session.work) throw new Error("编排期间版本已切换，请重新复核");
        if (change?.scope !== "camera") perform(result.document, prepared.plan, change?.shots);
        const document = await apply(studio, before, result.document, label, this.signal);
        this.session.save({ document, prepared, notes: result.notes }, label, change ? current?.locked : []);
        await this.preview();
    }

    async load(file: File) {
        if (file.size > 32 * 1024 * 1024) throw new Error("请选择不超过 32 MB 的白模工程或导演计划 JSON");
        const data = JSON.parse(await file.text()) as StudioDocument & Prepared & Plan;
        await this.session.checkpoint(true);
        if (Array.isArray(data?.objects)) {
            await this.session.replaceStage(async () => {
                await this.session.open(data);
                const document = await this.session.studio.snapshot();
                this.signal.throwIfAborted();
                this.session.save({ document, notes: [] }, "导入工程");
            });
        } else {
            if (!Array.isArray(data?.plan?.shots ?? data?.shots)) throw new Error("未找到工程对象或导演计划");
            const prepared = data.plan ? data : fromPlan(data);
            const wf = await import("../../../../previs/workflow/index.mjs");
            const issue = wf.validatePlan(prepared.plan, { props: prepared.scene?.props })[0];
            if (issue) throw new Error(issue.path + " " + issue.message);
            await this.stage(prepared, "导入导演计划");
        }
        this.run.progress("已导入，可编辑或复核");
    }

    private async render(work: Work) {
        const { studio, opts, project } = this.session;
        this.run.progress("渲染镜头并测量画面");
        const rendered = await studio.sample(work.prepared?.plan, this.signal);
        this.signal.throwIfAborted();
        // A bare editor timeline has no director's setting. The editor uses
        // object names as a fallback, which can include dozens of identical props.
        const { plan } = rendered;
        const inventory = plan.setting.split("、");
        if (new Set(inventory).size < inventory.length && !/[。，！？\n]/.test(plan.setting)) {
            const heading = this.settings.script.trim().split("\n")[0];
            const location = heading && !/[:：]/.test(heading) ? heading.slice(0, 150) : "";
            const props = [...new Set(inventory)].slice(0, 12).join("、");
            plan.setting = [location, props].filter(Boolean).join("\n").slice(0, 1500);
        }
        const refs = this.settings.inputs.images.map(node => ({
            id: node.id, label: node.title,
            kind: node.metadata?.workflowKind === "character" ? "character" : node.metadata?.workflowKind === "scene" ? "scene" : "prop",
        }));
        const assets = [...getPrevisMaterials(opts.node.id, project.active, opts.document.nodesRef.current), ...refs];
        const missing = work.prepared?.scene?.missing || [];
        const warnings = missing.length ? ["布景缺少道具 " + missing.join("、")] : [];
        const media: Media = { ...rendered, assets, style: this.settings.style, notes: [...new Set([...work.notes, ...rendered.notes, ...warnings])] };
        return { media, prepared: { ...work.prepared, ...fromPlan(rendered.plan) } };
    }

    async inspect(drafts = false, automatic = false, numericOnly = false) {
        this.signal.throwIfAborted();
        await this.session.checkpoint();
        for (let pass = 0; pass <= 2; pass++) {
            const { work, current } = this.session;
            if (!work || !current) throw new Error("请先制作预演");
            const { prepared, media } = await this.render(work);
            if (media.frames.length) this.session.hooks.preview?.(media.frames[0].url);
            const verify = async () => {
                this.signal.throwIfAborted();
                const actual = await this.session.studio.snapshot();
                this.signal.throwIfAborted();
                if (this.session.work !== work || !sameScene(actual, work.document)) throw new Error("审片期间现场已更改，请重新复核");
            };
            const next = { ...work, prepared, sampled: media.frames.length };
            let cover: string | undefined;
            if (!current.cover && media.frames.length) {
                try { cover = await savePrevisCover(media.frames[1]?.url || media.frames[0].url, this.signal); }
                catch { this.signal.throwIfAborted(); next.notes = [...next.notes, "封面未能保存，请重新复核"]; }
            }
            const options = { ...this.run, drafts: drafts && !numericOnly, visionModel: numericOnly ? "" : this.run.visionModel };
            try {
                const result = await finish(prepared, media, options);
                if (drafts && numericOnly) result.drafts = await localDrafts(prepared.plan, result.review, media.assets, this.settings.style);
                await verify();
                this.session.save({ ...next, ...result }, current.label, current.locked, true, cover);
            } catch (error) {
                this.signal.throwIfAborted();
                if (options.visionModel || drafts) {
                    const fallback = await finish(prepared, media, { ...options, visionModel: "", drafts: false });
                    await verify();
                    this.session.save({ ...next, ...fallback }, current.label, current.locked, true, cover);
                }
                throw error;
            }
            const review = this.session.work!.review!;
            const repair = automatic && pass < 2 && this.run.model && review.status === "revise" ? nextRepair(review, current.locked) : undefined;
            if (!repair) {
                this.run.progress((pass ? "完成 " + pass + " 轮返修 · " : "") + (drafts ? "已生成视频提示词草稿" : "已渲染 " + media.frames.length + " 帧"));
                break;
            }
            await this.revise(repair);
        }
    }

    async revise(change: Pick<Change, "shots" | "scope" | "direction">) {
        // A manual editor checkpoint invalidates the old plan. Reconstruct
        // from the actual program before asking for a targeted repair.
        if (this.session.work && !this.session.work.prepared) await this.inspect(false, false, true);
        const { work, current } = this.session;
        if (!work?.prepared || !current) throw new Error("请先复核当前时间轴，再按镜号返修");
        const lockedShots = current.locked;
        const prepared = await revise(work.prepared, { ...change, script: this.settings.script, lockedShots }, this.run);
        if (this.session.work !== work) throw new Error("返修期间版本已切换，请重新复核");
        if (change.scope === "scene" && (prepared.scene?.stageId ?? "") === (work.prepared.scene?.stageId ?? "")) {
            // Actor marks are fixed by the stage catalogue. Descriptive changes
            // alone must not rebuild the same set and erase manual placement.
            throw new Error("布景方案没有可执行的布局变化，已保留当前版本。请在三维编辑器中调整站位或道具，再复核。");
        }
        const selected = change.shots.length ? change.shots : prepared.plan.shots.map((_, i) => i + 1);
        const shots = change.scope === "scene" ? [] : selected.filter(n => !lockedShots.includes(n));
        await this.stage(prepared, shots.length ? "返修第 " + shots.join("、") + " 镜" : "布景返修", { ...change, shots });
    }
}
