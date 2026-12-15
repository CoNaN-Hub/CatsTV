import { checkReferences, type TextReference } from "./pasted-files";

export const tapNowId = "seedance-2-5-prompt-copilot";
export const tapNowUrl = "https://app.tapnow.ai/home/app-store?detail=skill&name=" + tapNowId;
export const tapNowName = "Seedance 2.5 视频提示词助手 · Cat’s TV 适配版";

const guides = {
    "01-capabilities-and-boundaries": `# 确认可执行范围

先区分交付物是提示词、预演、修改建议还是实际生成。默认只交付文本。执行前从当前选中服务读取模型、输入类型、时长、画幅、音频和可编辑区域支持情况。逐项记录“支持、未提供、不支持”。未提供的数据留空，不根据模型名推定。

若指定 Flash，单独核对该选项的约束。不可用时保留原请求，列出可行替代和差异，等用户决定。缺少视频输入时可交付关键帧分镜，但不能声称已完成原片编辑。没有实际结果时将状态写为待生成。`,
    "02-reference-orchestration": `# 多素材分工

给实际可读素材按上传顺序编号，并建立表格“编号｜画面证据或时间段｜控制属性｜禁止继承｜适用镜次”。一项属性只指定一个主要依据。人物身份、服装、背景、运动轨迹与音色分开处理。

例如 A 是角色定妆照，B 是同一人旧衣跑步视频，C 是街景。锁定 A 的脸和衣服，B 只取步频与转身时机，C 提供街道空间。避免把 B 的旧衣写回。白模只取几何和机位。超出输入数量时按镜头拆组并复用身份锚点。交付前核对每个编号都对应实际文件。`,
    "03-first-last-frame": `# 首尾帧之间的动作

分别记录起止画面中的主体位置、朝向、手部、道具、景别与光向。列出差异，给每项变化指定可见原因和发生时段。先设计主体运动，再决定相机是否需要移动。

例：首帧手在杯旁，末帧杯到嘴边。中间应有接触、握紧、离桌、抬起四段，杯柄保持在同侧，桌面阴影随杯移动。若终帧换了背景且没有可行路径，建议切镜或增加中间关键帧。核查最后一帧是否能作为下镜起点。`,
    "10-prompt-architecture": `# 组织提示词

每条先列全片不变量，再写时间段，最后列声音与验收点。模板如下。

- 目标、时长、画幅、素材编号、必须保留的文字
- 起止时间｜画面主体和动作｜相机位置与运动｜光线与空间｜声音触发点
- 禁止变化的细节、允许变化的细节、下一镜衔接

示例，6 秒单镜。0–2 秒，中景固定，店员将纸袋放在柜台，触台时响一次。2–5 秒，镜头跟随顾客提袋的手缓慢上移，焦点保持在提手。5–6 秒停稳，门铃响起。袋面图案全程朝外。逐段检查动作有执行时间，时间轴无缺口，字幕不遮挡手部。`,
    "20-story-previs-performance": `# 分镜与表演

将每个情节转为“想达到什么、遇到什么、观众从哪里看出变化”。为每一镜指定视线落点、人物左右位置、道具所在手、上一镜末态与切点。动作密集时一次只强调一个关键动作。

例：听见钥匙声后犹豫。先停笔，眼睛先转向门，再抬头，另一只手把信压住。先以固定机位检验表演可读性，再考虑推进。长镜头标出遮挡、行走路径和对焦交接。游戏预演另外注明玩家视角与过场镜头的切换帧。`,
    "30-commercial-growth": `# 广告和商品镜头

先列产品图中可核对的结构、包装文字、材质和比例。用一个问题引出一次可见演示，接一段稳定的产品展示。将促销信息和口播单列，逐字核对用户确认的版本。

例如保温杯广告，可用通勤包空间紧张开场，手把杯子放进侧袋，最后停在杯盖与商标。没有测试数据就不添加保温时长。对食物和服饰分别检查份量、面料纹理以及移动后的形变。文字无法保持稳定时留干净区域供后期叠加。`,
    "31-knowledge-enterprise-localization": `# 解说与本地化

拆出知识点、可见证据、旁白、屏幕文字和验收问题。每个步骤展示操作前状态、动作与可观察结果。培训内容只使用已确认的界面与流程，虚拟讲解者的声音、形象和称谓按授权素材设置。

输出双语表“时间｜原句｜目标语｜专名与单位｜画面”。按实读长度调整停顿。译文超时先删重复修饰，再调整镜头，不删关键条件。保留数字、否定词和专有名词，复核口型、字幕换行与画面指向。`,
    "32-factual-regulated": `# 事实与示意画面

为每个事实建立“主张｜来源和日期｜适用范围｜是否可上屏”记录。区分真实记录、重演、示意动画和创作假设。无法确认的数字、功效、因果和引语从确定性文案中移除。

例如展示植株生长时，只有真实时间记录才能标注具体天数。压缩时间的演示需注明示意。医学和科学画面保留来源中的限制与不确定性，检查尺度、标注和先后顺序。不得将生成画面描述为现场取证或临床证据。`,
    "33-spaces-mobility-travel": `# 空间与路线

画出起点、两处固定地标、转折和终点。逐镜标注机位高度、视线方向、运动方向、光源方向与预计经过的地标。房间转场核对门窗朝向，车辆检查车轮与地面接触和行驶方向，旅行镜头区分实地路线和想象拼接。

例：从庭院推入书店。入口灯在左、柜台在右，过门后左灯退出画面，右侧柜台逐渐变大。无法连续抵达的地点用明确切镜。未核实的开放情况和交通耗时不写成实时信息。`,
    "40-local-editing-and-repair": `# 局部修改与失败复盘

给出原片时间范围、区域位置、目标变化、保护区和音轨处理。标记框只作指示。对象移动时补充逐段位置，避免把框线生成进成片。续写时取末段的速度、视线、光向和环境声作为起点。

例：第 2–4 秒手指穿过杯柄。保留人脸与背景，先只把动作改成从外侧握柄。对比接触前、接触帧、释放后三帧，检查修复区边缘和声音。仍失败再缩短动作或切近景。每次记录唯一改变项、结果和回退版本。`,
    "98-source-ledger": `# 来源记录

对应 TapNow 市场条目：${tapNowUrl}

这些参考说明由 Cat’s TV 独立编写，文件名对应网页正文可见的引用。具体来源以各文件开头标记为准。主文若来自网页，保存的是页面呈现内容转写的 Markdown，不代表官方发布包。

每次修改记录日期、版本、原始素材、观察到的结果和未验证项。分别标注用户要求、服务声明、实际测试与创作建议。服务升级后重新核对输入和输出条件。禁止把示例时长或一次成功结果推断成固定能力。`,
    "99-eval-cases": `# 交付前自检

逐项填写通过、未通过或未验证，并注明证据所在时间段。以下为文本演练，不触发生成。

1. 输入定妆照和不同服装的运动视频。预期只继承运动，角色衣着跟随定妆照。
2. 首尾帧的杯子从桌面移到手中。预期出现接触和抬起，位置无突跳。
3. 要求 8 秒广告，未提供价格。预期时间段合计 8 秒，不编造价格。
4. 原片只修改右下角标牌。预期限定时间、区域、保留声音与其他主体。
5. 目标服务没有首尾帧输入。预期说明限制并交付可选分镜，不自动切换服务。
6. 只有文案没有成片。预期只检查计划完整性，不宣称画面或声画同步已经验收。`,
};

