import { createClientId } from "@/lib/client-id";

// All target coordinates refer to the unmodified input, independent of layer edits.
export type Box = [left: number, top: number, right: number, bottom: number];
export type Target = {
    id: string;
    name: string;
    occlusion: string;
    box: Box;
    included: boolean;
    complete: boolean;
};
export type Point = [x: number, y: number];
export type Grip = "nw" | "ne" | "se" | "sw" | "move" | "draw";

export function newTarget(box: Box, name: string, occlusion = ""): Target {
    return { id: createClientId(), name, occlusion, box, included: true, complete: false };
}

export function parseTargets(text: string, current?: Target): Target[] {
    const invalid = Error("未识别出有效的目标和位置。请手动框选或调整识图要求。");
    let rows: unknown;
    try {
        rows = JSON.parse(text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, ""));
    } catch { throw invalid; }
    if (!Array.isArray(rows) || !rows.length || rows.length > 20 || (current && rows.length !== 1)) throw invalid;
    return rows.map(row => {
        if (!row || typeof row.name !== "string" || !row.name.trim() || row.name.length > 80 ||
            typeof row.occlusion !== "string" || row.occlusion.length > 400) throw invalid;
        const name = row.name.trim();
        const occlusion = row.occlusion.trim();
        if (current) return { ...current, name, occlusion };
        const box = row.box;
        if (!Array.isArray(box) || box.length !== 4 ||
            !box.every(n => Number.isFinite(n) && n >= 0 && n <= 1000) ||
            box[0] >= box[2] || box[1] >= box[3]) throw invalid;
        return newTarget(box as Box, name, occlusion);
    });
}

function clamp(value: number, min: number, max: number) {
    return Math.max(min, Math.min(max, value));
}

export function dragBox(box: Box, grip: Grip, from: Point, to: Point): Box {
    const [l, t, r, b] = box;
    const dx = to[0] - from[0], dy = to[1] - from[1];
    if (grip === "move") {
        const x = clamp(dx, -l, 1000 - r), y = clamp(dy, -t, 1000 - b);
        return [l + x, t + y, r + x, b + y];
    }
    if (grip === "draw") {
        return [Math.min(from[0], to[0]), Math.min(from[1], to[1]), Math.max(from[0], to[0]), Math.max(from[1], to[1])];
    }
    return [
        grip.endsWith("w") ? clamp(l + dx, 0, r - 1) : l,
        grip.startsWith("n") ? clamp(t + dy, 0, b - 1) : t,
        grip.endsWith("e") ? clamp(r + dx, l + 1, 1000) : r,
        grip.startsWith("s") ? clamp(b + dy, t + 1, 1000) : b,
    ];
}

export function pixelBox(box: Box, width: number, height: number) {
    const x = Math.floor(box[0] * width / 1000), y = Math.floor(box[1] * height / 1000);
    return { x, y, width: Math.ceil(box[2] * width / 1000) - x, height: Math.ceil(box[3] * height / 1000) - y };
}
