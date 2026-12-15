import type { TextReference } from "./pasted-files";

export const bridgePrefix = "CATSTV-TAPNOW/1\n";

const names = new Map(Object.entries({
    "3d-scene-director": "3D 场景导演",
    "ai-influencer-studio": "AI 博主创作",
    "animation-studio": "动画工作室",
    "astra-studio": "Astra 影片制作",
    "banana-prompt-copilot": "Banana 图像提示词助手",
    "client-surface-routing": "客户端任务分配",
    "commerce-ad-studio": "电商广告制作",
    "depth-video-studio": "景深视频制作",
    "digital-human-video": "数字人视频",
    "explain-how-it-made": "作品制作解析",
    "fable-code-video-studio": "Fable 代码视频",
    "fish-audio-lab": "Fish 音频工作室",
    "gemini-argon-studio": "Gemini Argon 互动创作",
    "gpt-image2-prompt-copilot": "GPT Image 2 图像提示词助手",
    "html-beat-morph-video": "HTML 节拍变形视频",
    "kling-prompt-copilot": "可灵视频提示词助手",
    "minimax-h3-prompt-copilot": "MiniMax H3 提示词助手",
    "minimax-m4-studio": "MiniMax M4 创作",
    "one-take-film": "一镜到底",
    "opus55-motion-icon": "Opus 5.5 动态图标",
    "plugin-guide": "插件指南",
    "primordia-character-asset-pack": "Primordia 角色素材包",
    "primordia-shot-planning": "Primordia 镜头规划",
    "seed-audio-studio": "Seed 音频工作室",
    "seedance-2-prompt-copilot": "Seedance 2 视频提示词助手",
    "skill-creator": "技能制作",
    skrull: "Skrull 短视频模板",
    "skrull-anything": "Skrull 视频再创作",
    "social-media-content-studio": "社交媒体内容创作",
    "whitebox-to-film": "白模转影片",
    "youtube-product-video": "YouTube 产品视频",
}));

const idsByName = new Map([...names].map(([id, name]) => ["TapNow · " + name, id]));
idsByName.set("Seedance 2.5 视频提示词助手 · Cat’s TV 适配版", "seedance-2-5-prompt-copilot");

export function tapNowSlug(name: string) { return idsByName.get(name); }

