import { expect, test } from "bun:test";
import { createCanvasRun } from "@/pages/canvas/canvas-assistant-recovery";
import { liveNativeDispatch } from "@/pages/canvas/assistant-live-native";
import { nativeTurnNodes, nativeTurnStage } from "@/pages/chat/chat-native-drafts";
import { crewProgress, nativeCrewJobs } from "@/pages/canvas/canvas-crew-media";
import { crewRows } from "@/pages/canvas/canvas-crew-jobs";
import type { AgentTurnEnd, AssistantTurn } from "@/services/api/agent-assistant";
import type { CanvasNodeData } from "@/types/canvas";

function scene(more: Partial<AgentTurnEnd> = {}) {
    const selected = { image: { model: "local-pippit::图片模型 2.5 Pro", size: "16:9", resolution: "2K", modelParams: { effort: "low" } } };
    const end: AgentTurnEnd = { type: "turn_end", sessionId: "session", turnId: "t", agentMode: "super", nativeMedia: selected,
        reply: "节点已创建。", error: null, cancelled: false, toolCalls: [], permissionMode: "canvas",
        nativeExecution: { kind: "image", nodeIds: ["image"], prompts: ["晨雾"] },
        change: { revisionBefore: 2, revisionAfter: 3, createdNodeIds: ["image"], updatedNodeIds: [], createdEdgeIds: [] }, ...more };
    const controller = new AbortController();
    const run = Object.assign(createCanvasRun(), { sessionId: "session", requestId: "r", controller, pendingAgentMode: "super" as const,
        recovery: { turnId: "t", sessionId: "session", knownTurnIds: [], text: "生成一张晨雾", selectedNodeIds: [] } });
    const grant = () => liveNativeDispatch("canvas", run, end, selected, controller, "r");
    const turn = { ...end, userText: run.recovery.text, selectedNodeIds: [] } as unknown as AssistantTurn;
    const node = { id: "image", type: "image", metadata: { prompt: "晨雾" } } as CanvasNodeData;
    return { run, grant, turn, node, controller };
}

test("only a fresh local turn can give the resolved node one dispatch, even after StrictMode remount", () => {
    const { grant, run, node, turn } = scene();
    const ticket = grant()!;
    expect(ticket).toBeDefined();
    run.turns = [turn];
    const ready = nativeTurnNodes("canvas", turn, [node], [], ticket);
    expect(nativeTurnStage(ready, true)?.state).toBe("working");
    expect(nativeCrewJobs(ready, true)[0]?.state).toBe("working");
    expect(ready[0].automatic?.claim()).toBe(true);
    expect(nativeTurnNodes("canvas", turn, [node], [], ticket)[0].automatic?.claim()).toBe(false);
    expect(nativeTurnNodes("canvas", turn, [node])[0].automatic).toBeUndefined();
    expect(nativeTurnNodes("another", turn, [node], [], ticket)[0].automatic).toBeUndefined();
});

test("stop, stale request, another model, other session, read-only, invalidated and unsuccessful receipts cannot auto-submit", () => {
    for (const patch of [{ error: "failed" }, { cancelled: true }, { continuationId: "job" },
        { sessionId: "other" }, { turnId: "other" }, { permissionMode: "read-only" as const }, { proposalsInvalidated: true },
        { change: null }, { nativeExecution: undefined }, { nativeMedia: { image: { model: "local-pippit::other" } } },
        { nativeMedia: { image: { model: "local-pippit::图片模型 2.5 Pro", size: "1:1" } } }]) {
        expect(scene(patch).grant()).toBeUndefined();
    }
    const stopped = scene();
    stopped.controller.abort();
    expect(stopped.grant()).toBeUndefined();
    const history = scene();
    history.run.requestId = "new";
    expect(history.grant()).toBeUndefined();
});

test("an edited prompt, locked node or superseding instruction voids pending execution", () => {
    const { grant, run, node, turn } = scene();
    const ticket = grant()!;
    run.turns = [turn];
    for (const patch of [{ prompt: "用户改了" }, { locked: true }, { storageKey: "filled" }]) {
        const edited = { ...node, metadata: { ...node.metadata, ...patch } };
        expect(nativeTurnNodes("canvas", turn, [edited], [], ticket)[0].automatic).toBeUndefined();
    }
    const draft = nativeTurnNodes("canvas", turn, [node], [], ticket)[0];
    run.requestId = "different";
    expect(draft.automatic?.claim()).toBe(false);
});

import { currentMediaCopy } from "@/pages/canvas/assistant-media-copy";

