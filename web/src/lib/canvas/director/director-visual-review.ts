import type { DirectorScene } from "@/types/director";
import { applyDirectorPlan, decodeDirectorPlan, directorAgentPrompt } from "./director-agent-plan";
import { reviewDirectorMotion, type MotionReview } from "./director-motion-review";

export type DirectorReviewFrame = { cameraId: string; index: number; name: string; file: Blob; motion: MotionReview; images: Blob[] };
export type DirectorReview = { scene: DirectorScene; frames: DirectorReviewFrame[]; notes: string[] };
export type DirectorAgentRequest = { instruction: string; model: string; nodeId: string; sceneId: string };
type Input = {
    source: DirectorScene;
    instruction: string;
    selectedIds: string[];
    visual: boolean;
    multi: boolean;
    dynamic?: boolean;
    check: () => void;
    status: (text: string) => void;
    capture: (scene: DirectorScene, ids: string[], times: number[]) => Promise<Blob[]>;
    generate: (prompt: string, frames: DirectorReviewFrame[], first: boolean) => Promise<string>;
};

const maxViews = 7;

export function reviewCameraIds(scene: DirectorScene, original?: DirectorScene, selectedIds: string[] = []) {
    const active = scene.shots.find(s => s.id === scene.activeShotId) ?? scene.shots[0];
    const cameras = scene.cameras;
    const changed = original ? cameras.filter((c, index) => c !== original.cameras[index]) : [];
    const current = cameras.find(c => c.id === active?.cameraId);
    const selected = cameras.filter(c => selectedIds.includes(c.id));
    const views = [...new Set([...(current ? [current] : []), ...changed, ...selected, ...cameras])];
    if (!views.length) throw new Error("没有可以检查的摄影机，请先添加机位。");
    if (changed.some(c => views.indexOf(c) >= maxViews)) throw new Error("一次最多检查 7 个机位，请分批调整。");
    return views.slice(0, maxViews).map(c => c.id);
}

function reviewPrompt(scene: DirectorScene, input: Input, frames: DirectorReviewFrame[], stage: "plan" | "adjust" | "verify") {
    const multi = input.multi
        ? "自动多机位。保留可用主机位，不重复添加相同视角。按用户指定数量与景别执行。没有指定时为现有主镜头补充2~3个有差异的机位，双人对话优先同轴线一侧的正反打或过肩镜头，留足头顶和视线空间。"
        : "";
    const frameMap = frames.map((f, i) => {
        const { times, warnings } = f.motion;
        const timing = times.length === 1 ? "首帧" : times.map(t => t.toFixed(2)).join("/") + " 秒";
        const alerts = warnings.map(w => w.time.toFixed(2) + " 秒可能" + w.reason).join("、");
        return `图${i + 1}=机位 index ${f.index}（${timing}${alerts ? "，" + alerts : ""}）`;
    }).join("，");
    const visual = frames.length
        ? `以下为实际摄影机取景，同一机位按从左到右再从上到下的时间顺序，左上角数字为秒。图片顺序：${frameMap}。检查头顶和视线留白、遮挡、切头、背景线穿头、亮窗抢眼、手脸穿插及对话轴线。若有连续画面，逐格比较表情和手势、主体漂移、越轴、变焦和运镜突跳，指出具体机位和秒数。只依据采样和轨迹判断，不推断帧间细节。勿把预演人偶的外观当作灯光故障。`
        : "尚无可评估的画面，先生成搭景方案。";
    const task = stage === "plan"
        ? "按需求搭建或调整。能沿用的道具与机位保持原样。列出主要观察，plan 中放搭景数据。"
        : stage === "adjust"
            ? "逐图验收刚才的结果，不要再次执行搭景请求。只对仍可见的问题做一次必要的微调。仅允许 cameraUpdates、lightUpdates、updates，优先修机位，禁止新增内容，禁止改动未出现在图片中的机位。"
            : "这是修正后的最终取景。只复检，简要说明改善与仍存在的问题。禁止继续修改，plan 必须为空对象。";
    return directorAgentPrompt(scene, [
        input.instruction, multi, visual, task,
        '返回严格 JSON，格式为 {"assessment":"中文简短说明，具体到画面，最多150字","plan":{}}。把上文的搭景字段放到 plan 内，无需改动则留空。输出时不要写 Markdown。',
    ].filter(Boolean).join("\n"), input.selectedIds, frames.map(f => f.cameraId));
}

