import { expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";
import { generationHistoryPreviewStorageKey, HistoryTaskCard } from "@/components/canvas/canvas-generation-history-picker";
import {
    generationHistoryVideoSource, insertableCanvasGenerationHistoryTasks, localCreationHistoryTask, localCreationHistoryDetail, localCreationSourceNodes,
} from "@/lib/canvas/canvas-generation-history";
import { insertCanvasGenerationHistoryTask } from "@/pages/canvas/canvas-generation-orchestration";
import { HomeCreationLink, pendingCanvasCreations } from "@/pages/home/home-generation-activity";
import { HomeDashboard } from "@/pages/home/home-dashboard";
import { parseBackendGenerationResult } from "@/services/api/generation-task";
import { syncHomeCreation, getLocalCreationActivity, listLocalCreationHistory, type LocalCreationHistoryItem } from "@/services/api/local-creation-history";
import { resetAgentUiSession } from "@/services/api/agent-ui-session";
import { apiClient } from "@/services/api/request";
import { clearResourceMemoryCache, primeResourceBlobCache } from "@/services/resource-blob-cache";
import type { CanvasProject } from "@/stores/canvas/use-canvas-store";
import type { CanvasNodeData } from "@/types/canvas";

function saved(kind: LocalCreationHistoryItem["kind"], resourceId: string): LocalCreationHistoryItem {
    return {
        kind, resourceId, provider: "pippit", runId: "private-local-id-" + resourceId,
        createdAt: kind === "image" ? "2026-02-10T08:30:00Z" : "2026-02-10T08:35:00Z",
        prompt: "在天空飞翔", modelLabel: "电影模型", settings: { model: "private-model-id", ratio: "4:3", modelParams: { detail: "high" } },
    };
}

test("local history combines media with task results without double counting or mixing canvases", () => {
    const still = localCreationHistoryTask("canvas", saved("image","image-1"));
    const movie = localCreationHistoryTask("canvas", saved("video","video-1"));
    const other = localCreationHistoryTask("another", saved("image","image-2"));
    const mixed = insertableCanvasGenerationHistoryTasks([still, other, movie, still], { projectId:"canvas" });
    expect(mixed.map(task => task.id)).toEqual([movie.id, still.id]);
    expect(generationHistoryPreviewStorageKey(still)).toBe("resource:image-1");
    expect(generationHistoryVideoSource(movie)).toEqual({ storageKey: "resource:video-1", url: "" });
    const output = renderToStaticMarkup(<HistoryTaskCard task={movie} active selecting={false} onSelect={() => {}} />);
    expect(output).toContain("电影模型");
    expect(output).toContain("小云雀 CLI");
    expect(output).not.toContain("private-");
    const { localCreation: _, ...ordinary } = still;
    const task = { ...ordinary, id:"task", outputs:undefined, previewUrl:"/api/resources/image-1/file" };
    expect(insertableCanvasGenerationHistoryTasks([task, still], { projectId:"canvas" })).toHaveLength(1);
});

test("selecting a saved image reuses its local output and model settings, leaving prior nodes and tasks alone", async () => {
    const source = saved("image","image-1");
    const item = localCreationHistoryTask("canvas", source);
    const media = { id:"image-1", status:"ready", kind:"image", width:1024, height:768, mimeType:"image/jpeg", size:12345 };
    const detail = localCreationHistoryDetail(item, media);
    expect(parseBackendGenerationResult(detail).images?.[0]).toMatchObject({storageKey:"resource:image-1", bytes:12345, mimeType:"image/jpeg"});
    for (const bad of [{ id:"other" },{ kind:"video" },{ status:"pending" }]) {
        expect(() => localCreationHistoryDetail(item,{...media,...bad})).toThrow();
    }
    const oldNode = { id:"unrelated", metadata:{taskId:"old-task"} } as CanvasNodeData;
    const persisted: CanvasNodeData[][] = [];
    await insertCanvasGenerationHistoryTask({
        task:detail, projectId:"canvas", center:{x:0,y:0}, nodes:[oldNode], assets:[],
        readLiveNodes:()=>[oldNode], persist:async nodes=>{persisted.push(nodes)},
        ensureAsset:async () => ({assetId:"reused-image"}),
    });
    expect(persisted).toHaveLength(1);
    expect(persisted[0][0]).toEqual(oldNode);
    const inserted = persisted[0][1];
    expect(inserted.width / inserted.height).toBeCloseTo(4/3,1);
    expect(inserted.metadata?.storageKey).toBe("resource:image-1");
    expect(inserted.metadata?.assetId).toBe("reused-image");
    expect(inserted.metadata?.taskId).toBeUndefined();
    expect(inserted.metadata?.taskOutcome).toBeUndefined();
    expect(inserted.metadata?.imageHistory?.[0]?.taskId).toBeUndefined();
    expect(inserted.metadata?.externalCreation).toMatchObject({provider:"pippit",runId:source.runId,settings:source.settings});
});

test("a saved video reuses the existing file, its duration and original settings", async () => {
    const source = saved("video","movie");
    source.settings = { ...source.settings, durationSeconds: 5, ratio:"16:9" };
    const detail = localCreationHistoryDetail(localCreationHistoryTask("canvas", source),{
        id:"movie", status:"ready", kind:"video", width:1280, height:720, durationMs:4990, mimeType:"video/mp4", size:90000,
    });
    await primeResourceBlobCache("resource:movie", new Blob(["fixture"], {type:"video/mp4"}));
    try {
        const inserted = await insertCanvasGenerationHistoryTask({
            task: detail, projectId:"canvas", center:{x:0,y:0}, nodes:[], assets:[], readLiveNodes:()=>[],
            persist:async nodes=>{expect(nodes).toHaveLength(1)}, ensureAsset:async () => ({assetId:"saved-video"}),
        });
        expect(inserted.node.type).toBe("video");
        expect(inserted.node.metadata).toMatchObject({
            storageKey:"resource:movie", naturalWidth:1280, naturalHeight:720, durationMs:4990, bytes:90000, assetId:"saved-video",
            externalCreation:{provider:"pippit", runId:source.runId, settings:source.settings},
        });
        expect(inserted.node.metadata?.nativeCreation).toBeUndefined();
        expect(inserted.node.metadata?.taskId).toBeUndefined();
        expect(inserted.node.metadata?.taskOutcome).toBeUndefined();
    } finally {
        clearResourceMemoryCache();
    }
});

test("UI reads request only the selected page and lightweight status, rejecting stale canvas data", async () => {
    const previous = apiClient.defaults.adapter;
    resetAgentUiSession();
    try {
        const reads:string[] = [];
        apiClient.defaults.adapter = async config => {
            reads.push(`${config.method} ${config.url}`);
            let data: unknown;
            if (config.url === "/assistant/ui-session") {
                data = {token:"test",expiresAt:new Date(Date.now()+120000).toISOString()};
            } else {
                expect(config.headers.get("X-Catstv-Ui-Session")).toBe("test");
                if (config.url === "/assistant/local-creation/history") {
                    expect(config.params.pageSize).toBe(60);
                    data = {canvasId: "canvas", items: [saved("video","movie")], hasMore:true};
                } else {
                    expect(config.params).toEqual({canvasId:"canvas",view:"activity"});
                    data = {provider:"pippit",kind:"video",state:"pending"};
                }
            }
            return {status:200,statusText:"OK",data:{code:0,data},headers:{},config};
        };
        const controller = new AbortController();
        expect(await listLocalCreationHistory("canvas",2,controller.signal)).toMatchObject({canvasId:"canvas",hasMore:true});
        expect(await getLocalCreationActivity("canvas","job",controller.signal)).toMatchObject({state:"pending"});
        await expect(listLocalCreationHistory("other",1,controller.signal)).rejects.toThrow("所属画布");
        controller.abort();
        await expect(getLocalCreationActivity("canvas","job",controller.signal)).rejects.toThrow();
        expect(reads).toEqual([
            "post /assistant/ui-session","get /assistant/local-creation/history","get /assistant/local-creation/jobs/job",
            "get /assistant/local-creation/history",
        ]);
    } finally {
        apiClient.defaults.adapter = previous;
        resetAgentUiSession();
    }
});

test("home activity survives summary-only restart and links to the correct child even when an old image is visible", () => {
    const now = Date.UTC(2026,1,10,8,31,35);
    const run = {id:"private-local-run",startedAt:now-95000,kind:"video",provider:"pippit",model:"private-model-id",modelLabel:"电影模型",state:"pending"};
    const root = {id:"root",title:"云间之旅",nodes:[]};
    const child = {id:"child", workspaceProjectId:"root", title:"其他标题",canvasTitle:"第二幕", nodes:[{type:"image",metadata:{storageKey:"resource:still"}}]};
    const summary = {...child,summaryOnly:true,summaryPendingCreations:[{...run,nodeId:"node-03"}]};
    const active = {id:"node-03",type:"video", metadata:{nativeCreation:{...run,request:{prompt:"private-prompt"},detail:"private-error"}}};
    const live = {...child,nodes:[...child.nodes,active,active,{type:"image",metadata:{nativeCreation:{...run,id:"completed-id",state:"completed"}}}]};
    for (const project of [summary,live]) {
        const entries = pendingCanvasCreations([root,project] as CanvasProject[]);
        expect(entries).toHaveLength(1);
        const link = (state:"pending"|"completed"|"unavailable") => renderToStaticMarkup(
            <MemoryRouter><HomeCreationLink activity={entries[0]} state={state} now={now} english={false} /></MemoryRouter>
        );
        const html=link("pending");
        for (const label of ["云间之旅","第二幕","小云雀 CLI","电影模型","视频","等待","1分35秒","同步",'href="/canvas/child?chatResult=node-03"']) expect(html).toContain(label);
        expect(html).not.toContain("private-");
        expect(html).not.toContain("%");
        expect(link("completed")).toContain("已完成");
        expect(link("completed")).not.toContain("1分35秒");
        expect(link("unavailable")).toContain("暂时无法");
        expect(link("unavailable")).not.toContain("1分35秒");
        const dashboard = (id:string) => renderToStaticMarkup(
            <QueryClientProvider client={new QueryClient()}>
                <MemoryRouter>
                    <HomeDashboard loading={false} activity={entries} projects={[{
                        id, title: "云间之旅", createdAt:"2026-02-10", updatedAt:"2026-02-10",
                        nodeCount:1, previewNodes:[], revision:1,
                    }]} />
                </MemoryRouter>
            </QueryClientProvider>
        );
        const activeDashboard = dashboard("child");
        expect(activeDashboard.match(/href="\/canvas\/child\?chatResult=node-03"/g)).toHaveLength(3);
        expect(activeDashboard).not.toContain("private-");
        const otherDashboard = dashboard("other");
        expect(otherDashboard.match(/href="\/canvas\/other"/g)).toHaveLength(2);
        expect(otherDashboard.match(/href="\/canvas\/child\?chatResult=node-03"/g)).toHaveLength(1);
    }
});

test("location targets only the original completed output, not a replaced or derived node", () => {
    const item = saved("video","movie");
    const task = localCreationHistoryTask("canvas",item);
    const node = {
        id:"original", type:"video", metadata:{
            storageKey:"resource:movie", resultOrigin:"generated",
            nativeCreation:{provider:item.provider,kind:"video",id:item.runId,state:"completed"},
        },
    } as CanvasNodeData;
    expect(localCreationSourceNodes([task],[node]).get(task.id)).toBe("original");
    expect(localCreationSourceNodes([task],[]).has(task.id)).toBe(false);
    expect(localCreationSourceNodes([task],[
        { ...node, metadata:{...node.metadata,resultOrigin:"derived"} },
        { ...node, metadata:{...node.metadata,storageKey:"resource:changed"} },
        { ...node, metadata:{...node.metadata,nativeCreation:{...node.metadata!.nativeCreation!,id:"replacement"}} },
    ]).size).toBe(0);
});

test("首页仅在核实原任务等待同一 CLI 回执后同步，失败、待确认和网页任务只读", async () => {
    const previous = apiClient.defaults.adapter;
    const controller = new AbortController();
    resetAgentUiSession();
    try {
        let provider = "pippit", state = "pending", nextQueryAt = Date.now() + 30000, queryDelayed = true;
        const writes: string[] = [];
        apiClient.defaults.adapter = async config => {
            const auth = config.url === "/assistant/ui-session";
            if (!auth && config.method !== "get") {
                expect(config.params).toEqual({ canvasId: "canvas", view: "activity" });
                expect(config.headers.get("X-Catstv-Ui-Session")).toBe("test");
                expect(config.data).toBe("{}");
                writes.push(config.url!);
                state = "running";
            }
            const data = auth ? {token:"test",expiresAt:new Date(Date.now()+120000).toISOString()} : {provider, kind:"video", state, nextQueryAt, queryDelayed};
            return {status:200,statusText:"OK",data:{code:0,data},headers:{},config};
        };
        const query = () => syncHomeCreation("canvas",{ id:"old", provider:"pippit",kind:"video" },controller.signal);
        expect(await query()).toBe("unavailable");
        queryDelayed = false;
        expect(await query()).toBe("pending");
        expect(writes).toHaveLength(0);
        nextQueryAt = Date.now() - 100;
        queryDelayed = true;
        expect(await query()).toBe("running");
        for (state of ["running","completed","interrupted","failed","awaiting_confirmation"]) expect(await query()).toBe(state);
        state = "pending";
        provider = "google-flow";
        await expect(query()).rejects.toThrow("不匹配");
        expect(await syncHomeCreation("canvas",{id:"old", provider:"google-flow",kind:"video"},controller.signal)).toBe("pending");
        expect(writes).toEqual(["/assistant/local-creation/jobs/old/retrieve"]);
    } finally {
        apiClient.defaults.adapter = previous;
        resetAgentUiSession();
    }
});
