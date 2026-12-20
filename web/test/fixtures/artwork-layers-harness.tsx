import { createRoot } from "react-dom/client";
import { MemoryRouter, useLocation } from "react-router";
import { CutoutRepairTool } from "@/pages/tools/atelier-native/cutout-repair-tool";
import { ImageExtractTool } from "@/pages/tools/atelier-native/image-extract-tool";
import { ArtworkLayersTool } from "@/pages/tools/atelier-native/artwork-layers-tool";
import "@/pages/tools/atelier-native/atelier-native.css";
import type { AtelierGenerationRequest } from "@/services/tool-generation/bridge";

export type FixtureAction =
    | { action: "submit"; request: AtelierGenerationRequest; projectId?: string }
    | { action: "find"; operation: string; toolId: string; projectId?: string }
    | { action: "read" | "cancel"; id: string; toolId: string; projectId?: string };
export type FixtureJob = { id: string; request: AtelierGenerationRequest; pause?: boolean };
// Restart tests host this channel in the test process. No browser state is used for its job ledger.
declare const layerChannel: undefined | ((event: FixtureAction) => Promise<FixtureJob | undefined>);

const input = new URLSearchParams(location.search);
const pending = new Map<string, AtelierGenerationRequest>();
const log: string[] = [];
const model = { id: "fixture", label: "本地样例", supportsImageReference: true, supportsImageLayers: input.has("native"), ratios: [], resolutions: [] };
export const useEffectiveToolConfig = () => ({});
export const useToolModels = () => ({ models: [], loading: false });
export const atelierModelOptions = () => [model];

async function image(base: string, ink?: string) {
    const canvas = document.createElement("canvas");
    canvas.width = 24;
    canvas.height = 16;
    const context = canvas.getContext("2d")!;
    context.fillStyle = base;
    context.fillRect(0, 0, 24, 16);
    if (base === "#00ff00") context.clearRect(0, 0, 24, 1);
    if (ink) {
        context.fillStyle = ink;
        context.fillRect(4, 2, 8, 10);
    }
    return new Promise<Blob>(resolve => canvas.toBlob(blob => resolve(blob!)));
}

export async function submitAtelierGeneration(request: AtelierGenerationRequest, options: { projectId?: string }) {
    if (request.toolId !== (input.has("depth") ? "image-extract" : input.has("cutout") ? "cutout-repair" : "layers")) throw Error("工具身份错误");
    if (typeof layerChannel === "function") {
        const job = await layerChannel({ action: "submit", request, projectId: options.projectId });
        if (!job) throw Error("未收到模拟回执");
        if (job.pause) return hold("submit");
        return { id: job.id, mode: request.mode, toolId: request.toolId };
    }
    const id = "task-" + pending.size;
    pending.set(id, request);
    log.push([options.projectId ?? "upload", request.mode, request.images?.[0].resourceId].join("/"));
    document.getElementById("calls")!.textContent = log.join(",");
    return { id };
}
function hold(action: "submit" | "read"): Promise<never> {
    document.getElementById("calls")!.textContent = "waiting-" + action;
    return new Promise(() => {});
}
type Scope = { toolId: string; projectId?: string };
export const cancelAtelierGeneration = async (id: string, { toolId, projectId }: Scope) => {
    if (typeof layerChannel === "function") await layerChannel({ action: "cancel", id, toolId, projectId });
};
export async function findAtelierGeneration(toolId: string, operation: string, { projectId }: Scope) {
    if (typeof layerChannel !== "function") return;
    const job = await layerChannel({ action: "find", operation, toolId, projectId });
    if (job) return { id: job.id, mode: job.request.mode, toolId, status: "succeeded" };
}
let maskFailed = false;
export async function readAtelierGeneration(id: string, { toolId, projectId }: Scope) {
    const job = typeof layerChannel === "function" ? await layerChannel({ action: "read", id, toolId, projectId }) : undefined;
    if (job?.pause) return hold("read");
    const request = job?.request ?? pending.get(id)!;
    const task = { id, mode: request.mode, toolId: request.toolId };
    if (request.mode === "text" && input.has("cutout")) return {
        task, text: JSON.stringify([{ name: "红色标志", box: [100, 100, 550, 850], occlusion: "下方被挡" }]),
    };
    if (request.mode === "text" && input.has("depth") && input.has("occlusion")) return {
        task, text: JSON.stringify([{ name: "自行车", occluded: true, detail: "前轮被挡" }, { name: "花坛", occluded: false, detail: "" }]),
    };
    if (input.has("fail-fourth") && id === "task-3") return { task, images: [{ blob: await image("blue") }] };
    if (input.has("fail-once") && !maskFailed && request.prompt.includes("蒙版")) {
        maskFailed = true;
        return { task, images: [{ blob: await image("blue") }] };
    }
    if (request.prompt.includes("纯绿色")) return { task, images: [{ blob: await image(input.has("cutout") ? "#00ff00" : "transparent", "red") }] };
    if (request.mode === "text") return { task, text: JSON.stringify(["红色标志"]) };
    if (request.options?.imageLayers) return {
        task, images: [{ blob: await image("blue") }, { blob: await image("transparent", "red") }],
        imageLayers: [{ imageIndex: 0, type: "background" }, { imageIndex: 1, name: "红色标志" }],
    };
    return { task, images: [{ blob: await (!input.has("invalid-mask") && request.prompt.includes("蒙版") ? image("black", "white") : image("blue")) }] };
}
export const uploadResourceFile = async () => ({ id: "uploaded" });
export const resourceStorageKey = (id: string) => "resource:" + id;
export const getResourceBlob = async () => null;
export const getAtelierInputFile = async () => new File([await image("blue", "red")], "画布.png", { type: "image/png" });
export const createAtelierResultSaver = () => async (files: File[]) => files.map(file => file.name);
export const toolCanvasResultPath = (id: string, names: string[]) => "/canvas/" + id + "?files=" + names.join(",");
export const isWailsNativeShell = () => false;
export const MAX_OWNED_ARTIFACT_BYTES = 1024 * 1024;
export const downloadOwnedOrBrowserMedia = async () => {};
export const saveOwnedNativeArchiveFiles = async () => {};
export const saveOwnedOrBrowserBlob = async (name: string, blob: Blob) => {
    const anchor = document.createElement("a");
    anchor.download = name;
    anchor.href = URL.createObjectURL(blob);
    anchor.click();
    return "saved";
};

function Harness() {
    const current = useLocation();
    const Tool = input.has("cutout") ? CutoutRepairTool : input.has("depth") ? ImageExtractTool : ArtworkLayersTool;
    return <>
        <output id="path">{decodeURIComponent(current.pathname + current.search)}</output>
        <Tool projectId={input.has("upload") ? undefined : input.get("canvas") ?? "canvas-A"}
            initialSource={input.has("upload") ? undefined : { kind: "image", name: "画布.png", url: "", resourceId: input.get("source") ?? "source" }} />
    </>;
}

createRoot(document.getElementById("root")!).render(<MemoryRouter><Harness /></MemoryRouter>);
