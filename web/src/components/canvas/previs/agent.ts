import type { Change, Plan } from "./workflow-types";
import type { Production } from "./production";

export type Request = { canvas: string; node: string; text: string; id: string; session: string; after: string; time: number };
export type Exchange = { text: string; reply: string; tool?: Request };
export function wantsPrevis(text: string, selected: boolean) {
    const first = text.trim().split("\n", 1)[0];
    if (/^(?:请问|解释|什么是|如何|怎么)|[吗？?]$|不要.*白模/.test(first) && !/^白模预演[：:]/.test(first)) return false;
    if (selected && direct(text, true)) return true;
    return (
        /白模预演|白模排演|预演白模/.test(first) ||
        (selected &&
            /镜|机位|排演|预演|表演|走位|演员|摄影|对白|复核|返修|穿帮|动作|审片|场景|布景|预览|播放|导出预演视频|导出逐镜视频/.test(
                text,
            ))
    );
}

type Decision = {
    op: "export" | "generate" | "local" | "inspect" | "repair" | "play" | "lock" | "camera" | "reply" | Change["scope"];
    shots?: number[];
    answer?: string;
    unlock?: boolean;
    zoom?: "in" | "out";
    format?: string;
    output?: string;
};
export function direct(text: string, existing: boolean): Decision | undefined {
    if (/^(?:请|帮我|请帮我)?(?:打开|进入|启动|新建|添加|创建)(?:一个)?(?:AI\s*)?白模预演(?:节点|工作台)?[。！!]?$/i.test(text.replace(/\s/g, "")))
        return { op: "reply", answer: existing ? "已打开右侧工作台，可以继续调整镜头。" : "已打开右侧工作台。把剧本发在这里，或直接描述想拍的场景。" };
    text = text.replace(/^白模预演[，：: ]+/, "").trim();
    const output = new Map([
        ["导出预演视频", "previs"],
        ["导出分镜图", "frames"],
        ["导出逐镜视频", "clips"],
        ["导出分镜脚本", "script"],
    ]).get(text);
    if (output) return { op: "export", output };
    if (/^(?:播放|预览|播放预演|播放白模预演)$/.test(text)) return { op: "play" };
    if (/^(?:复核|检查|审片|看图复核|检查穿帮|复核预演)$/.test(text)) return { op: "inspect" };
    if (/^(?:自动返修|复核并自动返修)$/.test(text)) return { op: "repair" };
    const match = /^第\s*(\d+|[一二三四五六七八九十])\s*镜(?:头)?\s*(推近|拉远|锁定|解锁)$/.exec(text);
    if (match) {
        const shots = [Number(match[1]) || "零一二三四五六七八九十".indexOf(match[1])];
        return /锁/.test(match[2])
            ? { op: "lock", shots, unlock: match[2] === "解锁" }
            : { op: "camera", shots, zoom: match[2] === "推近" ? "in" : "out" };
    }
    if (/^(?:使用|用|按)?本地规则排演/.test(text)) return { op: "local" };
    if (!existing && !/[?？]$/.test(text.split("\n", 1)[0]) && !/^(如何|怎么|请问|能否)/.test(text))
        return { op: "generate", format: text.includes("竖屏") ? "9:16" : undefined };
}

export async function decide(job: Production, text: string, history: Exchange[]) {
    const { current, work } = job.session;
    const quick = direct(text, !!current?.shots);
    if (quick) return quick;
    const { generateForSkill } = await import("./workflow-model");
    const plan: Plan | undefined = work?.prepared?.plan;
    const ops = ["reply", "generate", "inspect", "repair", "acting", "scene", "camera", "plan", "play"];
    const answer = await generateForSkill(job.run, {
        id: "trumanmap-director",
        signal: job.signal,
        attempt: 1,
        feedback: [],
        instructions:
            "你是 Cat’s TV Super Agent 的白模导演。按当前要求选择操作。问答、不明确、无法执行时用 reply 并用中文回答。仅明确要求新建或重排全剧用 generate。局部修改用 acting 表演、camera 摄影、plan 剧情；scene 是全场布景。shots 用从 1 开始的镜号数组，全部时为空。inspect 审片，repair 自动返修。不要声称已执行。",
        schema: {
            type: "object",
            required: ["op", "shots", "answer"],
            properties: {
                op: { enum: ops },
                shots: { type: "array", items: { type: "integer" } },
                answer: { type: "string" },
            },
        },
        input: {
            history: history.slice(-3).map(({ text, reply }) => ({ text, reply })),
            title: plan?.title,
            shots: plan?.shots ?? current?.shots,
            locked: current?.locked,
            review: work?.review,
            request: text,
        },
    });
    const v: Decision = JSON.parse(answer);
    if (!ops.includes(v?.op) || !Array.isArray(v.shots) || !v.shots.every(Number.isInteger) || typeof v.answer !== "string")
        throw new Error("未能确认要调整的镜头，请补充镜号和要求");
    return { op: v.op, shots: v.shots, answer: v.answer };
}
