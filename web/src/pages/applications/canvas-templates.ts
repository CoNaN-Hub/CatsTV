import { nanoid } from "nanoid";
import { createCanvasNode, createStoryboardRow } from "@/lib/canvas/canvas-project-domain";
import { createShortDramaPipeline } from "@/lib/canvas/canvas-short-drama";
import { createWorkspaceCanvasProject } from "@/services/workspace-project-repository";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

function storyboard() {
    const { nodes, connections } = createShortDramaPipeline({ x: 1020, y: 360 });
    const [style, story, script] = nodes;
    style.title = "项目画风";
    style.metadata = { ...style.metadata, content: "竖屏写实短片，沙尘中的暖色逆光，低饱和度。用水瓶的反光衔接镜头。", workflowDescription: "暖色写实" };
    story.metadata = { ...story.metadata, content: "小满在废弃水塔下等了一天。老刀从沙尘中走来，递给她最后一瓶水，自己却没有喝。" };
    script.title = "水塔下的重逢";
    script.metadata = { ...script.metadata, storyboard: {
        visibleColumns: ["shotNumber", "durationSeconds", "videoMotionPrompt", "dialogue", "assets"],
        referenceNodeIds: [],
        rows: [
            createStoryboardRow(1, { durationSeconds: 4, videoMotionPrompt: "从水塔顶端缓缓下摇，老刀攥着一瓶水从风沙中走来。", dialogue: "小满，接着。" }),
            createStoryboardRow(2, { durationSeconds: 3, videoMotionPrompt: "切到小满的手，阳光透过瓶身晃过她的脸，她抬头望向老刀。", dialogue: "那你呢？" }),
        ],
    } };
    return { nodes, connections };
}

function connect(from: CanvasNodeData, to: CanvasNodeData) {
    return { id: nanoid(), fromNodeId: from.id, toNodeId: to.id };
}

function mediaTemplate(video: boolean) {
    const brief = createCanvasNode(CanvasNodeType.Text, { x: 220, y: 360 }, {
        content: video ? "用一个连续镜头拍出水的珍贵。主体是尘土中一只手递出的透明水瓶。" : "小满穿着褪色的蓝色外套，怀里抱着旧布兔。保持人物五官、发型和服饰一致。",
    });
    brief.title = video ? "镜头意图" : "角色设定";
    const prompt = video ? "低机位特写，塑料水瓶斜靠在帆布包上，逆光穿过瓶内的水，背景是虚焦的水塔。" : "灰色影棚背景，全身正面肖像，自然站姿，柔和侧光，写实质感。";
    const first = createCanvasNode(CanvasNodeType.Image, { x: 680, y: 360 }, { prompt, composerContent: prompt }, { width: 360, height: 320 });
    first.title = video ? "视频首帧" : "角色参考图";
    const next = video ? "镜头缓慢推近，一只手拿起水瓶，光斑掠过镜头，瓶里的水晃动后逐渐平静。" : "以参考图中的人物为原型，横向并排绘制正面、侧面、背面三视图，等比例，统一照明。";
    const last = createCanvasNode(video ? CanvasNodeType.Video : CanvasNodeType.Image, { x: 1180, y: 360 }, {
        prompt: next, composerContent: next,
        ...video && { videoEditOperation: "image_to_video", videoStartFrameNodeId: first.id },
    }, { width: 440, height: 248 });
    last.title = video ? "运镜与动作" : "角色三视图";
    return { nodes: [brief, first, last], connections: [connect(brief, first), connect(first, last)] };
}

export async function createFromTemplate(kind: "storyboard" | "character" | "video", title: string) {
    const content = kind === "storyboard" ? storyboard() : mediaTemplate(kind === "video");
    return createWorkspaceCanvasProject(title, undefined, content);
}
