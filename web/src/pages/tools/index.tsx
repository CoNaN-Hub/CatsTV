import { lazy, Suspense, useState } from "react";
import { Input } from "antd";
import { Activity, ArrowUpRight, BookOpen, Box, Brush, Captions, CircleDashed, Compass, Cpu, Crop, Diamond, Download, Eraser, FastForward, FileOutput, Film, Frame, Grid2X2, Grid3X3, ImagePlus, Layers, Layers2, Map, Music2, Paintbrush, Scan, ScanLine, Scissors, Search, Shirt, Sparkles, Star, WandSparkles, type LucideIcon } from "lucide-react";
import { useLocation, useSearchParams } from "react-router";

import { WorkspacePage } from "@/components/layout/workspace-page";
import { Tooltip } from "@/components/ui/base/tooltip";
import { atelierGroups, type AtelierTool, type AtelierToolId } from "./atelier/catalog";
import { AtelierToolFrame, atelierRuntimeUrl } from "./atelier/frame";
import { relayAtelierTool } from "./atelier/relay";
import { AtelierToolTabs } from "./atelier/tool-tabs";
import type { AtelierNativeToolId } from "./atelier-native";
import { localModelNames, toolLocalModels } from "./tool-local-models";
import { ToolWorkbench } from "./tool-workbench";
import type { AiToolKind, ToolSource } from "./tools-ai-contract";
import type { ToolKind } from "./tools-media";
import { toolboxTab } from "@/pages/applications/navigation";
import { ToolboxNavigation } from "./toolbox-navigation";
import "./tools.css";

const ToolboxCatalog = lazy(() => import("@/pages/applications"));

