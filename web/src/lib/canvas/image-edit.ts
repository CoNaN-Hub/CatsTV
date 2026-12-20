export type EditPoint = [number, number];
export type MotionMark = {
    scope: "object" | "area" | "lasso";
    at: EditPoint;
    to: EditPoint;
    angle: number;
    radius: number;
    path?: EditPoint[];
    instruction: string;
};
export type EditFrame = { width: number; height: number; left: number; top: number };
export type ImageTool = "智能抠图" | "动点做图" | "自动分层" | "AI 扩图";
export type ImageEdit = {
    action: "cutout" | "animate" | "edit" | "layers" | "expand" | "resize";
    engine: string;
    marks: MotionMark[];
    prompt: string;
    resolution: number;
    limit: number;
} & EditFrame;

export const engines: Record<string, string> = {
    edge: "纯色背景 · 离线",
    mirror: "镜像延展 · 离线",
    resize2x: "像素放大 · 离线",
    isnet: "ISNet · 本机",
    lama: "LaMa · 本机",
    flux: "FLUX.2 Klein · 本机",
    banana: "Nano Banana 3 · Gemini 网页",
    codex: "Codex · image_gen",
    separate: "ISNet + LaMa · 本机",
};

export const toolEngines: Record<ImageTool, string[]> = {
    智能抠图: ["edge", "isnet"],
    动点做图: ["banana", "codex", "separate", "flux"],
    自动分层: ["edge", "banana", "separate"],
    "AI 扩图": ["mirror", "lama", "flux"],
};

export function expansionFrame(width: number, height: number, ratio = width / height, scale = 1.22): EditFrame {
    const w = Math.max(width, Math.round(Math.max(width, height * ratio) * scale));
    const h = Math.max(height, Math.round(Math.max(height, width / ratio) * scale));
    return { width: w, height: h, left: Math.floor((w - width) / 2), top: Math.floor((h - height) / 2) };
}

export function defaultMark(at: EditPoint, scope: MotionMark["scope"]): MotionMark {
    return { at, scope, to: [at[0], Math.max(0, at[1] - 0.05)], angle: 0, radius: 0.12, instruction: "" };
}

function location([x, y]: EditPoint) {
    return `(${Math.round(x * 100)}%, ${Math.round(y * 100)}%)`;
}

export function editPrompt(edit: ImageEdit) {
    if (edit.action === "layers") {
        return `Decompose the layers in this image. Return 2 to ${edit.limit} separate aligned PNG images. First a reconstructed empty background, then each isolated foreground object on true RGBA transparency at its original position. No composite, labels or grid. ${edit.prompt}`.trim();
    }
    const marks = edit.marks.map((mark) => {
        const target =
            mark.scope === "object"
                ? "the object"
                : mark.scope === "area"
                  ? `the region of radius ${Math.round(mark.radius * 100)}%`
                  : "the outlined area " +
                    mark.path
                        ?.filter((_, i, all) => i % Math.ceil(all.length / 8) === 0)
                        .map(location)
                        .join(" ");
        return `Move ${target} at ${location(mark.at)} towards ${location(mark.to)}, rotating ${mark.angle} degrees clockwise. ${mark.instruction}`;
    });
    return [
        "Create a looping animation as one precise 3 by 3 sprite sheet of nine consecutive frames, row major. Use equal edge-to-edge cells, no gutters or text. Lock the camera, subject identity and all unmarked regions. Positions are relative to each frame from top left.",
        ...marks,
    ].join(" ");
}
