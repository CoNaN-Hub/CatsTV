import type { AtelierToolId } from "./atelier/catalog";
import type { AiToolKind } from "./tools-ai-contract";
import type { ToolKind } from "./tools-media";

export type BasicToolId = ToolKind | AiToolKind | "image-tile" | "dual-background-cutout" | "texture-enhance" | "file-conversion";
type DirectoryId = BasicToolId | `atelier:${AtelierToolId}`;

export const replacements: Partial<Record<BasicToolId, AtelierToolId>> = {
    "texture-enhance": "image-wash", "image-tile": "tile", "dual-background-cutout": "dual-alpha", "file-conversion": "file-convert",
};

// Each family has one directory entry. Keep the original IDs for deep links,
// favorites, canvas handoffs and modes that need different inputs or models.
const families: { title: string; description: string; modes: DirectoryId[] }[] = [
    { title: "高清放大", description: "在本机放大图片，支持保真增强和细节重绘。",
        modes: ["atelier:image-upscale", "ai-upscale"] },
    { title: "改图", description: "按选区、标记或参考图修改画面，也可涂抹蒙版重绘。",
        modes: ["atelier:edit", "atelier:local-edit", "instruction-edit", "mask-edit"] },
    { title: "抠图", description: "移除纯色背景，或用黑白双底还原半透明边缘。",
        modes: ["atelier:dual-alpha", "atelier:image-matte"] },
    { title: "角色分层", description: "拆分角色部件，补全遮挡，导出透明图层或分层 PSD。",
        modes: ["atelier:see-through", "atelier:character-parts"] },
    { title: "像素角色", description: "生成单个像素角色，或按姿态模板制作整套精灵表。",
        modes: ["atelier:starter-character", "atelier:pixel-character"] },
    { title: "角色动作", description: "从动作库选取或自由描述动作，生成角色动画序列。",
        modes: ["atelier:character-actions", "atelier:free-sequence"] },
    { title: "视频抽帧", description: "按时间点截取画面，或连续抽帧、去背并导出序列。",
        modes: ["video-frame", "atelier:video-frames"] },
];

export function groupTools<T extends { id: string; title: string; description: string }>(entries: T[]) {
    const available = new Map(entries.map(entry => [entry.id, entry]));
    const groups = new Map<string, { title: string; description: string; modes: T[] }>();
    const merged = new Set<string>();
    for (const family of families) {
        const modes = family.modes.flatMap(id => available.get(id) ?? []);
        if (modes.length < 2) continue;
        groups.set(modes[0].id, { ...family, modes });
        for (const mode of modes.slice(1)) merged.add(mode.id);
    }
    return entries.filter(item => !merged.has(item.id)).map(item => {
        const { title, description, modes } = groups.get(item.id) ?? { ...item, modes: [item] };
        const favoriteIds = modes.map(mode => mode.id);
        for (const [alias, id] of Object.entries(replacements)) {
            if (favoriteIds.includes(`atelier:${id}`)) favoriteIds.push(alias);
        }
        return { ...item, title, description, modes, favoriteIds };
    });
}
