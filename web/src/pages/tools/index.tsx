import { lazy, Suspense, useState } from "react";
import {
    Activity, BookOpen, Box, Boxes, Brush, Captions, CircleDashed, Compass, Crop, Diamond, Download, Eraser, FastForward,
    FileOutput, Film, Frame, Grid2X2, Grid3X3, ImagePlus, Layers, Layers2, Map, Music2, Paintbrush, ScanLine,
    Scissors, Shirt, Sparkles, WandSparkles, PencilRuler, type LucideIcon,
    AlignCenter, Blend, Bone, Clapperboard, Cuboid, Expand, Focus, Grid2X2Plus, Images, ImageUpscale,
    LandPlot, Palette, PanelsTopLeft, PenTool, PersonStanding, PictureInPicture, Pyramid,
    ScanSearch, Shrink, SquareDashedMousePointer, Sticker, Video, Wand, Waypoints,
} from "lucide-react";
import { useLocation, useSearchParams } from "react-router";

import { WorkspacePage } from "@/components/layout/workspace-page";
import { ToolDirectory } from "./tool-directory";
import { replacements, type BasicToolId } from "./tool-groups";
import { atelierGroups, type AtelierTool, type AtelierToolId } from "./atelier/catalog";
import { AtelierToolFrame, atelierRuntimeUrl } from "./atelier/frame";
import { relayAtelierTool } from "./atelier/relay";
import type { AtelierNativeToolId } from "./atelier-native";
import { ToolWorkbench } from "./tool-workbench";
import type { ToolSource } from "./tools-ai-contract";
import { toolboxTab } from "@/pages/applications/navigation";
import { ToolboxNavigation } from "./toolbox-navigation";
import "./tools.css";

const ToolboxCatalog = lazy(() => import("@/pages/applications"));

const tools: readonly { id: BasicToolId; kinds: readonly ToolSource["kind"][]; title: string; description: string; icon: typeof Crop }[] = [
    { id: "texture-enhance", kinds: ["image"], title: "质感增强", description: "调整色调和细节，实时对照原图，按原尺寸导出。", icon: Sparkles },
    { id: "image-crop", kinds: ["image"], title: "图片裁切", description: "框选需要保留的区域，导出新图片。", icon: Crop },
    { id: "image-resize", kinds: ["image"], title: "调整尺寸", description: "指定长边像素，按原比例缩放图片。", icon: ScanLine },
    { id: "image-grid", kinds: ["image"], title: "宫格切分", description: "按行列切分拼图或分镜，每格单独导出。", icon: Grid2X2 },
    { id: "image-tile", kinds: ["image"], title: "图片平铺", description: "拖动重复纹理改变构图，按预览导出 PNG。", icon: Grid3X3 },
    { id: "product-composite", kinds: ["image"], title: "商品合图", description: "试穿服装、组合素材，或让人物手持商品。", icon: Shirt },
    { id: "dual-background-cutout", kinds: ["image"], title: "黑白图抠图", description: "从同一画面的黑底图和白底图还原透明度。", icon: CircleDashed },
    { id: "video-frame", kinds: ["video"], title: "视频截帧", description: "在时间轴标记首帧、尾帧或其他画面，批量截取。", icon: Frame },
    { id: "video-separate", kinds: ["video"], title: "音视频分离", description: "从视频提取音轨，同时保留一份无声视频。", icon: Music2 },
    { id: "instruction-edit", kinds: ["image"], title: "指令改图", description: "分别添加原图与参考图，在指令里按编号引用。", icon: WandSparkles },
    { id: "mask-edit", kinds: ["image"], title: "局部重绘", description: "涂抹要修改的区域，按指令重绘。", icon: Brush },
    { id: "ai-upscale", kinds: ["image", "video"], title: "AI 超分", description: "提高图片或视频的分辨率。", icon: Sparkles },
    { id: "transcription", kinds: ["video", "audio"], title: "转写字幕", description: "识别音视频里的对白，生成带时间码的 SRT。", icon: Captions },
    { id: "file-conversion", kinds: ["image"], title: "文件转换", description: "在本地批量转换 PNG、JPEG 和 WebP 图片。", icon: FileOutput },
];
type ToolsLaunch = { source?: ToolSource; originCanvasId?: string; sourceNodeId?: string };

const originalIcons: Record<AtelierToolId, LucideIcon> = {
    "image-wash": Sparkles, "image-upscale": ImageUpscale, tile: Grid3X3, script: BookOpen,
    edit: Paintbrush, "cutout-repair": SquareDashedMousePointer, "dual-alpha": Blend, motion: Waypoints,
    layers: Layers2, "local-edit": ScanSearch, "media-download": Download, "file-convert": FileOutput,
    "see-through": PersonStanding, "psd-workbench": Layers, "image-extract": Boxes, "svg-editor": PenTool,
    "parallax-poster": PictureInPicture, "image-brush": Brush, "collage-studio": Scissors, "sticker-maker": Sticker,
    "form-fill": Cuboid, "terrain-editor": LandPlot, "hd2d-optimize": Shrink, "gif-merge": Film,
    "sprite-sheet-adjust": AlignCenter, "tile-adjust": Grid2X2Plus, "starter-character": ImagePlus, "pixel-character": Grid3X3,
    "eight-directions": Compass, "scene-generation": Pyramid, "character-actions": Activity,
    "hd2d-character": Box, "effect-library": Wand, "image-matte": Eraser, "free-sequence": Clapperboard,
    "video-frames": Video, "map-stitch": Map, "layer-composer": Images, "spine-lab": Bone,
    "image-process": Focus, "pixel-optimize": Palette, "asset-flow": Diamond, "frame-tween": FastForward,
    "character-parts": Scissors, "psd-ui": PanelsTopLeft, "map-border-expand": Expand, "sketch-ui-psd": PencilRuler,
};

