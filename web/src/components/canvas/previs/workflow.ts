import type { Phase } from "./live";
import { generateForSkill, visionBatchSize } from "./workflow-model";
import type { Acting, Change, Cinematography, Drafts, Media, Plan, Prepared, Review, RunOptions, Scene, SkillRequest } from "./workflow-types";

export * from "./workflow-types";
export { usePrevisModels } from "./workflow-model";

const runtime = () => import("../../../../previs/workflow/index.mjs");
type Runtime = Awaited<ReturnType<typeof runtime>>;

function callbacks(opts: RunOptions) {
    return {
        signal: opts.signal,
        attempts: 2,
        generate: (request: SkillRequest) => generateForSkill(opts, request),
    };
}

export function fromPlan(plan: Plan): Prepared {
    return { version: 1, plan: structuredClone(plan) };
}

export async function prepare(input: { script: string; format: string; duration?: number; direction?: string }, opts: RunOptions, step?: (phase: Phase, prepared: Prepared) => Promise<void>): Promise<Prepared> {
    opts.signal.throwIfAborted();
    const { preparePrevis } = await runtime();
    // The next skill receives the validated output of its predecessor.
    // Await the editor before starting that skill, never replay on schema retries.
    const handler = callbacks(opts);
    const prepared = await preparePrevis({ ...input, stages: opts.stages || [] }, {
        ...handler,
        generate: async (request: SkillRequest) => {
            const phase = request.id === "scene-designer" ? "总导演"
                : request.id === "acting-director" ? "场景设计师"
                : request.id === "cinematography" ? "表演导演" : undefined;
            if (step && phase && request.attempt === 1) {
                const { plan, scene, acting } = request.input as Prepared;
                await step(phase, { version: 1, plan, scene, acting });
            }
            return handler.generate(request);
        },
    });
    await step?.("摄影指导", prepared);
    opts.signal.throwIfAborted();
    return prepared;
}

function frameKey({ shot, frame }: { shot: number; frame: number }) {
    return shot + "/" + frame;
}

function visualFrames(wf: Runtime, plan: Plan, media: Media) {
    const ranges = wf.reviewFrames(plan, media.fps);
    const ids = new Set<string>();
    return media.frames.filter(entry => {
        const bounds = ranges[entry.shot - 1]?.frames;
        const key = frameKey(entry);
        if (!bounds || !Number.isInteger(entry.frame) || entry.frame < bounds[0] || entry.frame > bounds.at(-1)!
            || !entry.url || ids.has(key)) return false;
        ids.add(key);
        return true;
    });
}

// Send actual images separately from serializable shot/frame metadata. A
// single-model image limit never silently drops the tail of the sequence.
async function reviewFrames(wf: Runtime, opts: RunOptions, request: SkillRequest, frames: Media["frames"]) {
    const size = visionBatchSize(opts.visionModel!);
    const reports: Review[] = [];
    const sent = new Set(frames.map(frameKey));
    const requested = request.input.frames as { shot: number; frames: number[] }[];
    for (let start = 0; start < frames.length;) {
        opts.signal.throwIfAborted();
        // Keep the start, middle and end of a shot together whenever possible.
        let end = Math.min(start + size, frames.length);
        if (end < frames.length && frames[end - 1].shot === frames[end].shot) {
            const first = frames.findIndex((f, i) => i >= start && f.shot === frames[end].shot);
            if (first > start) end = first;
        }
        const batch = frames.slice(start, end);
        const attachments = batch.map(({ shot, frame }) => ({ shot, frame }));
        const batchKeys = new Set(attachments.map(frameKey));
        const input = {
            ...request.input,
            attachments,
            frameBatch: true,
            frames: requested.filter(row => batch.some(item => item.shot === row.shot)),
            evidence: (request.input.evidence as { shot: number; frame: number }[]).filter(row => row && batchKeys.has(frameKey(row))),
        };
        start = end;
        const suffix = frames.length > size ? " · " + end + "/" + frames.length + " 帧" : "";
        reports.push(await wf.runSkill("previs-reviewer", input, {
            ...callbacks(opts),
            generate: (part: SkillRequest) => generateForSkill(
                { ...opts, progress: message => opts.progress(message + suffix) }, part, batch.map(item => item.url),
            ),
        }));
    }
    const unchecked = requested.flatMap(({ shot, frames: required }) => {
        const missing = required.filter(frame => !sent.has(frameKey({ shot, frame })));
        return missing.length ? ["第 " + shot + " 镜缺少第 " + missing.join("、") + " 帧的实际画面"] : [];
    });
    if (unchecked.length) reports.push({ version: 1, status: "unverified", issues: [], unchecked });
    return wf.mergeReviews(...reports);
}