test("completed jobs retire the old local generation instructions while retaining the creative note, parameters and quoted prompt", () => {
    const text = "已创建唯一的图片节点「晨光投递」，完整提示词已写入画布，目前待生成。\n\n请在 Chat 的本机生成卡中核对并确认：\n" +
        "- 模型：小云雀 CLI\n- 画幅：16:9\n- 分辨率：2K\n未切换模型，尚未提交生成。确认一次即可。\n近景用金色的逆光。\n" +
        "\x60\x60\x60text\n门牌上写着尚未提交生成。\n\x60\x60\x60";
    const done = currentMediaCopy(text, { state: "done", label: "已回填画布" });
    expect(done).toContain("完整提示词已写入画布。");
    expect(done).toContain("小云雀 CLI");
    expect(done).toContain("近景用金色的逆光");
    expect(done).not.toMatch(/目前待生成|确认一次|核对并确认|未切换模型，尚未/);
    expect(done).toContain("门牌上写着尚未提交生成");
    expect(currentMediaCopy(text, undefined)).toBe(text);
    expect(currentMediaCopy(text, { state: "waiting", label: "等待确认生成" })).toBe(text);
    expect(currentMediaCopy("尚未提交生成，请点击生成。", { state: "working", label: "生成中" })).toBe("");
    expect(currentMediaCopy("请确认第 2 镜的构图。", { state: "done", label: "已回填画布" })).toContain("确认第 2 镜");
});

test("independent reviewed images can start together, damaged drafts cannot leave the rest pretending to work", () => {
    const ids = ["image","image2"];
    const {grant, run, node, turn} = scene({
        nativeExecution: {kind:"image", nodeIds:ids, prompts:["晨雾", "车尾"]},
        change: {revisionBefore:2, revisionAfter:3, createdNodeIds:ids, updatedNodeIds:[], createdEdgeIds:[]},
    });
    run.turns = [turn];
    const dispatch = grant()!;
    const next = { ...node, id:"image2", metadata:{prompt:"车尾"} };
    const jobs = (nodes:CanvasNodeData[]) => nativeCrewJobs(nativeTurnNodes("canvas",turn,nodes,[],dispatch),true);
    expect(jobs([next,node]).map(row => [row.nodeId,row.state])).toEqual([["image2","working"],["image","working"]]);
    expect(jobs([next]).some(row => row.state === "working")).toBe(false);
    expect(jobs([next,{...node,metadata:{prompt:"修改过的版本"}}]).some(row => row.state === "working")).toBe(false);
    const task = { id:"123", kind:"image" as const, model:"图片模型 2.5 Pro", provider:"pippit" as const, assistantTurnId:"t" };
    const waiting = {...node,metadata:{...node.metadata,nativeCreation:{...task,state:"running" as const}}};
    expect(jobs([waiting,next]).map(row => row.state)).toEqual(["waiting","working"]);
    const failed = {...node,metadata:{...node.metadata,nativeCreation:{...task,state:"failed" as const}}};
    expect(jobs([failed,next]).map(row => row.state)).toEqual(["issue","working"]);
});

function batch(provider = "pippit") {
    const ids = ["a", "b", "c", "d"], prompts = ["风", "车", "雾", "云"];
    const selected = { image: { model: "local-" + provider + "::studio" } };
    const { run, node, turn, controller } = scene({ nativeMedia: selected,
        creativeReview: { phase: "images", sourceTurnId: "prompts" },
        nativeExecution: { kind: "image", nodeIds: ids, prompts },
        change: { revisionBefore: 2, revisionAfter: 3, createdNodeIds: ids, updatedNodeIds: [], createdEdgeIds: [] },
    });
    run.turns = [turn];
    const ticket = liveNativeDispatch("canvas", run, turn as unknown as AgentTurnEnd, selected, controller, "r")!;
    const nodes = ids.map((id, i) => ({ ...node, id, metadata: { prompt: prompts[i] } } as CanvasNodeData));
    const drafts = () => nativeTurnNodes("canvas", turn, [...nodes].reverse(), [], ticket);
    const active = () => drafts().filter(d => d.automatic && !d.automatic.queueReason).map(d => d.node.id).sort();
    return { nodes, drafts, active, controller };
}

test("all approved independent shots can start before any of their results arrive", () => {
    const { nodes, drafts, active, controller } = batch();
    const run = { id: "job-a", kind: "image", model: "studio", provider: "pippit", assistantTurnId: "t", sourceMedia: "", state: "pending" } as const;
    expect(active()).toEqual(["a", "b", "c", "d"]);
    nodes[1].metadata!.nativeCreation = { ...run, id: "job-b", state: "submitting" };
    expect(active()).toEqual(["a", "c", "d"]);
    nodes[0].metadata!.nativeCreation = run;
    expect(active()).toEqual(["c", "d"]);
    const jobs = () => nativeCrewJobs(drafts(), true);
    expect(crewProgress(jobs())?.state).toBe("working");
    expect(crewRows(jobs())[0].label).toMatch(/4 项进行中.*0\/4/);
    nodes[1].metadata = { ...nodes[1].metadata, status: "success", storageKey: "resource:second",
        nativeCreation: { ...run, id: "job-b", state: "completed" }, externalCreation: { provider: "pippit", runId: "job-b" } };
    expect(active()).toEqual(["c", "d"]);
    expect(crewRows(jobs())[0].label).toContain("完成 1/4");
    nodes[2].metadata!.nativeCreation = { ...run, id: "job-c", state: "failed" };
    expect(active()).toEqual(["d"]);
    expect(crewRows(jobs())[0].label).toContain("1 项受阻");
    const last = drafts().find(d => d.node.id === "d")!;
    controller.abort();
    expect(last.automatic?.claim()).toBe(false);
    expect(active()).toEqual([]);
});

