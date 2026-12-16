import { CanvasNodeType } from "@/types/canvas";

export const CANVAS_CREATE_SHORTCUTS = {
    [CanvasNodeType.Text]: "T",
    [CanvasNodeType.Image]: "I",
    [CanvasNodeType.Video]: "V",
    upload: "U",
} as const;

export type CanvasCreateShortcut = keyof typeof CANVAS_CREATE_SHORTCUTS;
const createCommands = Object.keys(CANVAS_CREATE_SHORTCUTS) as CanvasCreateShortcut[];

export function getCanvasCreateCommand(event: KeyboardEvent) {
    if (event.defaultPrevented || event.isComposing || event.repeat || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    const key = event.key.toUpperCase();
    return createCommands.find(command => CANVAS_CREATE_SHORTCUTS[command] === key);
}

export type CanvasShortcutItem = {
    id: string;
    title: string;
    keys: string[][];
};

export const CANVAS_SHORTCUTS: CanvasShortcutItem[] = [
    { id: "search", title: "搜索画布节点", keys: [["⌘", "F"]] },
    { id: "assistant", title: "打开／关闭助手", keys: [["⌘", "J"]] },
    { id: "focus", title: "进入专注模式", keys: [["⌘", "Shift", "F"]] },
    { id: "add-text", title: "添加文本节点", keys: [[CANVAS_CREATE_SHORTCUTS.text]] },
    { id: "add-image", title: "添加图片节点", keys: [[CANVAS_CREATE_SHORTCUTS.image]] },
    { id: "add-video", title: "添加视频节点", keys: [[CANVAS_CREATE_SHORTCUTS.video]] },
    { id: "upload", title: "上传", keys: [[CANVAS_CREATE_SHORTCUTS.upload]] },
    { id: "move-tool", title: "切换移动工具", keys: [["Shift", "V"]] },
    { id: "hand-tool", title: "切换抓手工具", keys: [["H"]] },
    { id: "select-all", title: "全选节点", keys: [["⌘", "A"]] },
    { id: "zoom-in", title: "放大画布", keys: [["⌘", "+"]] },
    { id: "zoom-out", title: "缩小画布", keys: [["⌘", "−"]] },
    { id: "actual-size", title: "恢复 100%", keys: [["⌘", "1"]] },
    { id: "fit-canvas", title: "适应全部节点", keys: [["⌘", "0"], ["⌘", "2"]] },
    { id: "fit-selection", title: "适应选中节点", keys: [["⌘", "3"]] },
    { id: "escape", title: "关闭节点搜索", keys: [["Esc"]] },
];
