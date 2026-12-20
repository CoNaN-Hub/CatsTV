import localforage from "localforage";
import { createClientId } from "@/lib/client-id";
import { scopedStorageKey } from "@/lib/user-scope";
import type { ArtworkSource } from "./artwork-layers";
import type { RasterLayer } from "./psd-project";
import type { SplitCheckpoint } from "./depth-split-plan";
import type { CutoutResult } from "./cutout-progress";
import type { DepthAction } from "./depth-actions";
import type { RepairStep } from "./cutout-repair";

export type DetailPlan = {
    action: DepthAction;
    layerId: string;
    modelId: string;
    native: boolean;
    text: string;
    masks: Blob[];
};

export type LayerTicket = {
    operation: string;
    taskId?: string;
    action: { kind: "recognize"; targetId?: string } | { kind: "split"; index: number; native: boolean } |
        { kind: "repair"; step: RepairStep } | { kind: "detail"; index: number };
};

export type LayerDocument = {
    source?: ArtworkSource;
    layers: RasterLayer[];
    reader?: string;
    painter?: string;
    ticket?: LayerTicket;
    detail?: DetailPlan;
    checkpoint?: SplitCheckpoint;
    latest?: Map<string, CutoutResult>;
};

const drafts = localforage.createInstance({ name: "catstv-layer-drafts", storeName: "drafts", driver: localforage.INDEXEDDB });
type RecordHead = { revision: string; json: string; media: string[]; editingCheckpoint: boolean };
const mediaIds = new WeakMap<Blob, string>();
const tails = new Map<string, Promise<unknown>>();

function inOrder<T>(key: string, run: () => Promise<T>): Promise<T> {
    const execute = () => navigator.locks ? navigator.locks.request(key, run) : run();
    const job = (tails.get(key) ?? Promise.resolve()).then(execute, execute);
    tails.set(key, job);
    const done = () => { if (tails.get(key) === job) tails.delete(key); };
    void job.then(done, done);
    return job;
}

// Store each immutable binary once, including the unedited mask used for background
// repair. Publish the manifest only after every referenced buffer has committed.
// WebKit does not consistently round-trip File metadata in nested IndexedDB values.
function uploadPointer(tool: string, canvas?: string) {
    return scopedStorageKey("last-layer-upload:" + JSON.stringify([tool, canvas]));
}

export function lastLayerUpload(tool: string, canvas?: string) {
    return drafts.getItem<string>(uploadPointer(tool, canvas));
}

export function layerDraft<T extends LayerDocument>(tool: string, canvas: string | undefined, input: string, upload = false) {
    const key = scopedStorageKey("layers-v1:" + JSON.stringify([tool, canvas, input]));
    let head: RecordHead | null = null;
    const binary = (id: string) => key + "/media/" + id;
    function read() {
        return inOrder(key, async () => {
            head = await drafts.getItem<RecordHead>(key);
            if (!head) return;
            const media = new Map<string, ArrayBuffer>();
            for (const id of head.media) {
                const bytes = await drafts.getItem<ArrayBuffer>(binary(id));
                if (!bytes?.byteLength) throw Error("本地草稿中的图层文件缺失。");
                media.set(id, bytes);
            }
            const blobs = new Map<string, Blob>();
            const restored: T = JSON.parse(head.json, (_, value) => {
                if (value?.layerMap) return new Map(value.layerMap);
                if (!value?.layerBlob) return value;
                const id = value.layerBlob;
                if (blobs.has(id)) return blobs.get(id);
                const bytes = media.get(id);
                if (!bytes) throw Error("无法读取图层文件。");
                const blob = value.name ? new File([bytes], value.name, { type: value.type }) : new Blob([bytes], { type: value.type });
                mediaIds.set(blob, id);
                blobs.set(id, blob);
                return blob;
            });
            if (!restored.source?.file?.size || !Array.isArray(restored.layers) ||
                restored.layers.some(l => !l.image?.size) || (restored.ticket && !restored.ticket.operation)) {
                throw Error("图层草稿不完整。");
            }
            if (head.editingCheckpoint && restored.checkpoint) restored.checkpoint.layers = restored.layers;
            return restored;
        });
    }

    function save(doc: T) {
        return inOrder(key, async () => {
            const current = await drafts.getItem<RecordHead>(key);
            if (current?.revision !== head?.revision) throw Error("另一窗口已更新图层，请重新打开工具。");
            const media = new Map<string, Blob>();
            const json = JSON.stringify(doc, (_, value) => {
                if (value instanceof Map) return { layerMap: Array.from(value) };
                if (!(value instanceof Blob)) return value;
                const id = mediaIds.get(value) ?? createClientId();
                mediaIds.set(value, id);
                media.set(id, value);
                return { layerBlob: id, type: value.type, name: value instanceof File ? value.name : undefined };
            });
            const next = { json, revision: createClientId(), media: [...media.keys()], editingCheckpoint: doc.layers === doc.checkpoint?.layers };
            for (const [id, blob] of media) {
                if (!head?.media.includes(id)) await drafts.setItem(binary(id), await blob.arrayBuffer());
            }
            await drafts.setItem(key, next);
            head = next;
            if (upload && input) await drafts.setItem(uploadPointer(tool, canvas), input);
            for (const id of current?.media ?? []) {
                if (!media.has(id)) await drafts.removeItem(binary(id));
            }
        });
    }
    return { read, save };
}
