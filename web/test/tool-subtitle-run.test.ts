import { expect, test } from "bun:test";
import type { AxiosRequestConfig } from "axios";

import { createToolTranscriptionRunner, subtitleResultFromTask } from "@/pages/tools/tool-subtitle-run";
import { apiClient } from "@/services/api/request";
import type { GenerationTask } from "@/services/api/task-center";

const segments = [
    { startMs: 0, endMs: 200, text: " " },
    { startMs: 240, endMs: 1625, text: "第一句" },
    { startMs: 1710, endMs: 1710, text: "无效时间" },
    { startMs: 2080, endMs: 4400, text: "第二句" },
];

function response(config: AxiosRequestConfig, data: unknown) {
    return { status: 200, statusText: "OK", headers: {}, config, data: { code: 0, data, msg: "" } };
}

function completedTask(id: string): GenerationTask {
    return {
        id, type: "timeline_transcription", status: "succeeded",
        prompt: "", attempts: 1,
        resultJson: JSON.stringify({ segments }),
        createdAt: "2026-10-01T00:00:00Z",
        updatedAt: "2026-10-01T00:00:00Z",
    };
}

test("a restored transcription uses the persisted SRT if the task has no segment list", async () => {
    const [result] = await subtitleResultFromTask({
        ...completedTask("tr-restored"),
        resultJson: JSON.stringify({ srt: "1\n00:00:01,005 --> 00:00:02,240\n恢复的字幕\n" }),
    }, new AbortController().signal, "剪辑.mp4");
    expect(result.taskId).toBe("tr-restored");
    expect(result.file.name).toBe("剪辑.srt");
    expect(await result.file.text()).toBe("1\n00:00:01,005 --> 00:00:02,240\n恢复的字幕\n");
});

test("owned video produces a numbered SRT from the tracked task's original timestamps", async () => {
    const previous = apiClient.defaults.adapter;
    const tracked: string[] = [];
    apiClient.defaults.adapter = async (config) => {
        switch (config.url) {
            case "/timeline/transcriptions": {
                expect(JSON.parse(config.data)).toMatchObject({ resourceId: "owned-video", projectId: "canvas-1", model: "catalog-asr" });
                return response(config, { ...completedTask("tr-1"), status: "queued" });
            }
            case "/tasks/tr-1":
                return response(config, completedTask("tr-1"));
            default:
                throw new Error(`Unexpected request ${config.url}`);
        }
    };
    try {
        const run = createToolTranscriptionRunner();
        const [result] = await run(
            { kind: "video", name: "访谈.mov", url: "/api/resources/owned-video/file", resourceId: "owned-video" },
            { previewUrl: "", originCanvasId: "canvas-1", model: "catalog-asr" },
            { signal: new AbortController().signal, report: () => {}, trackTask: (id) => tracked.push(id) },
        );
        expect(tracked).toEqual(["tr-1"]);
        expect(result.kind).toBe("text");
        expect(result.file.name).toBe("访谈.srt");
        expect(await result.file.text()).toBe("1\n00:00:00,240 --> 00:00:01,625\n第一句\n\n2\n00:00:02,080 --> 00:00:04,400\n第二句\n");
    } finally {
        apiClient.defaults.adapter = previous;
    }
});

test("local audio is saved to the resource service before submitting the local model task", async () => {
    const previous = apiClient.defaults.adapter;
    const file = new File(["original audio"], "audio.wav", { type: "audio/wav" });
    const paths: (string | undefined)[] = [];
    apiClient.defaults.adapter = async (config) => {
        paths.push(config.url);
        switch (config.url) {
            case "/resources": {
                expect(config.data.get("kind")).toBe("audio");
                const uploadedFile = config.data.get("file") as File;
                expect(uploadedFile.name).toBe("audio.wav");
                expect(await uploadedFile.text()).toBe("original audio");
                return response(config, { resource: { id: "uploaded-audio" } });
            }
            case "/timeline/transcriptions":
                expect(JSON.parse(config.data)).toMatchObject({ resourceId: "uploaded-audio" });
                expect(JSON.parse(config.data).model).toBeUndefined();
                expect(JSON.parse(config.data).projectId).toBeUndefined();
                return response(config, { ...completedTask("tr-2"), status: "queued" });
            case "/tasks/tr-2":
                return response(config, completedTask("tr-2"));
            default:
                throw new Error(`Unexpected request ${config.url}`);
        }
    };
    try {
        const run = createToolTranscriptionRunner();
        const [result] = await run(
            { kind: "audio", name: file.name, url: "blob:local-audio", file },
            { previewUrl: "", model: "" },
            { signal: new AbortController().signal, report: () => {}, trackTask: () => {} },
        );
        expect(result.file.name).toBe("audio.srt");
        expect(paths).toEqual(["/resources", "/timeline/transcriptions", "/tasks/tr-2"]);
    } finally {
        apiClient.defaults.adapter = previous;
    }
});

test("cancelling the source upload prevents the transcription submission", async () => {
    const previous = apiClient.defaults.adapter;
    const controller = new AbortController();
    const file = new File(["original audio"], "audio.wav", { type: "audio/wav" });
    const paths: (string | undefined)[] = [];
    apiClient.defaults.adapter = async (config) => {
        paths.push(config.url);
        expect(config.url).toBe("/resources");
        expect(config.signal?.aborted).toBe(false);
        controller.abort();
        expect(config.signal?.aborted).toBe(true);
        return response(config, { resource: { id: "late-audio" } });
    };
    try {
        const run = createToolTranscriptionRunner();
        const pending = run(
            { kind: "audio", name: file.name, url: "blob:local-audio", file },
            { previewUrl: "", model: "" },
            { signal: controller.signal, report: () => {}, trackTask: () => {} },
        );
        expect(await pending.catch((error: Error) => error.name)).toBe("AbortError");
        expect(paths).toEqual(["/resources"]);
    } finally {
        apiClient.defaults.adapter = previous;
    }
});

test("switching local Whisper models submits distinct local tasks for the same audio", async () => {
    const previous = apiClient.defaults.adapter;
    const submissions: { model?: string; localModel: string; clientOperationId: string }[] = [];
    apiClient.defaults.adapter = async (config) => {
        if (config.url?.startsWith("/tasks/tr-")) return response(config, completedTask(config.url.slice("/tasks/".length)));
        expect(config.url).toBe("/timeline/transcriptions");
        submissions.push(JSON.parse(config.data));
        return response(config, { ...completedTask(`tr-${submissions.length}`), status: "queued" });
    };
    try {
        const run = createToolTranscriptionRunner();
        const source = { kind: "audio" as const, name: "audio.wav", url: "/api/resources/owned-audio/asset", resourceId: "owned-audio" };
        const context = { signal: new AbortController().signal, report: () => {}, trackTask: () => {} };
        for (const localModel of ["base", "small"] as const) {
            await run(source, { previewUrl: "", model: "", localModel }, context);
        }
        expect(submissions.map(({ localModel, model }) => [localModel, model])).toEqual([["base", undefined], ["small", undefined]]);
        expect(submissions[0].clientOperationId).not.toBe(submissions[1].clientOperationId);
    } finally {
        apiClient.defaults.adapter = previous;
    }
});