// Local production notes, keyed by the document topic. Never treat script paths as runnable files.
const notes: [RegExp, string][] = [
    [/delivery-format|audio-and-mux|audio-render-pipeline/, "保留干声、环境、音乐三轨。以视频为主时钟对齐片头瞬态和片尾收声。记录采样率、声道、封装、目标时长及首尾偏移，试听爆音和断尾。"],
    [/audio-drama|audiobook|bilingual|director-cues/, "按角色和情绪转折切段，分别标注呼吸、重读、距麦感与停顿。先试读开头和冲突段，对齐跨段音色，导出带段号的干声与合成表。"],
    [/depth-pass|generation-and-chaining/, "按前、中、后景标出边缘与遮挡，近景移动幅度最大。以每段最后稳定帧作为下一段输入，复核接缝的视差方向、重影和背景破洞。"],
    [/content-contract|scene-contract/, "逐段填写编号、起止时间、输入素材、入场姿态、变化事件、终态与下一段依赖。禁止同一时间段争用同一图层。对照上一段终态确认接续。"],
    [/webgpu|3d-web-page|sketch-to-game|3d-game|web-app-build/, "先定义坐标、输入事件、镜头与重置条件，用简单几何验证交互，再加载纹理。为不支持硬件加速的设备提供静态视图。测试缩放、失焦及重新进入。"],
    [/prompt-patterns|prompt-architecture/, "按主体、背景、镜头、光线、保留项和排除项组织提示词。例如桌面陶杯，侧逆光，固定机位，保留釉面纹理，背景无文字。视频再补充起止动作和时间段，图像只描述一个时刻。"],
    [/platform-playbooks|linkedin|short-form|repurpose/, "同一主题分别写一段可独立阅读的短文和一个静音可懂的竖屏分镜。保留原始事实与署名，对照平台检查标题截断、首屏重点和互动引导。"],
    [/grader|analyzer|comparator|schemas/, "为每条样例列出样例 ID、输入、可观察的验收条件、匿名输出、证据位置、逐项得分和理由。先独立评分再对照差异，无法复现的项不计入通过率。"],
    [/catalog|tutorial/, "列出当前实际安装的插件及可用入口。选一个最小任务，逐步说明输入、操作、成功标志及失败后如何撤回。"],
    [/00-index/, "先辨别生成、续写或修复任务，再按输入素材类型选择对应章节。列出采用的参考文件、取舍原因和最终验收项。"],
    [/ranking|countdown|versus|starting-lineup|award-show/, "固定评价维度与排序依据。每屏揭晓一项，保留上一名作比较，末屏并列展示第一名和获选理由。"],
    [/street-interview|podcast|game-show|quiz|comment-reply|chat-story/, "先写一个可在一句话内回答的问题。按说话人拆分提问、停顿、回应和反应镜头。揭晓前检查字幕没有提前给出答案。"],
    [/vhs|cctv|mockumentary|breaking-news|broadcast|trailer|news/, "给每个镜头标明素材来源、视角和时间。模拟画面持续标注演绎，时间码与事件顺序一致。先交代环境，再展示变化和结局。"],
    [/day|grwm|outfit|dump|wrapped|receipt|sign-grid|pov|post-story|before-after/, "按同一人物或主题选三个变化节点。每张卡保留一致的构图锚点，标注时间、动作与一句说明。结尾复现开场构图供对比。"],
    [/dance|beat-grid|voice-timing|timeline|scene-script/, "以可读音轨或剧本为准列出开始、结束、重音、动作和切点。没有声音时标为暂估。相邻区间首尾相接，最后一个出点对齐总时长。"],
    [/rights|consent|safety|policy/, "逐项列出肖像、声音、音乐、商标与素材的来源、授权范围和发布渠道。无法确认的项目先换成虚构角色、自录对白或无品牌道具。"],
    [/model-check|capabilities|runtime|source-ledger/, "对照本次实际可用工具记录输入类型、版本、限制和验证依据。先用一个最小输入说明预期结果。工具不可用时交付参数清单与替代流程。"],
    [/audio|dubbing|voice|sound|read|director-cues|chapter|video-pack|working-with-video/, "建立分轨表，标注角色、台词、入点、出点、语速、读音和环境声。先校对专名及数字，再按停顿切句，试听或标明未试听，避免音乐盖过对白。"],
    [/product|commercial|commerce|brand|ads|ugc|launch|youtube|strategy/, "从实物与资料确认一个卖点，写出使用前、演示、结果与行动提示四个镜头。产品外形和标志保持一致，逐句关联证据，删除无依据的效果承诺。"],
    [/prompt|reference|directing|cue|recast/, "按素材编号明确身份、空间和动作各自由哪一份控制。写一条包含主体、动作、光线、视角和禁止变化项的完整指令。修改时固定其他条件，只改目标属性。"],
    [/casting|animals|character|identity|asset|caricature|anime/, "为每位主体记录轮廓、比例、服装、材质与标志性动作。建立正面和侧面基准，分别核对近景表情、全身姿势及遮挡后的身份连续性。"],
    [/3d|blocking|scene|depth|whitebox|take|world|capture|property/, "先画俯视布局，以主体高度为单位标位置。列出相机起止点、视线、前中后景和遮挡次序。抽查首中尾三个视角，修正穿模与轴线跳变。"],
    [/render|mux|generation|delivery|export|chaining|production-workflow/, "建立输出清单，逐段写入源文件、帧率、画幅、入出点、音轨和目标格式。对比接缝两端画面和片尾音画长度。缺少渲染器时保留时间表并注明尚未输出。"],
    [/eval|review|quality|grader|comparator|analyzer|repair|refinement|polish|gotchas/, "取正常输入、缺少关键素材、约束冲突三组样例。逐项记录预期、观察证据、偏差和最小修改。固定同一输入复测，未运行的检查标为待验证。"],
    [/intake|asking|input|schemas|contract|index|delivery-format/, "把已有信息整理成字段、类型、取值、来源和是否必需五列。区分缺失与明确为空。只追问会改变交付的必填项，附一份有效输入示例。"],
    [/type|logo|title|poster|motion|spring|seek|animation|visual|art|style/, "设定视觉中心、字号层级、色板与留白。给入场、停留、退场标出关键帧和缓动。按最小显示尺寸核对文字，循环时比对首尾位置与速度。"],
    [/game|web-app|widget/, "列出初始状态、操作、反馈与重置路径。先验证一个完整交互回合，再检查空输入、重复点击、尺寸变化和低性能环境的降级呈现。"],
    [/course|explain|tutorial|data|report|market|method/, "用一个可验证的问题开场，按前提、过程、结果拆成三步。每步配一份证据和一张示意，标明单位与不确定项，结尾让读者能复现核心步骤。"],
    [/social|platform|repurpose|short-form|linkedin/, "保留同一核心事实，按渠道分别给出开头、画幅、正文长度和结尾动作。检查静音可读性、裁切安全区和链接指向。"],
    [/video|kling|film|cinematic|workflow|design|skit|playbooks|formats|mixkit|site-to-film/, "拆分开场、转折与落点，逐镜给出时长、构图、运动方向、对白和声音。列清素材来源，检查上镜末帧能否顺接下镜首帧。"],
];