test("a local queue is separate from in-flight work, and duration spans the whole batch", () => {
    const { nodes, drafts } = batch();
    for (const [index,node] of nodes.entries()) {
        node.metadata!.nativeCreation = {id:"job-"+index,provider:"pippit",kind:"image",assistantTurnId:"t",
            model:"studio",sourceMedia:"",state:"running",localQueue:true,startedAt:1000+index};
    }
    const rows = () => crewRows(nativeCrewJobs(drafts(),true));
    expect(rows()[0].state).toBe("queued");
    expect(nativeTurnStage(drafts(),true)).toMatchObject({state:"waiting",label:"本机排队中"});
    nodes[0].metadata!.nativeCreation!.localQueue = false;
    expect(rows()[0].label).toMatch(/等待渠道返回.*3 项排队.*0\/4/);
    expect(nativeTurnStage(drafts(),true)).toMatchObject({state:"working",label:"生成中"});
    for (const [index,node] of nodes.entries()) {
        const run = node.metadata!.nativeCreation!;
        node.metadata = {status:"success", storageKey:"resource:"+index, externalCreation:{provider:run.provider,runId:run.id},
            nativeCreation:{...run,state:"completed",localQueue:undefined,completedAt:5000-index}};
    }
    expect(nativeTurnStage(drafts(),true)).toMatchObject({state:"done",startedAt:1000,completedAt:5000});
});

test("unresolved costs, uncertain receipts, replaced outputs and unrelated runs cannot open another slot", () => {
    const { nodes, active } = batch();
    const run = { id: "job-a", kind: "image", model: "studio", provider: "pippit", assistantTurnId: "t", sourceMedia: "" } as const;
    for (const patch of [{ state: "awaiting_confirmation" }, { state: "running", needsConfirmation: true },
        { state: "interrupted" }, { state: "completed" }, { state: "failed", canRetrieve: true },
        { state: "pending", model: "other" }, { state: "running", assistantTurnId: "prior" }] as const) {
        nodes[0].metadata!.nativeCreation = { ...run, ...patch };
        expect(active()).toEqual([]);
    }
});

test("only a shared browser tab waits for the previous receipt before starting the next image", () => {
    for (const provider of ["pippit", "dreamina", "lovart", "libtv"]) expect(batch(provider).active()).toEqual(["a", "b", "c", "d"]);
    for (const provider of ["gemini-web", "google-flow"] as const) {
        const { active, nodes } = batch(provider);
        expect(active()).toEqual(["a"]);
        const run = { id:"first", provider, kind:"image", assistantTurnId:"t", model:"studio", sourceMedia:"" } as const;
        nodes[0].metadata!.nativeCreation = { ...run, state:"running" };
        expect(active()).toEqual([]);
        nodes[0].metadata = { status:"success", storageKey:"resource:first", nativeCreation:{...run,state:"completed"},
            externalCreation:{provider,runId:"first"} };
        expect(active()).toEqual(["b"]);
    }
});

test("a video of a reviewed shot must use exactly the approved local image and may never silently lose it", () => {
    const frames = [{nodeId:"frame",resourceId:"approved"}];
    for (const provider of ["pippit","lovart"] as const) {
        const selected = {video:{model:"local-"+provider+"::camera"}};
        const { run, node, turn, controller } = scene({nativeMedia:selected, creativeReview:{phase:"video",sourceTurnId:"pictures",frames},
            nativeExecution:{kind:"video",nodeIds:["image"],prompts:["晨雾"],frames}});
        run.turns = [turn];
        const dispatch = liveNativeDispatch("canvas",run,turn as unknown as AgentTurnEnd,selected,controller,"r")!;
        const film = {...node,type:"video"} as CanvasNodeData;
        const pic = {...node,id:"frame",metadata:{status:"success",storageKey:"resource:approved",
            externalCreation:{provider,runId:"source"}}} as CanvasNodeData;
        const get = (other?: CanvasNodeData) => nativeTurnNodes("canvas", turn, other ? [film,other] : [film], [], dispatch)[0];
        expect(get(pic).automatic?.reference).toEqual(provider === "lovart" ?
            {firstFrame:{jobId:"source",resourceId:"approved"}} : {referenceResourceId:"approved"});
        expect(get().automatic).toBeUndefined();
        expect(get({...pic,metadata:{...pic.metadata,storageKey:"resource:different"}}).automatic).toBeUndefined();
        expect(get().missingFrame).toBe(true);
    }
});
