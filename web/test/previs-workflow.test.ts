import { afterEach, beforeEach, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { finish, fromPlan, prepare, revise, type Media, type RunOptions } from "@/components/canvas/previs/workflow";
import { previsModels } from "@/components/canvas/previs/workflow-model";
import { createModelChannel, defaultConfig, useConfigStore } from "@/stores/use-config-store";
import { reviewFrames } from "../previs/workflow/index.mjs";

const original = { fetch: globalThis.fetch, config: useConfigStore.getState().config };
const config = {
    ...defaultConfig,
    channels: [createModelChannel({
        id: "fixture", name: "Fixture", apiKey: "synthetic", baseUrl: "https://fixture.invalid/v1",
        models: ["language", "vision", "off"], disabledModels: ["off"],
        modelProfiles: ["language", "vision", "off"].map(model => ({
            model, capability: "text" as const, protocol: "chat-completion" as const,
            capabilityConfig: { version: 1, text: { references: {
                maxImages: model === "language" ? 0 : 4, promptMaxChars: 32000, maxImageBytes: 4096, maxVideos: 0, maxVideoBytes: 0,
            } } },
        })),
    })],
    textModel: "fixture::language", mediaReviewModel: "fixture::vision",
};
const input = { script: "小满与陈叔", format: "16:9", duration: 14 };
const options = (): RunOptions => ({ model: config.textModel, visionModel: config.mediaReviewModel, signal: new AbortController().signal, progress: () => {} });
const fixture = async (file: string) => JSON.parse(await readFile(new URL("../previs/" + file + ".json", import.meta.url), "utf8"));
const frameUrl = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR3gAAAAASUVORK5CYII=";
const emptyMedia: Media = { fps: 24, actualDuration: 14, frames: [], assets: [], notes: [], evidence: [] };
const pass = { version: 1, status: "pass", issues: [], unchecked: [] };
type Call = { model: string; system: string; data: {input: Record<string, any>; feedback: {message: string}[]}; images: string[] };
let calls: Call[] = [];
let respond: (call: Call, count: number) => unknown;
beforeEach(() => {
    useConfigStore.setState({ config });
    calls = [];
    respond = () => { throw new Error("Unexpected model call"); };
    globalThis.fetch = (async (_, init) => {
        const { messages, model } = JSON.parse(String(init?.body));
        const raw = messages.at(-1).content;
        const data = JSON.parse(typeof raw === "string" ? raw : raw[0].text);
        const images = typeof raw === "string" ? [] : raw.slice(1).map((p: any) => p.image_url.url);
        const call = { model, system: messages[0].content, data, images };
        calls.push(call);
        const answer = await respond(call, calls.length);
        const content = typeof answer === "string" ? answer : JSON.stringify(answer);
        return Response.json({ choices: [{ message: { content } }] });
    }) as typeof fetch;
});

afterEach(() => {
    globalThis.fetch = original.fetch;
    useConfigStore.setState({ config: original.config });
});

test("六阶段通过产品模型服务，复核按图片限制分批，草稿不触发视频请求", async () => {
    const models = previsModels(config);
    expect(models.models.map(m => m.value)).toEqual([config.textModel, config.mediaReviewModel]);
    expect(models.visionModels.map(m => m.value)).toEqual([config.mediaReviewModel]);
    const order = ["trumanmap-director", "scene-designer", "acting-director", "cinematography"];
    respond = (_, i) => i <= 4 ? fixture(order[i - 1] + "/references/example") : i <= 8 ? pass : fixture("video-director/references/example");
    const steps: string[] = [];
    const prepared = await prepare(input, { ...options(), stages: await fixture("scene-designer/references/stages") }, async phase => {
        steps.push(phase + calls.length);
    });
    expect(steps).toEqual(["总导演1", "场景设计师2", "表演导演3", "摄影指导4"]);
    const frames = reviewFrames(prepared.plan, 24).flatMap(row => row.frames.map(frame => ({ shot: row.shot, frame, url: frameUrl })));
    const { review, drafts } = await finish(prepared, { ...emptyMedia, frames }, { ...options(), drafts: true });
    expect(calls.map(c => c.model)).toEqual(["language", "language", "language", "language", "vision", "vision", "vision", "vision", "language"]);
    for (const call of calls.filter(c => c.model === "vision")) {
        expect(call.images).toHaveLength(3);
        expect(new Set(call.data.input.attachments.map((f: { shot: number }) => f.shot)).size).toBe(1);
    }
    expect(calls.every(c => c.system.includes("additionalProperties"))).toBe(true);
    expect(calls.filter(c => c.model === "vision").flatMap(c => c.images)).toEqual(frames.map(f => f.url));
    expect(calls.filter(c => c.model === "vision").flatMap(c => c.data.input.attachments)).toEqual(frames.map(({shot, frame}) => ({shot, frame})));
    expect(JSON.stringify(calls.at(-1)!.data)).not.toContain("base64");
    expect(review.status).toBe("unverified"); // Missing geometric evidence cannot be erased by a visual pass.
    expect(drafts?.mode).toBe("draft");
    expect(drafts?.subtitles).toHaveLength(2);
});

test("无模型时仍可独立复核，数值缺口及视觉缺口都保留", async () => {
    const prepared = fromPlan(await fixture("trumanmap-director/references/example"));
    const evidence = [{ shot: 3, frame: 244, who: "陈叔", contact: true, footY: 0.8, surfaceY: 1, headTop: -0.04, visible: true }];
    const { review } = await finish(prepared, { ...emptyMedia, evidence }, { ...options(), model: "", visionModel: "", drafts: false });
    expect(calls).toHaveLength(0);
    expect(review.issues.map(issue => [issue.shot, issue.frame, issue.owner])).toEqual([[3,244,"scene-designer"],[3,244,"cinematography"]]);
    expect(review.unchecked.some(note => note.includes("视觉"))).toBe(true);
    expect(review.unchecked.some(note => note.includes("测量"))).toBe(true);
});

test("竖屏单镜返修只调用摄影指导，忽略其他镜头的修改请求，保留原版", async () => {
    const original = fromPlan(await fixture("接入用例/面包店-导演计划"));
    respond = () => fixture("接入用例/竖屏改镜/cinematography");
    const change = { scope: "camera" as const, shots: [3,4], lockedShots: [3], direction: "拉远", script: "" };
    const result = await revise(original, change, options());
    expect(calls).toHaveLength(1);
    expect(calls[0].data.input.lockedShots).toEqual([1,2,3]);
    expect(result.plan.shots.slice(0,3)).toEqual(original.plan.shots.slice(0,3));
    expect(result.plan.shots[3].move).toBe("拉");
    expect(original.plan.shots[3].move).toBe("固定");
    await expect(revise(original, { ...change, shots: [3] }, options())).rejects.toThrow("锁定");
    expect(calls).toHaveLength(1);
});

test("总导演局部修改不能改写跨锁镜动作，格式错误反馈仅重试一次", async () => {
    const prepared = fromPlan(await fixture("trumanmap-director/references/example"));
    const change = { scope: "plan" as const, shots: [2], lockedShots: [1], direction: "测试", script: "" };
    respond = () => {
        const invalid = structuredClone(prepared.plan);
        invalid.actions[1].seconds = 3.6; // original action spans both shots
        return invalid;
    };
    await expect(revise(prepared, change, options())).rejects.toThrow("锁定镜头");
    expect(calls).toHaveLength(2);
    expect(calls[1].data.feedback[0].message).toContain("锁定镜头");
});

test("共享布景有锁镜时在请求前拦截，表演局部返修保留其他镜头的节拍", async () => {
    const plan = await fixture("trumanmap-director/references/example");
    const acting = await fixture("acting-director/references/example");
    const prepared = { ...fromPlan(plan), acting };
    const change = { shots: [4], lockedShots: [1], direction: "结尾转身", script: "" };
    await expect(revise(prepared, { ...change, scope: "scene" }, options())).rejects.toThrow("共享");
    expect(calls).toHaveLength(0);
    respond = () => {
        const result = structuredClone(acting);
        result.cues[0].beat = "不得写入";
        result.cues[3].beat = "结尾转身";
        return result;
    };
    const updated = await revise(prepared, { ...change, scope: "acting" }, options());
    expect(updated.acting?.cues.slice(0, 3)).toEqual(acting.cues.slice(0, 3));
    expect(updated.acting?.cues[3].beat).toBe("结尾转身");
    expect(calls).toHaveLength(1);
});

test("缺失抽帧不能标为通过，不接受附图之外的复核问题", async () => {
    const prepared = fromPlan(await fixture("trumanmap-director/references/example"));
    const media = { ...emptyMedia, frames: [{shot:1, frame:0, url:frameUrl}] };
    respond = (_, i) => i === 1 ? { ...pass, status: "revise", issues: [{shot:1,frame:1,owner:"host",problem:"不可见",fix:"复查"}] } : pass;
    const { review } = await finish(prepared, media, { ...options(), drafts: false });
    expect(calls[1].data.feedback[0].message).toContain("本批实际附图");
    expect(review.unchecked.some(note => note.includes("实际画面"))).toBe(true);
    expect(review.status).toBe("unverified");
});

test("取消和传输失败不重复提交", async () => {
    const signal = AbortSignal.abort();
    await expect(prepare(input, { ...options(), signal })).rejects.toMatchObject({ name: "AbortError" });
    expect(calls).toHaveLength(0);
    respond = () => { throw new Error("断线"); };
    await expect(prepare(input, options())).rejects.toThrow();
    expect(calls).toHaveLength(1);
});

test("本地草稿基于当前镜头、跨镜动作与真实引用生成，整场视频只做剪辑参考", async () => {
    const { localDrafts } = await import("@/components/canvas/previs/workflow-local");
    const plan = await fixture("trumanmap-director/references/example");
    plan.shots[1].move = "拉";
    const review = { version: 1 as const, status: "unverified" as const, issues: [], unchecked: ["未做视觉复核"] };
    const result = await localDrafts(plan, review, [
        { id: "first", kind: "clip", shot: 1 },
        { id: "still", kind: "frame", shot: 2 },
        { id: "stage", kind: "scene", label: "站台" },
        { id: "small", kind: "character", label: "小满" },
        { id: "unknown", kind: "character", label: "人物参考" },
        { id: "whole", kind: "previs" },
    ], "低饱和");
    expect(calls).toHaveLength(0);
    expect(result.source).toBe("local");
    expect(result.review).toEqual(review);
    expect(result.shots[0].continuityOut).toEqual(result.shots[1].continuityIn);
    expect(result.shots[1].prompt).toContain("低饱和");
    expect(result.shots[1].prompt).toContain("拉远镜头");
    expect(result.shots[1].prompt).toContain("从动作第 3.6 秒接续");
    expect(result.shots[1].prompt).toContain(plan.shots[1].line);
    expect(result.shots[1].references.map(r => r.id)).toEqual(["still","stage","small"]);
    expect(result.shots[1].context.map(r => r.id)).toEqual(["whole"]);
    expect(result.subtitles).toHaveLength(2);
    expect(result.subtitles[0]).toMatchObject({ start: 3.6, end: 6.8, speaker: "小满" });
});

test("预演跟随已选本机助手，只有能接收实际画面的渠道能复核，保留 API 选择", async () => {
    const { channelOptions } = await import("@/services/tool-generation/tool-channels");
    const status = { available: true, connected: true, detail: "", models: ["demo"] };
    const local = [
        ...channelOptions("antigravity", "text", status),
        ...channelOptions("codex", "text", status),
        ...channelOptions("codex", "text", { ...status, connected: false, models: ["offline"] }),
    ];
    const native = "local-codex::demo";
    const choice = previsModels({ ...config, assistantModel: native, mediaReviewModel: "" }, local);
    expect(choice.models.map(m => m.value)).toEqual(["local-antigravity::demo", native, config.textModel, config.mediaReviewModel]);
    expect(choice.visionModels.map(m => m.value)).toEqual([native, config.mediaReviewModel]);
    expect(choice.defaultModel).toBe(native);
    expect(choice.defaultVisionModel).toBe(native);
    expect(previsModels({ ...config, assistantModel: native }, local).defaultVisionModel).toBe(config.mediaReviewModel);
});
