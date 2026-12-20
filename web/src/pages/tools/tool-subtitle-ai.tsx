import { LocalToolInstall } from "@/components/local-tool-install";
import { Button } from "antd";
import { Captions, RefreshCw } from "lucide-react";
import { useState } from "react";

import { CanvasCatalogModelPicker } from "@/components/canvas/canvas-catalog-model-picker";
import { useTranscriptionModelPicker } from "@/hooks/use-transcription-model-picker";
import { createToolTranscriptionRunner } from "./tool-subtitle-run";
import type { AiToolControlsProps } from "./tools-ai-contract";

export function ToolSubtitleAi({ source, previewUrl, originCanvasId, busy, run }: AiToolControlsProps) {
  const { picker, modelRequest, loading, status: catalogState, refresh, unavailable, offerInstall } = useTranscriptionModelPicker();
  const [transcribe] = useState(createToolTranscriptionRunner);

  return <>
    <div className="tools-number-field">
      <span>转写模型</span>
      <CanvasCatalogModelPicker {...picker} disabled={busy || loading} />
    </div>
    <Button icon={<RefreshCw />} disabled={busy} loading={loading} onClick={() => void refresh()}>读取云端模型</Button>
    {catalogState ? <p className={catalogState.error ? "tools-error" : undefined} role={catalogState.error ? "alert" : "status"}>{catalogState.message}</p> : null}
    {offerInstall && <LocalToolInstall id="whisper" disabled={busy} />}
    <p>{unavailable || (modelRequest.model ? "音频会发送至云端并按所选模型计费。" : "使用所选 Whisper 模型在本机转写。")}</p>
    <Button
      type="primary"
      icon={<Captions />}
      disabled={!source || source.kind === "image" || busy || loading || !!unavailable}
      onClick={() => {
        if (source) run((context) => transcribe(source, { previewUrl, originCanvasId, ...modelRequest }, context));
      }}
    >
      开始转写
    </Button>
  </>;
}
