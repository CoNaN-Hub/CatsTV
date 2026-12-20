import { useEffect, useRef, useState } from "react";
import { Button } from "antd";
import { AppModal } from "@/components/ui/product/app-modal";
import { createClientId } from "@/lib/client-id";
import { getAtelierInputFile } from "../atelier/transfer";
import type { ToolSource } from "../tools-ai-contract";
import { layerDraft, lastLayerUpload, type LayerDocument, type LayerTicket } from "./layer-draft";
import type { LayerJournal } from "./artwork-layers";
import type { AtelierModel } from "@/services/tool-generation/bridge";

// Retrieval only needs the original processing mode. It must remain available
// if the live catalogue is still loading or the model has gone offline.
export function readOnlyModel(id?: string, native = false): AtelierModel | undefined {
    return id ? { id, label: id, preferred: false, ratios: [], resolutions: [], durations: [],
        supportsImageLayers: native, supportsImageReference: true } : undefined;
}

type Entry = { projectId?: string; initialSource?: ToolSource; sourceNodeId?: string };
type Loader<T> = (file: File, signal: AbortSignal, incoming?: ToolSource) => Promise<T>;

async function fingerprint(file: File) {
    const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
    return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

export function useLayerDraft<T extends LayerDocument>(
    tool: string, entry: Entry, empty: T, load: Loader<T>,
) {
    const { projectId, initialSource, sourceNodeId } = entry;
    const [data, setData] = useState(empty);
    const [ready, setReady] = useState(false);
    const [error, setError] = useState("");
    const [message, setMessage] = useState("");
    const [attempt, retry] = useState(0);
    const slot = useRef<ReturnType<typeof layerDraft<T>> | undefined>(undefined);
    const current = useRef(data);
    const publishing = useRef(false);

    async function open(file: File | undefined, signal: AbortSignal, incoming?: ToolSource) {
        const identity = incoming?.resourceId || (file ? await fingerprint(file) : "");
        const input = identity ? JSON.stringify([incoming ? sourceNodeId : "upload", identity]) : await lastLayerUpload(tool, projectId);
        const store = layerDraft<T>(tool, projectId, input ?? "", !incoming);
        const saved = input ? await store.read() : undefined;
        signal.throwIfAborted();
        const selected = !saved && !file && incoming ? await getAtelierInputFile(incoming, signal) : file;
        const value = saved ?? (selected ? await load(selected, signal, incoming) : empty);
        signal.throwIfAborted();
        if (!incoming && file) {
            if (!saved) {
                value.painter = current.current.painter;
                value.reader = current.current.reader;
            }
            // An imported layered PSD should survive a quit even without edits.
            await store.save(value);
            signal.throwIfAborted();
        }
        slot.current = store;
        current.current = value;
        setData(value);
        setMessage(saved ? "已恢复本地进度，保留 " + value.layers.length + " 个图层。" : "");
        setError("");
        setReady(true);
    }

    useEffect(() => {
        const controller = new AbortController();
        const { signal } = controller;
        setReady(false);
        setError("");
        void (async () => {
            const input = initialSource && !initialSource.resourceId ? await getAtelierInputFile(initialSource, signal) : undefined;
            await open(input, signal, initialSource);
        })().catch(() => {
            if (!signal.aborted) setError("无法打开本地图层草稿或原图。请检查本地存储与原图后重试，未提交新任务。");
        });
        return () => controller.abort();
    }, [tool, projectId, sourceNodeId, initialSource, attempt]);

    // Keep a synchronous snapshot for sequential callbacks in one batch. Never
    // advance to the next billed step until the preceding record is durable.
    async function persist(next: T) {
        const store = slot.current;
        if (!store) throw Error("本地进度尚未就绪。");
        try {
            await store.save(next);
            if (store === slot.current) setError("");
        } catch (cause) {
            const text = "图层进度未能保存，已暂停提交。请检查本地存储或重新打开工具。";
            if (store === slot.current) setError(text);
            throw new Error(text, { cause });
        }
    }
    function update(patch: Partial<T>) {
        const next = { ...current.current, ...patch };
        current.current = next;
        setData(next);
        setMessage("");
        return next;
    }
    function edit(patch: Partial<T>) {
        if (publishing.current || current.current.ticket) return;
        const next = update(patch);
        if (next.source) void persist(next).catch(() => { /* persist displays the storage failure */ });
    }
    async function publish(next: T) {
        publishing.current = true;
        try {
            await persist(next);
            update(next);
        } finally { publishing.current = false; }
    }

    function commit(patch: Partial<T>) {
        return publish({ ...current.current, ...patch, ticket: undefined });
    }

    function journal(step: () => LayerTicket["action"], settings: Partial<T> | (() => Partial<T>), recover?: LayerTicket): LayerJournal {
        return {
            recover,
            async start() {
                if (recover || current.current.ticket) throw Error("请先取回已有任务。");
                const ticket = { operation: createClientId(), action: step() };
                const patch = typeof settings === "function" ? settings() : settings;
                await publish({ ...current.current, ...patch, ticket });
                return ticket.operation;
            },
            async received(taskId) {
                const ticket = current.current.ticket;
                if (!ticket) throw Error("未找到对应的图层进度。");
                await persist(update({ ticket: { ...ticket, taskId } } as Partial<T>));
            },
            async invalid() {
                // Only a returned but unusable mask can be explicitly regenerated.
                await commit({} as Partial<T>);
            },
        };
    }

    const loading = !ready && (error ? <div role="alert">{error} <Button onClick={() => retry(v => v + 1)}>重试读取</Button></div> :
        <p role="status">正在读取本地进度…</p>);
    return { data, snapshot: () => current.current, loading, error, message, edit, commit, journal,
        async replace(file: File, signal: AbortSignal) {
            await open(file, signal);
        },
    };
}

export function LayerRecovery({ ticket, busy, resume, forget }: {
    ticket?: LayerTicket; busy: boolean; resume: () => void; forget: () => void;
}) {
    const [confirm, setConfirm] = useState(false);
    if (!ticket || busy) return null;
    return <div>
        <p>上次任务可能已计费。取回只查询原任务，不会重新生成。</p>
        <Button type="primary" onClick={resume}>取回原任务</Button>
        <Button type="text" onClick={() => setConfirm(true)}>放弃取回</Button>
        <AppModal open={confirm} title="放弃取回这一步？" okText="确认放弃取回" cancelText="取消"
            onCancel={() => setConfirm(false)} onOk={() => { setConfirm(false); forget(); }}>
            <p>其他已保存的图层会保留。原任务可能仍在运行，放弃后将无法从这里取回它。再次生成会另行计费。</p>
        </AppModal>
    </div>;
}
