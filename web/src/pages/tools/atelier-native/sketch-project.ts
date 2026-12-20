import { createClientId } from "@/lib/client-id";
import { readZip } from "@/lib/zip";
import { exportGameToolArchive, exportGameToolFile, type GameToolFile } from "./game-tool-delivery";
import { canvasPng, createRasterCanvas, encodeLayeredPsd, renderLayerComposition, type RasterLayer } from "./psd-project";

type ReviewStatus = "draft" | "approved" | "changes";
type ApprovedLayer = { image: Blob; version: number; width: number; height: number };

export type SketchLayer = RasterLayer & {
    prompt: string;
    version: number;
    review: ReviewStatus;
    reviewNote: string;
    approved?: ApprovedLayer;
};

export type SketchProject = {
    title: string;
    brief: string;
    style?: string;
    width: number;
    height: number;
    source?: Blob;
    layers: SketchLayer[];
};

const maxLayers = 100;
const maxDocumentArea = 32 * 1024 * 1024;
const maxDocumentSide = 8192;

export function maxLayerWidth(aspect: number) {
    let width = Math.max(1, Math.floor(Math.min(maxDocumentSide, maxDocumentSide * aspect, Math.sqrt(maxDocumentArea * aspect))));
    while (width > 1 && width * Math.round(width / aspect) > maxDocumentArea) width--;
    return width;
}

export function assertSketchSize(width: number, height: number) {
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 ||
        width > maxDocumentSide || height > maxDocumentSide || width * height > maxDocumentArea) {
        throw new Error("请输入有效的画布尺寸。边长上限为 8192 像素，像素总数上限为 3355 万。");
    }
}

export function createSketchLayer(name: string, prompt = "", x = 0, y = 0): SketchLayer {
    return {
        id: createClientId(), name, x, y, width: 0, height: 0, opacity: 1, visible: true,
        prompt, version: 0, review: "draft", reviewNote: "",
    };
}

export async function setSketchLayerImage(layer: SketchLayer, image: Blob): Promise<SketchLayer> {
    const bitmap = await createImageBitmap(image);
    try {
        assertSketchSize(bitmap.width, bitmap.height);
        let png = image;
        if (image.type !== "image/png") {
            const { canvas, context } = createRasterCanvas(bitmap.width, bitmap.height);
            context.drawImage(bitmap, 0, 0);
            png = await canvasPng(canvas);
        }
        const approved = layer.review === "approved" && layer.image ?
            { image: layer.image, version: layer.version, width: layer.width, height: layer.height } : layer.approved;
        return {
            ...layer, image: png, width: bitmap.width, height: bitmap.height, approved,
            version: layer.version + 1, review: "draft", reviewNote: "",
        };
    } finally {
        bitmap.close();
    }
}

export function readSketchPlan(text: string) {
    const raw = text.trim().replace(/^\x60\x60\x60(?:json)?\s*/i, "").replace(/\s*\x60\x60\x60$/u, "");
    const rows: unknown = JSON.parse(raw);
    if (!Array.isArray(rows) || !rows.length || rows.length > maxLayers) throw new Error("模型没有返回有效的图层清单。");
    return rows.map((row: unknown) => {
        if (!row || typeof row !== "object") throw new Error("图层计划格式错误。");
        const { name, prompt, x, y } = row as Record<string, unknown>;
        if (typeof name !== "string" || !name.trim() || typeof prompt !== "string" || !prompt.trim() ||
            typeof x !== "number" || typeof y !== "number" || !Number.isInteger(x) || !Number.isInteger(y)) {
            throw new Error("图层计划缺少名称、描述或坐标。");
        }
        return createSketchLayer(name.trim(), prompt.trim(), x, y);
    });
}

export async function renderSketchPreview(project: SketchProject) {
    assertSketchSize(project.width, project.height);
    const composition = await renderLayerComposition(project.width, project.height, project.layers);
    return canvasPng(composition.canvas);
}

export function sketchAcceptedLayers(project: SketchProject) {
    return project.layers.flatMap((layer) => {
        if (layer.image && layer.review === "approved") return [layer];
        if (layer.approved) return [{ ...layer, ...layer.approved }];
        return [];
    });
}

export async function createSketchPsdFile(project: SketchProject) {
    assertSketchSize(project.width, project.height);
    const layers = sketchAcceptedLayers(project);
    if (!layers.length) throw new Error("请先通过至少一个图层的审图。");
    const psd = await encodeLayeredPsd(project.width, project.height, layers);
    return new File([psd], `${project.title || "界面"}.psd`, { type: psd.type });
}

