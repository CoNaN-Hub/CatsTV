import type { ToolInput } from "./tools-media";

export type ToolSource = Omit<ToolInput, "kind"> & {
  kind: "image" | "video" | "audio";
  file?: File;
  storageKey?: string;
  mimeType?: string;
};

export type AiToolKind = "instruction-edit" | "mask-edit" | "product-composite" | "ai-upscale" | "transcription";

export type AiToolResult = {
  file: File;
  kind: "image" | "video" | "audio" | "text";
  resourceId?: string;
  assetId?: string;
  taskId?: string;
};

export type AiToolRunContext = {
  signal: AbortSignal;
  report: (message: string) => void;
  trackTask: (taskId: string) => void;
};

export type AiToolControlsProps = {
  source?: ToolSource;
  previewUrl: string;
  originCanvasId?: string;
  sourceNodeId?: string;
  busy: boolean;
  run: (action: (context: AiToolRunContext) => Promise<AiToolResult[]>) => void;
};
