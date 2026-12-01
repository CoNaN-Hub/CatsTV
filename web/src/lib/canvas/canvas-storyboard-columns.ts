import type { StoryboardColumn, StoryboardRow } from "@/types/canvas";

export const STORYBOARD_COLUMNS: Array<{ label: string; value: StoryboardColumn }> = [
    { label: "序号", value: "shotNumber" },
    { label: "时长", value: "durationSeconds" },
    { label: "画面描述", value: "plotDescription" },
    { label: "台词/旁白", value: "dialogue" },
    { label: "镜头意图", value: "narrativeIntent" },
    { label: "观众视点", value: "viewerPOV" },
    { label: "表演调度", value: "performanceBlocking" },
    { label: "景别", value: "shotSize" },
    { label: "情绪", value: "emotion" },
    { label: "光影氛围", value: "lightingAndAtmosphere" },
    { label: "音效", value: "audioEffects" },
    { label: "镜头设计", value: "camera" },
    { label: "运镜", value: "motion" },
    { label: "时间节拍", value: "timeBeats" },
    { label: "图片提示词", value: "imageGenerationPrompt" },
    { label: "视频提示词", value: "videoMotionPrompt" },
    { label: "关联资产", value: "assets" },
    { label: "连续性出口", value: "continuityOut" },
    { label: "负面要求", value: "negativePrompt" },
];

export const STORYBOARD_CONTENT_COLUMNS = [
    { label: "视频提示词", value: "videoMotionPrompt" },
    { label: "图片提示词", value: "imageGenerationPrompt" },
    { label: "画面描述", value: "plotDescription" },
] as const;
export type StoryboardContentColumn = (typeof STORYBOARD_CONTENT_COLUMNS)[number]["value"];
const defaults: StoryboardColumn[] = ["shotNumber", "durationSeconds", "videoMotionPrompt", "dialogue", "assets"];
const previousDefaults: StoryboardColumn[][] = [defaults,
    ["shotNumber", "durationSeconds", "plotDescription", "dialogue"],
    ["shotNumber", "plotDescription", "videoMotionPrompt", "dialogue"]];

export function storyboardContentColumn(rows: StoryboardRow[]): StoryboardContentColumn {
    return STORYBOARD_CONTENT_COLUMNS.find(column => rows.some(row => row[column.value]?.trim()))?.value ?? "videoMotionPrompt";
}

export function resolveStoryboardVisibleColumns(columns: StoryboardColumn[] | undefined, rows: StoryboardRow[], customized = false): StoryboardColumn[] {
    if (customized && columns?.length) return columns;
    const defaultSelection = !columns?.length || previousDefaults.some(set => set.length === columns.length && set.every(column => columns.includes(column)));
    if (!defaultSelection) return columns!;
    const content = STORYBOARD_CONTENT_COLUMNS.filter(column => rows.some(row => row[column.value]?.trim())).map(column => column.value);
    return [...new Set<StoryboardColumn>([...defaults, ...content])];
}
