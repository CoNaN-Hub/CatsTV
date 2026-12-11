import { createClientId } from "@/lib/client-id";
import {
  beginLocalExecutorSession,
  isLocalExecutorSessionStop,
  localExecutorFrozenInputKey,
  localExecutorIntentAfterError,
  localExecutorIntentAfterSubmit,
  nextLocalExecutorClientOperationId,
  runOwnedTimelineTranscription,
  type LocalExecutorIntentState,
} from "@/lib/plugins/builtin/editor/local-executor-session";
import { parseSrt, serializeSrtEntries } from "@/lib/timeline/srt-parser";
import { ownedResourceIdFromMediaRef, uploadResourceFile } from "@/services/api/resources";
import type { GenerationTask } from "@/services/api/task-center";
import type { TimelineTranscriptionCreateRequest, TimelineTranscriptionResult } from "@/services/api/timeline-tasks";
import type { AiToolResult, AiToolRunContext, ToolSource } from "./tools-ai-contract";

function subtitleResult(
  taskId: string,
  result: TimelineTranscriptionResult,
  sourceName?: string,
): AiToolResult[] {
  const segments = result.segments?.length ? result.segments : parseSrt(result.srt || "");
  const entries = segments
    .filter(({ startMs, endMs, text }) =>
      Number.isFinite(startMs) && Number.isFinite(endMs) && startMs >= 0 && endMs > startMs && text.trim(),
    )
    .map(({ startMs, endMs, text }, index) => ({ startMs, endMs, text, index: index + 1 }));
  if (!entries.length) throw new Error("转写完成，但没有识别出可用字幕。");
  const stem = sourceName?.trim().replace(/\.[^./\\]+$/, "") || "转写字幕";
  const file = new File([serializeSrtEntries(entries)], `${stem}.srt`, { type: "application/x-subrip" });
  return [{ file, kind: "text", taskId }];
}

export async function subtitleResultFromTask(task: GenerationTask, signal: AbortSignal, sourceName?: string) {
  signal.throwIfAborted();
  return subtitleResult(task.id, JSON.parse(task.resultJson || "{}") as TimelineTranscriptionResult, sourceName);
}

export function createToolTranscriptionRunner() {
  const uploads = new WeakMap<ToolSource, { idempotencyKey: string; resourceId?: string }>();
  let intent: LocalExecutorIntentState | undefined;

  return async (
    source: ToolSource,
    { previewUrl, originCanvasId, model, localModel }: { previewUrl: string; originCanvasId?: string } & Pick<TimelineTranscriptionCreateRequest, "model" | "localModel">,
    { signal, report, trackTask }: AiToolRunContext,
  ) => {
    signal.throwIfAborted();
    if (source.kind === "image") throw new Error("请选择音频或视频素材。");

    let resourceId = source.resourceId?.trim() || ownedResourceIdFromMediaRef(undefined, source.url);
    if (!resourceId) {
      let upload = uploads.get(source);
      if (!upload) {
        upload = { idempotencyKey: `tool-transcription:${createClientId()}` };
        uploads.set(source, upload);
      }
      if (!upload.resourceId) {
        report("正在将原素材存入本机资源…");
        let media: Blob;
        if (source.file) {
          media = source.file;
        } else {
          const response = await fetch(source.url || previewUrl, { credentials: "same-origin", signal });
          if (!response.ok) throw new Error(`无法读取待转写素材（HTTP ${response.status}）`);
          media = await response.blob();
        }
        const resource = await uploadResourceFile(media, source.kind, {
          fileName: source.name,
          width: source.width,
          height: source.height,
          durationMs: source.durationMs,
          idempotencyKey: upload.idempotencyKey,
        }, undefined, signal);
        if (!resource.id) throw new Error("素材保存后未返回可转写的资源 ID。");
        upload.resourceId = resource.id;
      }
      resourceId = upload.resourceId;
    }

    signal.throwIfAborted();
    const scope = originCanvasId || "";
    const observation = new AbortController();
    const stop = () => observation.abort();
    signal.addEventListener("abort", stop, { once: true });
    const session = beginLocalExecutorSession(scope, { controller: observation, getLiveProjectId: () => scope });
    const frozenInputKey = localExecutorFrozenInputKey(["timeline_transcription", scope, resourceId, model ?? "", localModel ?? ""]);
    const clientOperationId = nextLocalExecutorClientOperationId(intent, frozenInputKey);
    intent = { clientOperationId, frozenInputKey };

    try {
      report("正在提交转写…");
      const { task, result } = await runOwnedTimelineTranscription({
        session,
        resourceId,
        projectId: originCanvasId,
        model: model || undefined,
        localModel,
        clientOperationId,
        onCreated: (created) => {
          intent = localExecutorIntentAfterSubmit(clientOperationId, created, intent);
          trackTask(created.id);
        },
        onTaskUpdate: ({ stage, progress }) => {
          const percent = progress && progress < 100 ? ` ${progress}%` : "";
          report(`${stage || "正在转写…"}${percent}`);
        },
      });
      signal.throwIfAborted();
      return subtitleResult(task.id, result, source.name);
    } catch (error) {
      // The server may have accepted a request whose response was interrupted.
      if (!isLocalExecutorSessionStop(error)) intent = localExecutorIntentAfterError(intent, error);
      throw error;
    } finally {
      signal.removeEventListener("abort", stop);
    }
  };
}