function guide(path: string, body: string, name: string) {
    const topic = path.split("/").pop()!.slice(0, -3);
    const note = notes.find(([pattern]) => pattern.test(topic))?.[1];
    if (!note) throw new Error("尚未适配参考文件 " + path);
    const lines = body.split("\n");
    const index = lines.findIndex(line => line.includes(path));
    const context = lines.slice(Math.max(0, index - 1), index + 2).join("\n").trim().slice(0, 900);
    return "# " + name + " · " + topic + "\n\nCat’s TV 独立适配，非 TapNow 原文。\n\n" + note +
        "\n\n## 正文中的使用条件\n\n" + context.replace(/^/gm, "> ") +
        "\n\n按以上条件给出本次任务的具体方案和检查结果。没有运行证据时只交付方案。";
}

export function parseTapNow(value: string) {
    if (!value.startsWith(bridgePrefix) || value.length > 2000000) throw new Error("TapNow 导入内容无效或过长");
    const rows: unknown = JSON.parse(value.slice(bridgePrefix.length));
    if (!Array.isArray(rows) || !rows.length || rows.length > names.size) throw new Error("请重新读取 TapNow 技能");
    const seen = new Set<string>();
    return rows.map(({ id, author, body, desc }: { id: string; author: string; body: string; desc: string }) => {
        const title = names.get(id);
        if (!title || author !== "TapNow" || seen.has(id) || typeof desc !== "string" ||
            typeof body !== "string" || !body.startsWith("# ") || body.length < 300 || body.length > 200000)
            throw new Error("无法识别技能或正文不完整，请重新打开 TapNow 技能详情");
        seen.add(id);
        const paths = new Set(body.match(/\b(?:references|templates|agents|scripts|assets)\/[a-z0-9_./-]+\.(?:md|py|html|txt|json)\b/gi));
        const refs: TextReference[] = [];
        const omitted: string[] = [];
        if (paths.size > 64) throw new Error("引用文件过多");
        for (const path of paths) {
            if (!/^(?:[\w-]+\/)+[\w-]+\.\w+$/.test(path)) throw new Error("无效的引用路径 " + path);
            if (path.endsWith(".md")) refs.push({ path, body: guide(path, body, title) });
            else omitted.push(path);
        }
        const name = "TapNow · " + title;
        const description = desc.trim().slice(0, 420);
        const intro = ["TapNow 网页正文转写 · " + id, refs.length ? "参考文档为 Cat’s TV 独立适配版。" : "",
            "仅使用本机实际可用的工具。平台专属操作无法执行时，交付可复现的方案并说明限制。",
            omitted.length ? "未包含 " + omitted.join("、") + "。改用逐帧时间表、接缝色彩对照表或 Markdown 评估表，禁止声称已执行脚本。" : ""].filter(Boolean).join("\n> ");
        return { name, description, refs, omitted, body: "---\nname: tapnow-" + id + "\ndescription: " + JSON.stringify(description) + "\n---\n\n> " + intro + "\n\n" + body };
    });
}