function readReview(answer: string) {
    const value = decodeDirectorPlan(answer) as { assessment?: unknown; plan?: unknown } | null;
    if (!value || typeof value.assessment !== "string" || !value.assessment.trim() ||
        !value.plan || typeof value.plan !== "object" || Array.isArray(value.plan)) {
        throw new Error("模型没有返回有效的画面检查结果，本次未写入场景。");
    }
    const plan = Object.fromEntries(Object.entries(value.plan).filter(([key, field]) =>
        !["lights", "updates", "lightUpdates", "objects", "cameras", "cameraUpdates"].includes(key) || !Array.isArray(field) || field.length));
    return { note: value.assessment.trim().slice(0, 500), plan };
}

function checkCorrections(plan: Record<string, unknown>, frames: DirectorReviewFrame[]) {
    const allowed = ["cameraUpdates", "lightUpdates", "updates"];
    if (Object.keys(plan).some(key => !allowed.includes(key))) throw new Error("复检时收到了额外搭景请求，本次未写入场景。");
    if (Array.isArray(plan.cameraUpdates) && plan.cameraUpdates.some(change => !frames.some(f => f.index === change?.index))) {
        throw new Error("复检试图修改未拍摄的机位，本次未写入场景。");
    }
}

// Only return a candidate. The caller owns session lifetime, undo and the single final commit.
export async function runDirectorAgent(input: Input): Promise<DirectorReview> {
    const { source, check, status, generate } = input;
    const notes: string[] = [];
    async function capture(scene: DirectorScene) {
        check();
        const ids = reviewCameraIds(scene, source, input.selectedIds);
        const analyses = ids.map(id => reviewDirectorMotion(scene, id, input.dynamic));
        const samples = analyses.flatMap((motion, i) => motion.times.map(time => ({ time, id: ids[i] })));
        status(`正在拍摄 ${ids.length} 个机位 · ${samples.length} 帧…`);
        const files = await input.capture(scene, samples.map(s => s.id), samples.map(s => s.time));
        check();
        if (files.length !== samples.length || files.some(file => !file?.size)) throw new Error("机位画面不完整，本次未写入场景。");
        let offset = 0;
        return ids.map((cameraId, i) => {
            const motion = analyses[i];
            const images = files.slice(offset, offset + motion.times.length);
            offset += motion.times.length;
            const index = scene.cameras.findIndex(c => c.id === cameraId);
            return { cameraId, index, name: scene.cameras[index].name, file: images[0], images, motion };
        });
    }
    async function inspect(scene: DirectorScene, frames: DirectorReviewFrame[], stage: "plan" | "adjust" | "verify") {
        check();
        status(stage === "plan" ? (frames.length ? "第 1 轮 · 看图调度…" : "第 1 轮 · 正在搭景…") :
            stage === "adjust" ? "第 2 轮 · 检查表演、构图与运镜…" : "第 3 轮 · 复检修正结果…");
        const response = await generate(reviewPrompt(scene, input, frames, stage), frames, stage === "plan");
        check();
        const { note, plan } = readReview(response);
        notes.push(note);
        if (!Object.keys(plan).length) return scene;
        if (stage === "verify") throw new Error("最终复检仍返回了修改指令，本次未写入场景。");
        if (stage === "adjust") checkCorrections(plan, frames);
        return applyDirectorPlan(scene, plan, true);
    }
    check();
    if (!input.visual) {
        status("搭景中…");
        const request = input.multi ? input.instruction + "\n自动规划多机位，用 cameras 添加不同景别。保留主机位，不重复添加。" : input.instruction;
        const answer = await generate(directorAgentPrompt(source, request, input.selectedIds), [], true);
        check();
        return { scene: applyDirectorPlan(source, decodeDirectorPlan(answer), true), frames: [], notes };
    }

    const original = source.objects.length ? await capture(source) : [];
    const staged = await inspect(source, original, "plan");
    if (staged === source) {
        if (!original.length) throw new Error("画面为空且没有可执行的搭景方案。");
        return { scene: source, frames: original, notes };
    }
    const first = await capture(staged);
    const adjusted = await inspect(staged, first, "adjust");
    if (adjusted === staged) return { scene: staged, frames: first, notes };
    const final = await capture(adjusted);
    await inspect(adjusted, final, "verify");
    return { scene: adjusted, frames: final, notes };
}
