import { expect, test } from "bun:test";
import { apply, delta, verifyEngine, type Live } from "@/components/canvas/previs/live";
import type { Studio } from "@/components/canvas/previs/session";
import type { StudioDocument } from "@/lib/canvas/previs-project";

const scene = { version: 1, view: {}, objects: [{ id: "manual" }], life: { tracks: [{ id: "walk" }] } } as StudioDocument;
const next = { ...scene, life: { tracks: [{ id: "walk", clips: [1] }] } };

test("增量返修只发送变化的完整轨道，显式删除使用 ID", () => {
    expect(delta(scene, next)).toEqual({ tracks: next.life.tracks });
    expect(delta(scene, { ...scene, objects: [], life: {} })).toEqual({ removeObjects: ["manual"], removeTracks: ["walk"] });
});

test("逐步提交带现场版本，冲突与取消都不能覆盖手动修改", async () => {
    const commands: Parameters<Live["run"]>[0][] = [];
    let document = scene;
    const live: Live = { async run(command) {
        commands.push(command);
        if (command.op === "apply") document = next;
        return { revision: document === scene ? 3 : 4, result: document };
    } };
    const studio = { live } as Studio;
    const controller = new AbortController();
    expect(await apply(studio, scene, next, "表演", controller.signal)).toEqual(next);
    expect(commands[1]).toEqual({ op: "apply", args: { tracks: next.life.tracks }, label: "表演", baseRevision: 3 });
    await expect(apply(studio, scene, next, "冲突", controller.signal)).rejects.toThrow("现场已被编辑");
    controller.abort();
    await expect(apply(studio, next, scene, "取消", controller.signal)).rejects.toMatchObject({ name: "AbortError" });
    expect(commands.filter(c => c.op === "apply")).toHaveLength(1);
});

test("原生编译和增量合并依次呈现演员、布景、动作和机位，摄影不重建表演", async () => {
    const { Rehearsal } = await import("@/components/canvas/previs/live");
    const { compile } = await import("../previs/TrumanMap/src/studioCompile");
    const { applyPatch } = await import("../previs/TrumanMap/src/livePatch");
    const { createSceneDocument } = await import("../previs/TrumanMap/src/sceneDocument");
    const [plan, design, acting, cinematography] = await Promise.all(
        ["trumanmap-director", "scene-designer", "acting-director", "cinematography"]
            .map(name => Bun.file(new URL("../previs/" + name + "/references/example.json", import.meta.url)).json()),
    );
    let document = createSceneDocument();
    let revision = 0;
    const writes: string[][] = [];
    const live: Live = { async run(command) {
        if (command.op === "apply") {
            expect(command.baseRevision).toBe(revision);
            writes.push(Object.keys(command.args!));
            document = applyPatch(document, command.args);
            revision++;
        }
        return { revision, result: structuredClone(document) };
    } };
    const run = new Rehearsal({ live, compile } as unknown as Studio, new AbortController().signal, document);
    const prepared = { version: 1 as const, plan };
    await run.step("总导演", prepared);
    expect(document.objects.length).toBe(plan.cast.length);
    expect(document.cameras?.length ?? 0).toBe(0);
    await run.step("场景设计师", { ...prepared, scene: design });
    expect(document.objects.length).toBeGreaterThan(plan.cast.length);
    expect(document.life?.tracks?.length ?? 0).toBe(0);
    Object.assign(plan, { actions: acting.actions, cast: acting.cast, setting: design.setting });
    await run.step("表演导演", { ...prepared, scene: design, acting });
    const tracks = document.life?.tracks;
    expect(tracks?.length).toBeGreaterThan(0);
    plan.shots = cinematography.shots;
    await run.step("摄影指导", { ...prepared, scene: design, acting, cinematography });
    expect(writes[3]).toEqual(["cameras"]);
    expect(document.life?.tracks).toEqual(tracks);
    expect(document.cameras?.length).toBeGreaterThan(0);
});

test("咖啡馆双人戏避开座客，全景面向演员，伸手不挤占下一句台词", async () => {
    const { compile } = await import("../previs/TrumanMap/src/studioCompile");
    const plan = {
        version: 1 as const, title: "交接", setting: "咖啡馆", format: "16:9" as const, duration: 4,
        cast: [{ name: "甲" }, { name: "乙" }],
        actions: [
            { who: "甲", do: "伸手", face: "乙", at: 0, seconds: 1.5 },
            { who: "甲", do: "说话", line: "给你。", face: "乙", at: 1.5, seconds: 2.5 },
            { who: "乙", do: "站着", face: "甲", at: 0, seconds: 4 },
        ],
        shots: [{ size: "全景", angle: "平视", move: "固定", start: 0, seconds: 4 }],
    };
    const { document } = await compile({ plan, scene: { stageId: "cafe" } });
    const [a, b] = plan.cast.map(c => document.objects.find(o => o.name === c.name)!);
    expect(b.position.x - a.position.x).toBeGreaterThan(1.4);
    const view = document.cameras![0].shots![0].frame;
    expect(view.target.z).toBeCloseTo(a.position.z);
    expect(view.position.z - view.target.z).toBeLessThan(5);
    const clips = document.life!.tracks!.find(t => t.objectId === a.id)!.clips!;
    const reach = clips.find(c => c.name === "伸手")!;
    expect((reach.sourceOut - reach.sourceIn) / reach.rate).toBeCloseTo(1.5);
    expect(clips.find(c => c.name.includes("给你"))?.start).toBe(1.5);
});


test("工作台拒绝不匹配的编辑器，旧版工程仍可由 P1 打开", async () => {
    const live = (engine: string): Live => ({ async run({ op }) {
        expect(op).toBe("capabilities");
        return { result: { engine } };
    } });
    await expect(verifyEngine(live("TrumanMap P0"))).rejects.toThrow("需要 TrumanMap P1");
    await verifyEngine(live("TrumanMap P1"));
});

test("P1 表演在保存重开后保留，返回无表演版本时清空旧动作", async () => {
    const { packWork, unpackWork, sameScene } = await import("@/lib/canvas/previs-project");
    const { applyPatch } = await import("../previs/TrumanMap/src/livePatch");
    const { createSceneDocument } = await import("../previs/TrumanMap/src/sceneDocument");
    const original = createSceneDocument();
    const document = { ...original, stage: { cinema: true, acts: [], parts: [], origin: 5 } };
    const reopened = unpackWork(packWork({ document, notes: [] })).document;
    expect(reopened.stage).toEqual(document.stage);
    expect(sameScene(original, reopened)).toBe(false);
    const reset = applyPatch(document, JSON.parse(JSON.stringify(delta(reopened, original))));
    expect(reset.stage).toEqual({ cinema: false, acts: [], parts: [] });
});