type ToolId = ToolKind | AiToolKind | "image-tile" | "dual-background-cutout" | "texture-enhance" | "file-conversion";
type CatalogTool = { id: string; kinds: readonly ToolSource["kind"][]; title: string; description: string; icon: LucideIcon };
type CatalogCategory = "all" | ToolSource["kind"] | (typeof atelierGroups)[number]["id"] | "basic";
const mediaLabels = { image: "图片", video: "视频", audio: "音频" };
const tools: readonly { id: ToolId; kinds: readonly ToolSource["kind"][]; title: string; description: string; icon: typeof Crop }[] = [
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
const favoriteKey = "beeftv:tools:favorites";

function readFavorites(): string[] {
    try {
        const value: unknown = JSON.parse(localStorage.getItem(favoriteKey) || "[]");
        return Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : [];
    } catch {
        return [];
    }
}

type ToolsLaunch = { source?: ToolSource; originCanvasId?: string; sourceNodeId?: string };

const originalIcons: Record<AtelierToolId, LucideIcon> = {
    "image-wash": Sparkles, "image-upscale": Scan, tile: Grid3X3, script: BookOpen,
    edit: Paintbrush, "cutout-repair": Scan, "dual-alpha": CircleDashed, motion: Film,
    layers: Layers2, "local-edit": Scan, "media-download": Download, "file-convert": FileOutput,
    "see-through": Layers, "psd-workbench": Layers2, "image-extract": Layers, "svg-editor": Layers2,
    "parallax-poster": Film, "image-brush": Paintbrush, "collage-studio": Scissors, "sticker-maker": Sparkles,
    "form-fill": CircleDashed,
    "terrain-editor": Map, "hd2d-optimize": Box, "gif-merge": Film, "sprite-sheet-adjust": Film,
    "tile-adjust": Grid3X3, "starter-character": ImagePlus, "pixel-character": Grid3X3,
    "eight-directions": Compass, "scene-generation": Map, "character-actions": Activity,
    "hd2d-character": Grid3X3, "effect-library": Sparkles, "image-matte": Eraser, "free-sequence": Film,
    "video-frames": Film, "map-stitch": Map, "layer-composer": Layers2, "spine-lab": Layers2,
    "image-process": WandSparkles, "pixel-optimize": Scan, "asset-flow": Diamond, "frame-tween": FastForward,
    "character-parts": Scissors, "psd-ui": Layers2, "map-border-expand": Scan, "sketch-ui-psd": Paintbrush,
};

const originalEntries = atelierGroups.flatMap((group) => Array.from<AtelierTool>(group.tools));
const originalId = (id: string) => `atelier:${id}`;
const atelierReplacements: Partial<Record<ToolId, AtelierToolId>> = {
    "texture-enhance": "image-wash", "image-tile": "tile", "dual-background-cutout": "dual-alpha", "file-conversion": "file-convert",
};
const runtimeSetting = import.meta.env.VITE_ATELIER_RUNTIME_URL as string | undefined;
const enabledOriginal = new Set((import.meta.env.VITE_ATELIER_ENABLED_TOOLS as string | undefined)?.split(",").filter(Boolean));
const NativeTool = lazy(async () => ({ default: (await import("./atelier-native")).AtelierNativeTool }));
const isNativeTool = (id: string | undefined): id is AtelierNativeToolId =>
    id === "psd-ui" || id === "sketch-ui-psd" || id === "see-through" || id === "psd-workbench";

function ToolsWorkspace({ launch, initialTool }: { launch: ToolsLaunch | null; initialTool?: string }) {
    const source = launch?.source;
    const origin = launch?.originCanvasId;
    const runtime = atelierRuntimeUrl(runtimeSetting, window.location.origin);
    const originalAvailable = (entry: AtelierTool) => isNativeTool(entry.id) || Boolean(runtime && (enabledOriginal.has("all") || enabledOriginal.has(entry.id)));
    const [activeTool, setActiveTool] = useState(initialTool);
    const [category, setCategory] = useState<CatalogCategory>(source?.kind || "all");
    const [query, setQuery] = useState("");
    const [favorites, setFavorites] = useState(readFavorites);
    const tool = tools.find((item) => item.id === activeTool);
    const originalTool = originalEntries.find((item) => originalId(item.id) === activeTool && originalAvailable(item));
    const backPath = origin ? `/canvas/${encodeURIComponent(origin)}` : "/create";

    const toggleFavorite = (id: string) => {
        const next = favorites.includes(id) ? favorites.filter((value) => value !== id) : [...favorites, id];
        setFavorites(next);
        try { localStorage.setItem(favoriteKey, JSON.stringify(next)); } catch { /* In-memory favorites still work. */ }
    };

    const originalSource = source && (originalTool?.kinds as readonly ToolSource["kind"][] | undefined)?.includes(source.kind) ? source : undefined;
    if (originalTool && isNativeTool(originalTool.id)) return <WorkspacePage className="tools-page tools-detail">
        <AtelierToolTabs title={originalTool.title} canvasId={origin} onClose={() => setActiveTool(undefined)} />
        <Suspense fallback={<p role="status">正在打开工作台…</p>}>
            <NativeTool key={originalTool.id} toolId={originalTool.id} projectId={origin} initialSource={originalSource} onBack={() => setActiveTool(undefined)} />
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
            description={tool.id === "video-separate" ? "从视频提取独立音轨、无声视频，或同时输出两份文件。" : tool.description}
            onBack={() => setActiveTool(undefined)}
            mediaKinds={tool.kinds}
            initialSource={source && tool.kinds.includes(source.kind) ? source : undefined}
            originCanvasId={origin}
            sourceNodeId={launch?.sourceNodeId}
        />
    </WorkspacePage>;

    const term = query.trim().toLowerCase();
    const selectedMedia = category === "image" || category === "video" || category === "audio" ? category : undefined;
    const matches = (item: CatalogTool) => {
        if (selectedMedia && !item.kinds.includes(selectedMedia)) return false;
        const models = toolLocalModels(item.id).map(({ id }) => localModelNames[id]);
        const modelTerms = models.length ? `本地模型 ${models.join(" ")}` : "";
        return `${item.title} ${item.description} ${modelTerms}`.toLowerCase().includes(term);
    };
    const sortFavorites = (items: CatalogTool[]) => items.sort((a, b) => Number(favorites.includes(b.id)) - Number(favorites.includes(a.id)));
    const availableOriginalIds = new Set(originalEntries.filter(originalAvailable).map((item) => item.id));
    const groups = [
        ...atelierGroups.map(({ id, title, label, tools: entries }) => ({
            id, title, label,
            available: Array.from<AtelierTool>(entries).filter(originalAvailable)
                .map<CatalogTool>((item) => ({ ...item, id: originalId(item.id), icon: originalIcons[item.id] })),
        })),
        { id: "basic" as const, title: "基础工具", label: "", available: tools.filter(({ id }) => {
            const replacement = atelierReplacements[id];
            return !replacement || !availableOriginalIds.has(replacement);
        }) },
    ];
    const matchingGroups = groups
        .filter((group) => category === "all" || selectedMedia || group.id === category)
        .map((group) => ({ ...group, items: sortFavorites(group.available.filter(matches)) }))
        .filter((group) => group.items.length);

    const renderCards = (items: CatalogTool[]) => <div className="tools-catalog">
        {items.map((item) => {
            const Icon = item.icon;
            const starred = favorites.includes(item.id);
            const localModels = toolLocalModels(item.id);
            return <article className="tools-card" key={item.id}>
                <button className="tools-card-open" type="button" onClick={() => setActiveTool(item.id)} aria-label={item.title}
                    aria-description={localModels.length ? `本地模型 ${localModels.map(({ id }) => localModelNames[id]).join("、")}` : undefined}>
                    <Icon className="tools-card-icon" strokeWidth={1.6} aria-hidden="true" />
                    <div className="tools-card-copy"><strong>{item.title}</strong><span>{item.description}</span>
                        {localModels.length ? <span className="tools-card-model"><Cpu size={12} aria-hidden="true" />本地模型</span> : null}
                    </div>
                    <ArrowUpRight className="tools-card-arrow" aria-hidden="true" />
                </button>
                <Tooltip title={starred ? "取消常用" : "设为常用"}>
                    <button className="tools-card-favorite" type="button" aria-label={`${item.title} · 常用`} aria-pressed={starred} onClick={() => toggleFavorite(item.id)}>
                        <Star aria-hidden="true" />
                    </button>
                </Tooltip>
            </article>;
        })}
    </div>;
    return <WorkspacePage className="tools-page tools-directory">
        <ToolboxNavigation backPath={origin ? backPath : "/"} />
        <h1 className="sr-only">工具</h1>
        <div className="tools-filter-row">
            <div className="tools-categories" role="group" aria-label="工具分类">
                <button type="button" aria-pressed={category === "all"} onClick={() => setCategory("all")}>全部</button>
                {groups.filter((group) => group.available.length).map(({ id, title, available }) => <button type="button" data-tool-group={id} key={id} aria-pressed={category === id} onClick={() => setCategory(id)}>
                    <span className="tools-group-dot" aria-hidden="true" />{title}<span className="tools-group-count">{available.length}</span>
                </button>)}
                {(["image", "video", "audio"] as const).map((kind) => <button type="button" key={kind} aria-pressed={category === kind} onClick={() => setCategory(kind)}>{mediaLabels[kind]}</button>)}
            </div>
            <Input allowClear prefix={<Search aria-hidden="true" />} aria-label="搜索工具" placeholder="搜索工具" value={query} onChange={(event) => setQuery(event.target.value)} />
        </div>
        {source ? <p className="tools-input-context">来自画布 <span>{source.name}</span></p> : null}
        {matchingGroups.map(({ id, title, label, items }) => <section className="tools-atelier-group" data-tool-group={id} key={id} aria-label={title}>
            <header className="tools-group-header">
                <h2><span className="tools-group-dot" aria-hidden="true" />{title}{label ? <span className="tools-group-label">{label}</span> : null}</h2>
                <span className="tools-group-count">{items.length}</span>
            </header>
            {renderCards(items)}
        </section>)}
        {!matchingGroups.length ? <p className="tools-empty-state" role="status">没有找到匹配的工具。</p> : null}
    </WorkspacePage>;
}

export default function ToolsPage() {
    const location = useLocation();
    const [params] = useSearchParams();
    const launch = location.state as ToolsLaunch | null;
    const initialTool = params.get("tool");
    if (toolboxTab(params) === "tools" || tools.some(tool => tool.id === initialTool)) {
        return <ToolsWorkspace key={location.key} launch={launch} initialTool={initialTool || undefined} />;
    }
    const origin = launch?.originCanvasId;
    return <Suspense fallback={<main aria-busy="true" className="app-user-content h-full"><ToolboxNavigation backPath={origin ? `/canvas/${encodeURIComponent(origin)}` : "/"} /></main>}>
        <ToolboxCatalog backPath={origin ? `/canvas/${encodeURIComponent(origin)}` : "/"} originCanvasId={origin} />
    </Suspense>;
}
