import { exportGameToolArchive, type GameToolFile } from "./game-tool-delivery";
import type { UiLayer, UiPsdProject } from "./psd-project";
import unityImporter from "./CatsTVPsdUiImporter.cs.txt?raw";

export type UnityLayerOverride = { name?: string; included?: boolean };

export function buildUnityPackage(project: UiPsdProject, overrides: Readonly<Record<string, UnityLayerOverride>>, artboardId = "") {
    const board = project.layers.find((layer) => layer.id === artboardId)?.artboard;
    const selected = new Set<string>();
    const files: GameToolFile[] = [];
    const layers = project.layers.flatMap((layer) => {
        const override = overrides[layer.id];
        if (override?.included === false) return [];
        if (board && layer.id !== artboardId && (!layer.parentId || !selected.has(layer.parentId))) return [];
        if (!board && layer.parentId && !selected.has(layer.parentId)) return [];
        selected.add(layer.id);
        const file = layer.image ? `sprites/${layer.id}.png` : "";
        if (layer.image) files.push({ name: file, blob: layer.image });
        return [manifestLayer(layer, override, file, board, Boolean(board && layer.id === artboardId))];
    });
    const manifest = {
        format: "beeftv-psd-unity-ui",
        version: 1,
        name: project.name,
        width: board?.width ?? project.width,
        height: board?.height ?? project.height,
        layers,
    };
    files.push(
        { name: "manifest.json", blob: new Blob([JSON.stringify(manifest, null, 2)], { type: "application/json" }) },
        { name: "Editor/CatsTVPsdUiImporter.cs", blob: new Blob([unityImporter], { type: "text/plain" }) },
    );
    if (project.preview && !board) files.push({ name: "preview.png", blob: project.preview });
    return { manifest, files };
}

function manifestLayer(layer: UiLayer, override: UnityLayerOverride | undefined, file: string, board: UiLayer["artboard"], isSelectedBoard: boolean) {
    return {
        id: layer.id,
        parentId: isSelectedBoard ? "" : layer.parentId ?? "",
        name: override?.name?.trim() || layer.name,
        kind: layer.kind,
        file,
        x: layer.x - (board?.x ?? 0), y: layer.y - (board?.y ?? 0),
        width: layer.width, height: layer.height, opacity: layer.opacity, visible: layer.visible,
        blendMode: layer.blendMode, clipping: layer.clipping, text: layer.text, effects: layer.effects,
    };
}

export async function exportUnityPackage(
    project: UiPsdProject,
    overrides: Readonly<Record<string, UnityLayerOverride>>,
    artboardId = "",
    signal?: AbortSignal,
) {
    const { files, manifest } = buildUnityPackage(project, overrides, artboardId);
    if (!manifest.layers.some((layer) => layer.file)) throw new Error("当前画板没有包含的切图。");
    return exportGameToolArchive(`${project.name}-Unity-UI.zip`, files, { signal });
}
