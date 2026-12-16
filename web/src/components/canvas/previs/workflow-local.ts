import type { Drafts, Media, Plan, Review } from "./workflow-types";

type Shot = Plan["shots"][number];
type Action = Drafts["shots"][number]["actions"][number];
type Assets = Media["assets"];
const seconds = (n: number) => Math.round(n * 1000) / 1000;

function actionText(action: Action) {
    const { who, do: verb, to, face } = action;
    const movement = verb === "说话" ? "开口说话" : verb + (to ? (["走到", "跑到", "看向"].includes(verb) ? "" : "，目标为") + to : "");
    return who + (face ? "面向" + face + "，" : "") + movement;
}

function cue(action: Action) {
    const start = action.at + "–" + seconds(action.at + action.seconds) + " 秒，";
    const resume = action.sourceOffset > 0 ? "（从动作第 " + action.sourceOffset + " 秒接续）" : "";
    return start + actionText(action) + resume + "。";
}

function cutState(actions: Action[], shot: Shot) {
    const end = actions.filter(a => seconds(a.at + a.seconds) === shot.seconds);
    const descriptions = end.map(a => {
        const elapsed = seconds(a.sourceOffset + a.seconds);
        return actionText(a) + (elapsed < a.sourceSeconds ? "，动作进行到第 " + elapsed + " 秒" : "，保留动作落点");
    });
    return (descriptions.join("。") || (shot.who || "场内主体") + "保持相对位置与视线方向").slice(0, 500).trim();
}

function references(assets: Assets, plan: Plan, shot: Shot, number: number, actions: Action[]) {
    const actors = new Set([shot.who, shot.side?.replace(/^过肩[:：]/, ""), ...actions.flatMap(a => [a.who, a.to, a.face])]);
    const scenes = assets.filter(a => a.kind === "scene");
    return assets.flatMap(({ id, kind, label, shot: index }) => {
        if (index != null && index !== number) return [];
        const name = label?.trim() ?? "";
        let target = "";
        if (kind === "character") {
            // Resolve a unique actor; never assign an unlabelled reference by array order.
            const candidates = plan.cast.filter(actor => name === actor.name || name.split(/[\s·：:_/【】（）-]+/u).includes(actor.name));
            if (candidates.length !== 1 || (shot.who && !actors.has(candidates[0].name))) return [];
            target = candidates[0].name;
        } else if (kind === "scene") {
            if (!name || (scenes.length > 1 && index == null && !plan.setting.includes(name))) return [];
            target = name;
        } else if (kind === "prop") {
            if (!name || (index == null && !actions.some(a => a.to === name) && !plan.setting.includes(name))) return [];
            target = name;
        } else if (kind !== "previs" && index !== number) return [];
        return [{ id, kind, target }];
    });
}

// Offline, deterministic prompts for the *current* edit. These retain the
// review status and stay drafts until the user submits a video node.
export async function localDrafts(plan: Plan, review: Review, assets: Assets, style: string): Promise<Drafts> {
    const wf = await import("../../../../previs/workflow/index.mjs");
    const error = wf.validatePlan(plan)[0];
    if (error) throw new Error(error.path + " " + error.message);
    let state = plan.setting.slice(0, 500).trim();
    const shots = plan.shots.map((shot, i) => {
        const { start, seconds, size, angle, move, who = "", side = "", line = "" } = shot;
        const number = i + 1;
        const camera = { who, size, angle, move, side };
        const actions: Action[] = wf.localActions(shot, plan);
        const continuityIn = state;
        state = cutState(actions, shot);
        const fixes = [...new Set(review.issues.filter(issue => issue.shot === number).map(issue => issue.fix))];
        const movement = ({ 推: "缓推", 拉: "拉远", 升: "升高", 降: "下降" } as Record<string,string>)[move] ?? move;
        const prompt = [
            style.trim(),
            plan.setting,
            [plan.format, seconds + " 秒", angle + size, side, movement + "镜头", who && "主体为" + who].filter(Boolean).join("，") + "。",
            actions.length ? actions.map(cue).join("") : "保持现有场景布局与主体相对位置。",
            line ? "原声对白「" + line + "」。仅说话者对口型，其他人保持聆听。" : "不添加对白或旁白。",
            fixes.length ? "调整要求 " + fixes.join(" ") : "",
            "保持道具和光向连续。白模仅作构图与运动参考，不渲染字幕、标尺、时间码或辅助线。",
        ].filter(Boolean).join("\n");
        return {
            shot: number, start, seconds, camera, line, prompt, continuityIn, continuityOut: state,
            references: references(assets, plan, shot, number, actions),
        };
    });
    const output = { version: 1, mode: "draft", format: plan.format, shots };
    const { schema } = await wf.loadSkill("video-director");
    const issue = wf.checkResult("video-director", schema, { plan, assets }, output)[0];
    if (issue) throw new Error(issue.path + " " + issue.message);
    return { ...wf.prepareVideoDrafts(output, plan, assets, review), source: "local" } as Drafts;
}