const originalEntries = atelierGroups.flatMap((group) => Array.from<AtelierTool>(group.tools));
const originalId = (id: string) => `atelier:${id}`;
const runtimeSetting = import.meta.env.VITE_ATELIER_RUNTIME_URL as string | undefined;
const enabledOriginal = new Set((import.meta.env.VITE_ATELIER_ENABLED_TOOLS as string | undefined)?.split(",").filter(Boolean));
const NativeTool = lazy(async () => ({ default: (await import("./atelier-native")).AtelierNativeTool }));
const isNativeTool = (id: string | undefined): id is AtelierNativeToolId =>
    id === "psd-ui" || id === "sketch-ui-psd" || id === "see-through" || id === "psd-workbench" || id === "layers" ||
    id === "cutout-repair" || id === "image-extract";

function ToolsWorkspace({ launch, initialTool }: { launch: ToolsLaunch | null; initialTool?: string }) {
    const source = launch?.source;
    const origin = launch?.originCanvasId;
    const runtime = atelierRuntimeUrl(runtimeSetting, window.location.origin);
    const runtimeEnabled = (id: string) => runtime && (enabledOriginal.has("all") || enabledOriginal.has(id));
    const originalAvailable = (entry: AtelierTool) => isNativeTool(entry.id) || runtimeEnabled(entry.id);
    const [activeTool, setActiveTool] = useState(initialTool);
    const [category, setCategory] = useState("all");
    const [query, setQuery] = useState("");
    const tool = tools.find((item) => item.id === activeTool);
    const originalTool = originalEntries.find((item) => originalId(item.id) === activeTool && originalAvailable(item));
    const originalSource = source && (originalTool?.kinds as readonly ToolSource["kind"][] | undefined)?.includes(source.kind) ? source : undefined;
    const useOriginalLayers = originalTool && ["layers", "cutout-repair", "image-extract"].includes(originalTool.id) &&
        runtimeEnabled(originalTool.id);
    if (originalTool && isNativeTool(originalTool.id) && !useOriginalLayers) return <WorkspacePage className="tools-page tools-detail">
        <Suspense fallback={<p role="status">正在打开工作台…</p>}>
            <NativeTool sourceNodeId={launch?.sourceNodeId} title={originalTool.title} key={JSON.stringify([originalTool.id, origin, launch?.sourceNodeId, originalSource?.resourceId])}
                toolId={originalTool.id} projectId={origin} initialSource={originalSource} onBack={() => setActiveTool(undefined)} />
        </Suspense>
    </WorkspacePage>;

    if (originalTool && runtime) return <WorkspacePage className="tools-page tools-detail tools-atelier-detail">
        <AtelierToolFrame key={originalTool.id} tool={originalTool} runtime={runtime} relay={relayAtelierTool} onBack={() => setActiveTool(undefined)}
            originCanvasId={origin} initialSource={originalSource} />
    </WorkspacePage>;

    if (tool) return <WorkspacePage className={`tools-page tools-detail tools-detail-${tool.id}`}>
        <ToolWorkbench
            key={tool.id}
            tool={tool.id}
            title={tool.title}
            onBack={() => setActiveTool(undefined)}
            mediaKinds={tool.kinds}
            initialSource={source && tool.kinds.includes(source.kind) ? source : undefined}
            originCanvasId={origin}
            sourceNodeId={launch?.sourceNodeId}
        />
    </WorkspacePage>;

    const availableOriginalIds = new Set(originalEntries.filter(originalAvailable).map((item) => item.id));
    const entries = [
        ...atelierGroups.flatMap(group => Array.from<AtelierTool>(group.tools).filter(originalAvailable)
            .map(item => ({ ...item, id: originalId(item.id), icon: originalIcons[item.id], group: group.id }))),
        ...tools.filter(({ id }) => {
            const replacement = replacements[id];
            return !replacement || !availableOriginalIds.has(replacement);
        }).map(item => ({ ...item, group: "basic" as const })),
    ];
    return <WorkspacePage className="tools-page tools-directory">
        <ToolboxNavigation />
        <ToolDirectory entries={entries} source={source} open={setActiveTool}
            category={category} setCategory={setCategory} query={query} setQuery={setQuery} />
    </WorkspacePage>;
}

export default function ToolsPage() {
    const location = useLocation();
    const [params] = useSearchParams();
    const launch = location.state as ToolsLaunch | null;
    const initialTool = params.get("tool");
    if (toolboxTab(params) === "tools") {
        return <ToolsWorkspace key={location.key} launch={launch} initialTool={initialTool || undefined} />;
    }
    return <Suspense fallback={<main aria-busy="true" className="app-user-content h-full"><ToolboxNavigation /></main>}>
        <ToolboxCatalog key={params.get("delivery")} />
    </Suspense>;
}