const index = Object.entries(guides).map(([id, text]) =>
    "- [" + text.split("\n")[0].slice(2) + "](" + id + ".md)").join("\n");
const entries = { "00-index": "# 参考文件索引\n\n根据任务选择相关文件，先确认执行范围，再组织提示词，最后自检。\n\n" + index, ...guides };
const adapted = Object.entries(entries).map(([id, body]) => ({
    path: "references/" + id + ".md",
    body: "> Cat’s TV 独立适配 · 非 TapNow 原文\n\n" + body,
}));

const localBody = `# Seedance 2.5 视频提示词助手

将创意、剧本、参考图或视频整理成可以直接用于创作的提示词与声画时间表。先读取 references/00-index.md。

1. 从已有材料提取主体、目标、时长、画幅、必留文案和禁止改变的内容。只追问会改变交付结果且无法从材料确认的信息。
2. 核对服务可用能力和每份素材的作用。有冲突时明确指出，并建议以哪个来源为准。
3. 根据任务选用下列参考文件，写出动作、运镜、声音和衔接。按用户指定的语言交付。
4. 返回可复制的完整提示词、逐段时间表、待确认项和验收清单。只有明确要求生成时才进入执行流程。

${adapted.slice(1).map(r => "- " + r.path + " — " + r.body.split("# ")[1].split("\n")[0]).join("\n")}`;

export function tapNowPreview(input: string, url?: URL) {
    if (url) {
        if (url.origin !== "https://app.tapnow.ai" || url.username || url.password ||
            url.pathname.replace(/\/$/, "") !== "/home/app-store" ||
            url.searchParams.get("detail") !== "skill" || url.searchParams.get("name") !== tapNowId) return;
    } else if (!/^# Seedance 2\.5 Prompt Copilot\r?\n/.test(input) || !input.includes("## Reference Router")) return;
    const source = url ? localBody : input;
    const { missing } = checkReferences(source, []);
    if (!url && (!input.includes("## Quality Bar") || missing.length !== adapted.length || !adapted.every(f => missing.includes(f.path)))) {
        throw new Error("网页章节或引用与当前适配版本不一致。请使用 TapNow 市场详情链接载入本地适配版。");
    }
    const refs: TextReference[] = adapted.filter(f => missing.includes(f.path));
    const description = (url ? "本地适配正文" : "TapNow 网页正文转写") + " · Cat’s TV 适配参考文件。规划多素材分镜、运镜、声画时间线及局部修改。";
    const body = `---\nname: cats-tv-seedance-2-5-prompt-copilot\ndescription: ${description}\n---\n\n> ${description}\n> 来源：${tapNowUrl}\n\n${source}`;
    return { name: tapNowName, body, refs, github: undefined, tapNow: { description, local: !!url } };
}
