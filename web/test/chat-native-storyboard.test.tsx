import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NativeChatDrafts, nativeTurnNodes, type ChatNativeGeneration } from "@/pages/chat/chat-native-drafts";
import type { AssistantAttachment, AssistantTurn } from "@/services/api/agent-assistant";
import type { CanvasNodeData } from "@/types/canvas";

function photo(id: string, purpose: AssistantAttachment["purpose"] = "character"): AssistantAttachment {
    return { kind: "image", purpose, nodeId: id, resourceId: "r-" + id, name: id + ".png", bytes: 200, mimeType: "image/png" };
}

function scene() {
    const actors = ["alice", "bob"];
    const rows = actors.map(id => ({ id, assetBindings: [{ nodeId: id, role: "character" }], imageNodeId: "f-" + id, videoNodeId: "v-" + id }));
    const nodes = [
        { id: "board", type: "script", metadata: { storyboard: { rows } } },
        ...actors.map(id => ({ id, type: "image", metadata: { storageKey: "resource:r-" + id } })),
        ...rows.map(row => ({ id: row.imageNodeId, type: "image", metadata: {
            prompt: row.id, storageKey: "resource:r-" + row.imageNodeId, externalCreation: { provider: "lovart", runId: "job-" + row.id },
        } })),
        ...rows.map(row => ({ id: row.videoNodeId, type: "video", metadata: { prompt: row.id } })),
        { id: "poster", type: "image", metadata: { prompt: "poster" } },
    ] as CanvasNodeData[];
    const turn = {
        attachments: [photo("alice"), photo("f-bob", "first-frame")],
        supplementInputs: [{ message: "补充", attachments: [photo("bob"), photo("f-alice", "first-frame")] }],
        nativeMedia: { image: { model: "local-codex::image_gen" }, video: { model: "local-lovart::@default" } },
        change: { revisionBefore: 1, revisionAfter: 2, createdEdgeIds: [], updatedNodeIds: ["board"],
            createdNodeIds: ["f-alice", "f-bob", "v-alice", "v-bob", "poster"] },
    } as AssistantTurn;
    const drafts = () => nativeTurnNodes("canvas", turn, nodes);
    const html = (latest = true) => renderToStaticMarkup(<QueryClientProvider client={new QueryClient()}>
        <NativeChatDrafts canvasId="canvas" drafts={drafts()} turn={turn}
            generation={{ enabled: true } as ChatNativeGeneration} latest={latest} disabled={false} onLocate={() => {}}/>
    </QueryClientProvider>);
    return { rows, nodes, turn, drafts, html };
}

test("本机分镜按镜区分参考图和 Lovart 首帧，独立草稿仍看到本轮图片", () => {
    const { drafts } = scene();
    const [alice, bob, one, two, poster] = drafts();
    expect(alice.images).toEqual([photo("alice")]);
    expect(bob.images).toEqual([photo("bob")]);
    expect(one.firstFrame).toEqual({ jobId: "job-alice", resourceId: "r-f-alice" });
    expect(two.firstFrame).toEqual({ jobId: "job-bob", resourceId: "r-f-bob" });
    expect(poster.images).toEqual([photo("alice"), photo("bob")]);
});

test("缺附件或原图已替换时不借用其他镜头，缺少首帧不能静默改成文生视频", () => {
    const { turn, nodes, drafts, html } = scene();
    turn.supplementInputs = [];
    nodes.find(node => node.id === "alice")!.metadata!.storageKey = "resource:changed";
    nodes.find(node => node.id === "f-bob")!.metadata!.storageKey = "resource:changed";
    const [alice, bob, one, two] = drafts();
    expect(alice.images).toHaveLength(0);
    expect(bob.images).toHaveLength(0);
    expect(one.missingFrame).toBe(true);
    expect(two.missingFrame).toBe(true);
    expect(html()).toContain("本镜需要对应的 Lovart 首帧");
});

test("缺少本镜图片时要求明确选择，原有待确认的任务不受新绑定影响", () => {
    const { nodes, turn, html } = scene();
    turn.change!.createdNodeIds = ["f-bob"];
    turn.supplementInputs = [];
    const frame = nodes.find(node => node.id === "f-bob")!;
    delete frame.metadata!.storageKey;
    const draft = html();
    expect(draft).toContain("本轮可选 0 张");
    expect(draft).toMatch(/<button[^>]+disabled/);
    frame.metadata!.nativeCreation = { id: "previous", kind: "image", provider: "codex", model: "image_gen", state: "awaiting_confirmation",
        confirmationCredits: 3, request: { prompt: "bob" } } as NonNullable<typeof frame.metadata>["nativeCreation"];
    const pending = html(false);
    expect(pending).toContain("确认预计 3 积分");
    expect(pending).not.toContain("本轮可选 0 张");
    expect(pending).not.toMatch(/<button[^>]+disabled/);
});

test("手动连到分镜行的图片只对该行生效", () => {
    const { rows, nodes, turn } = scene();
    rows[0].assetBindings = [];
    rows[1].assetBindings = [];
    const [one, two] = nativeTurnNodes("canvas", turn, nodes, [
        { id: "wire", fromNodeId: "alice", toNodeId: "board", toHandleId: "row:alice" },
    ]);
    expect(one.images).toEqual([photo("alice")]);
    expect(two.images).toHaveLength(0);
});

test("合拍草稿只显示一次，按组时长和第一镜授权首帧提交，手改的合拍提示词优先", () => {
    const { nodes, turn, rows, drafts, html } = scene();
    rows[1].videoNodeId = rows[0].videoNodeId;
    const id = rows[0].videoNodeId;
    turn.change!.createdNodeIds = [id, id];
    turn.nativeMedia!.video!.durationSeconds = 5;
    expect(drafts()[0].ambiguous).toBe(true);
    const meta = nodes.find(n => n.id === id)!.metadata!;
    meta.storyboardRowIds = rows.map(row => row.id);
    meta.seconds = "10";
    meta.composerContent = "门口全景，切到对话";
    const [draft] = drafts();
    expect(drafts()).toHaveLength(1);
    expect(draft.ambiguous).toBe(false);
    expect(draft.choice.durationSeconds).toBe(10);
    expect(draft.firstFrame).toEqual({ jobId: "job-alice", resourceId: "r-f-alice" });
    expect(html()).toContain("门口全景，切到对话");
    expect(html()).toContain("共 2 镜");
    expect(html()).not.toMatch(/<button[^>]+disabled/);
    rows.reverse();
    expect(drafts()[0].ambiguous).toBe(true);
    expect(drafts()[0].firstFrame).toBeUndefined();
});

test("从聊天提交本机分镜前可见结算渠道，避免把待报价理解为免费", () => {
    const { html } = scene();
    expect(html()).toContain("无法估算");
    expect(html()).toContain("Lovart");
});