export async function finish(prepared: Prepared, media: Media, opts: RunOptions & { drafts: boolean }): Promise<{review: Review; drafts?: Drafts}> {
    opts.signal.throwIfAborted();
    const wf = await runtime();
    opts.signal.throwIfAborted();
    opts.progress("检查时间轴和几何测量");
    const frames = opts.visionModel ? visualFrames(wf, prepared.plan, media) : [];
    const { review, drafts } = await wf.finishPrevis(prepared, {
        fps: media.fps, actualDuration: media.actualDuration, notes: media.notes, evidence: media.evidence,
        assets: media.assets, style: media.style,
        attachments: frames.map(({ shot, frame }) => ({ shot, frame })),
        visualUnchecked: !opts.visionModel ? "未启用视觉模型，实际画面尚未复核。" : undefined,
    }, {
        ...callbacks(opts),
        drafts: opts.drafts,
        generate: (request: SkillRequest) => request.id === "previs-reviewer"
            ? reviewFrames(wf, opts, request, frames)
            : generateForSkill(opts, request),
    });
    opts.signal.throwIfAborted();
    // The JS workflow validates the reports and drafts before returning them.
    return { review: review as Review, ...(drafts ? { drafts: { ...drafts, source: "model" } as Drafts } : {}) };
}

function revisionScope(plan: Plan, change: Change) {
    const all = plan.shots.map((_, index) => index + 1);
    if ([...change.lockedShots, ...change.shots].some(n => !all.includes(n))) throw new Error("返修镜号超出本版分镜范围");
    const targetShots = all.filter(n => (!change.shots.length || change.shots.includes(n)) && !change.lockedShots.includes(n));
    if (!targetShots.length) throw new Error("没有可返修的镜头，请先解除锁定");
    const lockedShots = all.filter(n => !targetShots.includes(n));
    return { targetShots, lockedShots };
}

// An action or cue spanning a cut belongs to both shots. Keep the original
// when either shot is locked, including shots outside a partial repair.
function mergeCues(plan: Plan, locked: number[], before: Acting["cues"], after: Acting["cues"]) {
    const ms = (time: number) => Math.round(time * 1000);
    const protectedCue = (cue: Acting["cues"][number]) => locked.some(n => {
        const cut = plan.shots[n - 1];
        return ms(cue.at) < ms(cut.start) + ms(cut.seconds) && ms(cue.at) + ms(cue.seconds) > ms(cut.start);
    });
    return [...before.filter(protectedCue), ...after.filter(cue => !protectedCue(cue))].sort((a, b) => a.at - b.at);
}

export async function revise(prepared: Prepared, change: Change, opts: RunOptions): Promise<Prepared> {
    opts.signal.throwIfAborted();
    const { runSkill, validatePlan } = await runtime();
    const { plan, scene, acting, cinematography } = structuredClone(prepared);
    const { targetShots, lockedShots } = revisionScope(plan, change);
    if (change.scope === "scene" && lockedShots.length) {
        throw new Error("布景在全场共享。请改为整场返修，或在三维编辑器中手动调整。");
    }
    const common = { plan, scene, script: change.script, direction: change.direction, targetShots, lockedShots };
    const handler = callbacks(opts);
    const props = scene?.props ?? opts.stages?.flatMap(stage => stage.props);
    const next: Prepared = { version: 1, plan, scene, acting, cinematography };
    switch (change.scope) {
        case "camera": {
            const camera: Cinematography = await runSkill("cinematography", { ...common, acting }, handler);
            for (const n of lockedShots) {
                const previous = cinematography?.coverage.find(item => item.shot === n);
                if (previous) camera.coverage[n - 1] = previous;
            }
            next.cinematography = camera;
            plan.shots = camera.shots;
            break;
        }
        case "acting": {
            const performance: Acting = await runSkill("acting-director", { ...common, props, acting }, handler);
            if (lockedShots.length) performance.cast = plan.cast;
            performance.cues = mergeCues(plan, lockedShots, acting?.cues || [], performance.cues);
            next.acting = performance;
            plan.cast = performance.cast;
            plan.actions = performance.actions;
            break;
        }
        case "scene": {
            const design: Scene = await runSkill("scene-designer", { ...common, stages: opts.stages || [] }, handler);
            plan.setting = design.setting;
            next.scene = design;
            break;
        }
        case "plan": {
            const revised: Plan = await runSkill("trumanmap-director", {
                ...common, props, format: plan.format, duration: plan.duration,
            }, handler);
            plan.shots = revised.shots;
            plan.actions = revised.actions;
            if (acting) {
                acting.actions = plan.actions;
                acting.cues = mergeCues(plan, lockedShots, acting.cues, []);
            }
            if (cinematography) {
                cinematography.shots = plan.shots;
                cinematography.coverage = cinematography.coverage.filter(row => lockedShots.includes(row.shot));
            }
            break;
        }
    }
    opts.signal.throwIfAborted();
    const issue = validatePlan(plan, { props: next.scene?.props })[0];
    if (issue) throw new Error(issue.path + " " + issue.message);
    return next;
}