export async function exportSketchPsd(project: SketchProject, signal?: AbortSignal) {
    const psd = await createSketchPsdFile(project);
    return exportGameToolFile({ name: psd.name, blob: psd }, { signal });
}

export async function exportSketchProject(project: SketchProject, signal?: AbortSignal) {
    assertSketchSize(project.width, project.height);
    const files: GameToolFile[] = [];
    const layers = project.layers.map(({ image, approved, ...layer }) => {
        const imagePath = image ? `layers/${layer.id}` : undefined;
        if (image && imagePath) files.push({ name: imagePath, blob: image });
        let accepted;
        if (approved) {
            const { image: acceptedImage, ...fields } = approved;
            const name = `accepted/${layer.id}`;
            files.push({ name, blob: acceptedImage });
            accepted = fields;
        }
        return { ...layer, imagePath, accepted };
    });
    const { source, ...settings } = project;
    const sourcePath = source ? "source/sketch" : undefined;
    if (source && sourcePath) files.push({ name: sourcePath, blob: source });
    const manifest = { ...settings, layers, sourcePath, sourceMime: source?.type, format: "catstv-sketch-ui", version: 1 };
    files.push({ name: "project.json", blob: new Blob([JSON.stringify(manifest, null, 2)], { type: "application/json" }) });
    return exportGameToolArchive(`${project.title || "界面"}-草图项目.zip`, files, { signal });
}

export async function importSketchProject(file: File): Promise<SketchProject> {
    const files = await readZip(file);
    const document = await files.get("project.json")?.text();
    if (!document) throw new Error("草图项目缺少 project.json。");
    const parsed = JSON.parse(document) as Record<string, unknown>;
    const { format, version, title, brief, width, height, layers, sourcePath, sourceMime, style } = parsed;
    if (format !== "catstv-sketch-ui" || version !== 1 || typeof title !== "string" || typeof brief !== "string" ||
        typeof width !== "number" || typeof height !== "number" || !Array.isArray(layers) || layers.length > maxLayers) {
        throw new Error("草图项目无效或版本不受支持。");
    }
    assertSketchSize(width, height);
    const ids = new Set<string>();
    const restored = layers.map((value: unknown) => {
        if (!value || typeof value !== "object") throw new Error("图层数据格式错误。");
        const layer = value as SketchLayer & { imagePath?: string; accepted?: Omit<ApprovedLayer, "image"> };
        if (!/^[A-Za-z0-9_-]{1,100}$/.test(layer.id) || ids.has(layer.id) || typeof layer.name !== "string" ||
            typeof layer.prompt !== "string" || !Number.isInteger(layer.version) ||
            ![layer.x, layer.y, layer.width, layer.height].every(Number.isInteger) ||
            !Number.isFinite(layer.opacity) || layer.opacity < 0 || layer.opacity > 1 ||
            typeof layer.visible !== "boolean" || typeof layer.reviewNote !== "string" ||
            !["draft", "approved", "changes"].includes(layer.review)) {
            throw new Error("草图项目的图层记录无效。");
        }
        const { imagePath, accepted, ...data } = layer;
        let approved: ApprovedLayer | undefined;
        if (accepted) {
            const image = files.get(`accepted/${layer.id}`);
            if (!image || !Number.isInteger(accepted.version) || accepted.version < 1 || accepted.version >= layer.version ||
                !Number.isInteger(accepted.width) || !Number.isInteger(accepted.height)) throw new Error("已采用的图层版本不完整。");
            assertSketchSize(accepted.width, accepted.height);
            approved = { ...accepted, image: image.slice(0, image.size, "image/png") };
        }
        const image = imagePath === `layers/${data.id}` ? files.get(imagePath) : undefined;
        if (imagePath && !image) throw new Error(`工程缺少图层 ${data.name} 的图片。`);
        ids.add(data.id);
        return { ...data, image: image?.slice(0, image.size, "image/png"), approved };
    });
    const source = sourcePath === "source/sketch" ? files.get(sourcePath) : undefined;
    if (sourcePath && !source) throw new Error("工程缺少原始草图。");
    const mime = typeof sourceMime === "string" && sourceMime.startsWith("image/") ? sourceMime : "";
    return { title, brief, style: typeof style === "string" ? style : undefined, width, height, layers: restored, source: source?.slice(0, source.size, mime) };
}
