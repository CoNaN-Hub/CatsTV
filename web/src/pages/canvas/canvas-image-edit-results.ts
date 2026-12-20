import { nanoid } from "nanoid";
import { imageMetadata } from "@/lib/canvas/canvas-generation-task-sync";
import { findAvailableGenerationGroupPosition } from "@/lib/canvas/canvas-generation-layout";
import { fitNodeSize } from "@/lib/canvas/canvas-node-size";
import { mediaResultMetadata } from "@/lib/canvas/canvas-node-semantics";
import { engines, type ImageEdit } from "@/lib/canvas/image-edit";
import { resourceFileUrl, resourceStorageKey, uploadResourceFile } from "@/services/api/resources";
import type { EditOutput } from "@/services/canvas-image-edit";
import type { UploadedImage } from "@/services/image-storage";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

export async function storeEditOutput(output: EditOutput, signal: AbortSignal): Promise<UploadedImage> {
    const { blob } = output;
    const bitmap = await createImageBitmap(blob);
    const { width, height } = bitmap;
    bitmap.close();
    const id =
        output.resourceId ||
        (
            await uploadResourceFile(
                blob,
                "image",
                {
                    width,
                    height,
                    idempotencyKey: nanoid(),
                    fileName: output.label + (blob.type === "image/gif" ? ".gif" : ".png"),
                },
                undefined,
                signal,
            )
        ).id;
    return { url: resourceFileUrl(id), storageKey: resourceStorageKey(id), width, height, bytes: blob.size, mimeType: blob.type };
}

export function placeEditResults(source: CanvasNodeData, nodes: CanvasNodeData[], edit: ImageEdit, images: { label: string; image: UploadedImage }[], jobId?: string) {
    const sizes = images.map(({ image }) => fitNodeSize(image.width, image.height, source.width, source.height));
    const width = Math.max(...sizes.map((size) => size.width));
    const height = Math.max(...sizes.map((size) => size.height));
    const columns = Math.min(images.length, 2);
    const rows = Math.ceil(images.length / columns);
    // Leave room for the fixed-height title above each node at overview scale.
    const occupied = nodes.map((node) => ({ ...node, position: { x: node.position.x, y: node.position.y - 56 }, height: node.height + 112 }));
    const anchor = findAvailableGenerationGroupPosition(occupied, { x: source.position.x + source.width + 96, y: source.position.y }, { width: columns * (width + 80) - 80, height: rows * (height + 96) - 96 });
    const results = images.map(({ label, image }, i): CanvasNodeData => ({
        id: nanoid(),
        type: CanvasNodeType.Image,
        title: (source.title || "图片") + " · " + label,
        ...sizes[i],
        position: { x: anchor.x + (i % columns) * (width + 80), y: anchor.y + Math.floor(i / columns) * (height + 96) },
        metadata: mediaResultMetadata("derived", {
            ...imageMetadata(image),
            manualSize: true,
            generatedFromNodeId: source.id,
            imageEditJobId: jobId,
            imageOperation: { request: edit, sourceKey: source.metadata?.storageKey, part: i + 1, total: images.length },
            model: edit.route?.label || engines[edit.engine] || edit.engine,
            prompt:
                edit.prompt ||
                edit.marks
                    .map((m) => m.instruction)
                    .filter(Boolean)
                    .join("\n") ||
                label,
        }),
    }));
    const connections = results.map((result) => ({ id: nanoid(), fromNodeId: source.id, toNodeId: result.id }));
    return { results, connections };
}
