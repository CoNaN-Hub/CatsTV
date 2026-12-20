import { compact, quantity, proposalCandidates, matchesApprovalCount, matchesBatchSize, selectedBoard, promptBlocks, previewBatches } from './creative-artifacts.mjs';
import { reviewInstructions } from './goal-review-policy.mjs';

// The host decides what the current user authorized. Model output can identify
// an option or draft, never supply the confirmation or a future permission.
export const stages = ['concept', 'storyboard', 'prompts', 'images', 'video'];
const film = /宣传(?:片|视频|短片)|品牌(?:片|短片|视频)|广告(?:片|视频)|微电影|短剧|多(?:个)?镜头|多镜短片|完整(?:的)?(?:短片|视频)|(?:brand|promotional|commercial)\s+(?:video|film)|music video/iu;
const pitch = /(?:没有|没|想|出|提|给|先看|讨论).{0,12}(?:方向|方案|创意|构思)|(?:方案|方向).{0,6}(?:给我|看看|怎么)/u;
const make = /想|帮|做|拍|制作|生成|写|创作|策划|设计|产出|出一|交付|produce|create|make/iu;
const single = /(?:生成|新建|画|制作|做|出)\s*(?:一|1)张|(?:画|生成|绘制)(?:一幅|个图)|(?:一|1)(?:首|段)(?:配音|音乐|音效)|仅(?:写|润色)提示词/u;

const phaseRequests = [
  /(?:做|改|想|选|看|写|出).{0,6}(?:方案|方向|创意)/u,
  /(?:写|画|改|看|拆|做|出|制作).{0,8}分镜/u,
  /(?:写|改|出|准备|制作|整理|生成)[^，。；,;\n]{0,48}提示词/u,
  /生图|出图|(?:生成|画|做|重做).{0,8}(?:图片|张|关键帧|画面)/u,
  /生视频|(?:生成|合成|做|制作).{0,6}(?:视频|成片)/u,
];

function complexBrief(text) {
  if (!make.test(text) || /^(?:什么是|如何|能否|怎么|怎样|为什么)/u.test(text)) return false;
  // Decide what is commissioned, not how many medium names occur in the
  // brief. References, a hand-off condition and instructions to stop aren't
  // extra deliverables. Keep explicit end-to-end requests staged.
  const intent = reviewInstructions(text);
  if (manuscriptOnly(intent)) return false;
  const clauses = intent.split(/[，,。；;！!\n]/u);
  const work = clauses.filter(c=>!/(?:先别|不(?:建|做|要|生成)|等待|等(?:用户|客户|我)|点头再|确认后|之后再)/u.test(c)).join('，');
  const downstream = /(?:[再并到及]|然后|最后|一起|从.+到|同时|接着|还要|还需).{0,22}(?:生成|生图|出图|合成|视频|配乐|剪辑|成片)|全流程|全部做完|最后交片/u.test(work);
  const specific = /(?:写|改写|润色|整理|制作|做成|做|建|填|创建|设计|输出|给我)[^，,。；;\n]{0,45}(?:分镜表|结构化分镜|脚本|文案|旁白|提示词|文字卡|图片节点|画面描述|(?:单|一)镜头短片)/u.test(work);
  if (!downstream && !pitch.test(work) && specific && !/(?:做|拍|制作)(?:一[个支条部])?[^，。]{0,18}(?:宣传片|短片|视频|微电影)(?!的|脚本|文案|提示词)[，。].*(?:配乐|剪辑|生成视频|关键画面)/u.test(work)) return false;
  const multiple = [/分镜|剧本|脚本/u, /提示词/u, /生图|出图|关键帧|生成图片/u,
    /配乐|配音|音乐/u, /剪辑|合成|生成视频|生视频|成片/u].filter(re => re.test(text)).length;
  if (multiple >= 3 || (multiple >= 2 && /再|然后|接着|最后|从.+到|全流程/u.test(text))) return true;
  if (single.test(text) && !/(?:然后|接着|再|最后|并).{0,30}(?:视频|分镜|生图|短片|剪辑)/u.test(text)) return false;
  if (/(?:\d+|[两二三四五六七八九十])\s*个?镜头.{0,12}(?:短片|影片|视频|电影)/u.test(text)) return true;
  if (film.test(text) || /(?:一|1)[部支条](?:[^，。；\n]{0,20})广告(?=[，。；\s]|$)/u.test(work) || /(?:短片|视频|动画|电影|广告|MV)/iu.test(text) &&
      (pitch.test(text) || multiple >= 2 || /(?:[2-9]\d|\d{3,})\s*(?:秒|s\b)|分钟|全流程/u.test(text))) return true;
  return false;
}


function startReview(text) {
  const fromBoard = /(?:按|根据|基于|确认|已定).{0,15}分镜.{0,8}(?:写|整理|输出|做).{0,4}提示词/u.test(text);
  if (!complexBrief(text) && !(fromBoard && /(?:确认|审核|通过|再).{0,15}(?:生图|出图|做视频|生成图片|生成视频)/u.test(text))) return;
  if (!pitch.test(text)) {
    if (fromBoard) return {phase:'prompts'};
    if (/(?:只|先|仅|直接)(?:需要|要|帮我)?(?:写|做|出|拆|画|制作).{0,6}分镜/u.test(text)) return {phase:'storyboard'};
  }
  return {phase:'concept'};
}

function previousDelivery(turns) {
  let index = turns.length - 1;
  const phase = turns[index]?.creativeReview?.phase;
  while (index >= 0 && turns[index].creativeReview?.hold && !turns[index].creativeReview?.changed) index--;
  const turn = turns[index];
  return phase && turn?.creativeReview?.phase === phase ? turn : undefined;
}


const affirmative = /^(?:好(?:的|了)?|可以(?:了)?|没问题(?:了)?|行|确认|通过|同意|继续|就按|按这|定稿|往下走|ok\b|yes\b|approved?\b|go ahead\b|continue\b)/iu;
const accepted = /(?:就这(?:么|样)定(?:了)?|就它了|(?:定稿|确认|通过|没问题|满意|不错)了?(?:$|，)|(?:方向|分镜|提示词|画面|图片|这版|关键帧)可以)/u;
const revision = /改|替换|换(?:成|个|一|掉)|补(?:充|上)|调整|重(?:新)?[来做写拍画]|优化|润色|再[来写做画]|加[上一点]|不喜欢|不满意|不对|再.{1,10}(?:一点|一些)|\b(?:revise|change|rewrite)\b/iu;
const question = /[?？]|[吗么呢嘛](?:[。！!，,]|$)|[哪怎如]样|怎么|能否|能不能|是否|区别|为何|多少|费用|成本|预算|价格|积分|可以不可以|好像|先问|询问|问问|考虑|解释|聊聊|查看|查一|介绍|分析|建议|讨论|告诉|确认一下|先确认|再确认|确定一下|还要多久|要多久|假[设如]|如果|(?:没|未|不曾)(?:有)?(?:说|让|同意|要求)|\b(?:how|when|why|if|what|could|would)\b/iu;
const defer = /(?:请|先|暂时)?(?:等|待)(?:待|到|着|下|会|一|等|我|您|你|他|她|咱|确认|通知|回复|审批|批准|审核|验收|通过|[\p{Script=Han}a-z]{1,15}(?:看|说|审|定|批准|回复|点头|同意|确认|拍板|通过|决定|允许|通知|答复|签字|认可))|(?:确认|决定|拍板|签字|审核|审批|允许|通过|点头|批准|看过|同意)(?:以后|后|再|之[前后]|前|才)(?!的)|(?:未|没|不)(?:有|经)?(?:完成|批准|同意|确认|通过|行|可以|好|要(?:现在|开始|操作|出图|生成|执行|提交|真的)|用(?:动|执行|生图|提交)|能|执行|必|提交|着急|满意|对)|先不|别(?:动|急|再|真|继续|出|生|执|提|画|做|发|写|拍)|仅(?:供|做|看)|稍[等后]|晚[点些]|回头再|过会|改天|下周|明天|周[一二三四五六日天]|稍微等|暂停|稍缓|暂[不缓]|停一|先停|搁置|再说|先发给|先给我|先看|先算|先选|再想|(?:等|待|稍后|之后|再)(?:就)?(?:生图|出图|生成|提交|执行|启动)|\b(?:wait|after|until|unless|pending|hold|stop|pause|later|before|not|don.t|only|first|except)\b/iu;
const portion = /部分|其中|其他|其余|除了?|第[一二三四五六七八九十\d]|(?:先|只|仅|单独)(?:批|通过|确认|出|做|画|生成)|(?:前|后)[一两二三四五六七八九十\d]+[镜张条]|分批/u;

// Timing is an independent limit, including amendments that contain no
// generation verb. A scene set "after sunset" does not postpone production.
// Test unquoted scheduling clauses and require an action for ambiguous times.
const scheduled = [
  /(?:^|[，。；,;!\n])\s*(?:请|先|稍微|再|你|麻烦|现在|暂时)*(?:等等|等一下|等一等|等一?会儿?|稍等|暂停|暂缓|先停)(?:一下|下|吧|了|执行|生成|提交)?\s*(?:$|[，。；,;!\n])/u,
  /(?:等|待)(?:待|候|一会儿?|会儿?)?(?:新|进一步|另行|我的|正式)?(?:消息|通知|指示|结果|回复|反馈|答复|许可|授权|批准|审批|安排)/u,
  /(?:后|之后|以后|届时|到时|过几天|改天|下个?[月周]|明[天早晚日]|待会儿?|下次|晚些|再过[^,。;\n]{1,8})(?:才|再|方可|才能|可以|允许|开始)+(?:动手|执行|制作|提交|下单|生图|出图|开工|动工|开始|做|写|画|发|生成)/u,
  /(?:先|暂时|暂且|暂不|等下)(?:别|不|放|搁|停)(?:一放|一下|一搁|着|放|下|做|动手|执行|开始|生成|下单|提交)(?:吧|了)?(?:$|[，。；,;!\n])/u,
  /(?:先(?:交|发|拿)?给|先交|先让)[^,，。;\n]{1,16}(?:过目|看[看下]?|审核|审批|签字|确认|拍板)/u,
];
const withdrawn = [
  /(?:未|没|不|并非|并没|不要|先别|(?<!分)别|勿)(?:经|有|再|想|决定|说要|打算|同意|现在|立刻|直接|马上|让我)*(?:选|决定|下单|启动|开始|动手|着手|付款|授权|允许|开工)/u,
  /(?:^|[，。；,;!\n])\s*(?:现在|先|暂时|暂且)?(?:不要|先不|别|勿|不许)(?:再|现在)?(?:改|动|做|画|写|执行|生成|提交)(?:动|手|了|任何东西)?(?:吧|了)?(?:$|[，。；,;!\n])/u,
  /(?:^|[，。；,;!\n])\s*(?:先|暂时)?(?:只|仅)(?:需|要|写|给|输出|准备|看)*(?:一段|一条|一份)?(?:图片|视频|音频)?提示词(?:即可|就够了|就行|就好)?(?:$|[，。；,;!\n])/u,
];
export function suspendedWork(text) {
  const instruction = reviewInstructions(text || '').normalize('NFKC');
  return scheduled.some(rule => rule.test(instruction)) || withdrawn.some(rule => rule.test(instruction));
}

// The scope of a commission is independent of its subject. A screenplay for
// a two-minute film can be one text deliverable. A prohibition on rendering
// must also apply to nested jobs which the planner might try to dispatch.
function manuscriptOnly(text) {
  return /(?:仅|只)(?:需|要|做|写|交付|制作|提供|输出)*(?:文字|文本|脚本|剧本|分镜(?:表)?)|(?:不|禁止|不要|无需|不许)(?:实际)?生成(?:任何)?媒体|text[- ]only/iu.test(text) &&
    !/(?:并|再|然后|接着|同时|最后|接下来|再帮我)[^。；;\n]{0,18}(?:生成(?:图片|视频|关键帧)|生图|出图|视频合成|做成片)|(?:创建|新建|填写).{0,22}(?:图片|视频|音频)节点/u.test(text);
}

// An internal check does not grant the user's sign-off. Only remove conditions
// that explicitly name the agent's own QA. Human review still blocks writes.
export function saveInstructions(text) {
  const instructions = reviewInstructions(text || '');
  if (!/(?:独立|内部|自动|自行|交叉)(?:质检|审核|审稿|复核|审查)/u.test(instructions)) return instructions;
  return instructions.replace(/(^|[，,。；;！!\n])\s*(?:再|待)?(?:内部|独立|自动)?(?:质检|审核|审稿|复核|审查)通过后/gu,'$1');
}

// Delegating the method (e.g. "you decide how to split the work") grants
// discretion over roles, not permission to produce media or to skip review.
function delegatedWriting(text) {
  if (/[?？]|生图|出图|图片节点|视频节点|音频节点|关键帧|生成单|生成提案|渲染|生成.{0,8}(?:图|视频|配音|音频|音乐|素材|媒体)/u.test(text)) return false;
  const role = /(?:(?:分工|协作|派工|角色分配)(?:由|交给)?你(?:自己|来|自行)?(?:安排|决定|定|负责)|你(?:自己|来|自行)?(?:安排|决定|负责)(?:怎么|如何|怎样)?(?:分工|协作|派工))/u;
  return role.test(text);
}

// A delivery location is an upper bound, independent of who implements the
// step. Distinguish “preview here” from an explicit “save a draft for review”.
export function deliverySurface(text) {
  const instruction = saveInstructions(text);
  if (/(?:只|仅|先)在(?:聊天|对话|这里|消息)(?:框|窗口|里|中|内)?|(?:请|先|暂时)?(?:不要|勿|禁止|不许|(?<!分)别|不)(?:再|去)?(?:动|改动|修改|更改|写入|操作|写)(?:我的|现有的?|这个|当前的?)?画布|(?:不要|禁止|先别|暂不|不许|别)(?:创建|建立|新建|建|加)(?:任何|新)?节点|仅(?:供|作)参考|只(?:读|讨论|给我看|给方案)|(?:do not|don.t) (?:edit|change|modify)|read.only/iu.test(instruction)) return 'chat';
  if (/(?:先不做|先别做|暂不操作|等待|等(?:我|用户|甲方|客户|你|大家|确认|同意|审核)|待我|通过后|确认后|点头后|同意后|批准后|签字后)[^。；;\n]{0,40}(?:写回|写到|写入|写进|保存|存到|启动|提交|新建|创建|添加|放到|放入|绑定|改动|落到画布|交付)/u.test(instruction)) return 'chat';
  const save = /(?:创建|新建|建一个|添加|放入|放到|写回|存到|写到|写入|写进|保存到|保存在|交付).{0,28}(?:节点|分镜表|画布|卡片|文本卡|文字卡)|(?:写回|落盘|落到画布|画布上.{0,5}交付)/u.test(instruction);
  const preview = /(?:先|仅|只)(?:把.{0,15})?(?:发|给)(?:我|大家|我们)(?:看|预览|审)|(?:先|给我|仅|只)预览|(?:先|仅|只)看.{0,10}(?:提示词|方案|文稿|分镜|草稿)/u.test(instruction);
  if (preview && !save) return 'chat';
  if (save && /^(?:如果|能否|怎么|如何|怎样|假设|请问|是否|可以不可以|能不能)|(?:怎样|怎么|如何).{0,18}(?:才能|可以).{0,10}(?:写|放|保存|创建)|[?？]$/u.test(instruction) && !/(?:并|同时|完成后)(?:告诉|给|提供|汇报|报告|展示)/u.test(instruction)) return 'chat';
  if (save && (manuscriptOnly(instruction) || delegatedWriting(instruction))) return 'manuscript';
  if (save && /(?:提交|发起|准备|交给我)(?:一份)?(?:生成确认|生成提案|生成单)|只提议.{0,14}(?:图片|视频|音频)/u.test(instruction) &&
      !/(?:不|禁止|暂缓|别|请勿|不要|不许).{0,18}(?:提议|提案|确认|提交|生成单)|[?？]/u.test(instruction)) return 'proposal';
  if (save) return 'draft';
}

export function pendingInstruction(text) {
  const intent = reviewInstructions(text);
  if (suspendedWork(intent)) return 'wait';
  if (question.test(intent)) return 'question';
  if (defer.test(intent)) return 'wait';
}

// Option labels and names are data from the last actual proposal. Do not
// mistake the "A" in a quoted prompt, an AI model, or an unknown option for consent.
function selectConcept(previous, decision, text) {
  const {items,count}=previous.creativeOptions || proposalCandidates(previous.reply, previous.userText);
  const choices=new Map(items.map(({key,title})=>[key,compact(title)]));
  const multiple = count>1;
  const keys = new Set();
  for (const [,id] of decision.matchAll(/(?<![a-z])([a-z])(?![a-z])/giu)) {
    if (id) keys.add(id.toUpperCase().charCodeAt(0) - 64);
  }
  for (const [,id,num] of decision.matchAll(/第([一二三四五六七八九十\d]+)(?=种|个|版|套|条|号|方向|方案|[,，。]|$)|(?:^|选|方案|方向)([1-9])(?=$|[，。])/gu)) {
    keys.add(quantity(id || num));
  }
  const flat = compact(text);
  for (const [id,name] of choices) if (name.length >= 2 && flat.includes(name)) keys.add(id);
  const [only] = keys;
  const selected = keys.size === 1 && (!choices.size || choices.has(only)) && (!count || only <= count) &&
    (/^(?:[a-h]|第[一二三四五六七八九十\d]+(?:个|种|版|套|条)?(?:方向|方案)?|[1-9])(?:[，。!！\s]|$)/iu.test(decision) ||
    /选|定|按|就它|就这|用|沿用|采用|继续|往下走/u.test(decision));
  const delegated = /你(?:替我|帮我|来)?(?:定|挑|选|决定)/u.test(decision);
  return {selected: selected || delegated, unresolved: !delegated && !selected && (multiple || keys.size > 0)};
}

// A stop after delivery of the requested step is distinct from a prerequisite.
// Only the former can be excluded, never an arbitrary sentence mentioning a later step.
function decisionClauses(text, index) {
  const next = phaseRequests[index+1];
  const later = [/提示词|生图|出图|生成图片|视频/u, /生图|出图|生成图片|视频/u, /视频|剪辑|成片/u][index];
  const parts = reviewInstructions(text).normalize('NFKC').replace(/(?:按|沿用|用|根据|基于)(?:已经)?(?:修改|调整|修订|改)(?:好|过|完)?后(?:的)?/gu, '按')
    .split(/[,。;!\n]/u).map(s=>s.trim()).filter(Boolean);
  const kept = [];
  let requested=false;
  for (const part of parts) {
    if (next?.test(part)) requested=true;
    if (requested && later) {
      if (/^(?:先|暂时)?(?:别|不要|不做|不|暂缓)/u.test(part) && later.test(part) && !next.test(part)) continue;
      if (/^(?:(?:写|做|画|出|生成)完|(?:写好|做好)后)?(?:再)?(?:等我(?:审核|确认)|给我看过再继续)$/u.test(part)) continue;
      const after = /^(.*?(?:生图|出图|生成图片|写提示词|写分镜))后(?:再)?(?:等我|给[\p{Script=Han}]{0,8})(?:审核|确认|审阅|看)$/u.exec(part);
      if (after && next.test(after[1])) { kept.push(after[1]); continue; }
      if (/^(?:写完|做完|生成后)(?:再)?等我(?:审核|确认)$/u.test(part)) continue;
    }
    kept.push(part.replace(/(?:先只|只|仅)(?=做(?:分镜|提示词))/u, ''));
  }
  return kept;
}

// Only a closed set of complete approval clauses may release a billable batch.
// Any unparsed qualification, date, version, count or instruction holds the turn.
const approvedPhrase = /^(?:(?:我|客户|甲方|导演|团队|老板|我们)(?:已(?:经)?)?)?(?:(?:这一?版|这一?组|这一?套|这(?:两|[一二三四五六七八九十\d]+)(?<unit>[条张镜个])|全部|所有|整组)?(?:的)?(?<artifact>提示词|图片|图|画面|关键帧|分镜图)?(?:都|全部|已(?:经)?|均)*)?(?:确认|没问题|定稿|通过|批准|同意|验收通过|满意|可以|不错|定了|好|行|就这么定了|ok|yes|approved?|go ahead|continue|继续|往下走)(?:了|的|吧)?$/iu;
const release = [
  /^(?:请|现在|帮我|就|按(?:这(?:两|[一二三四五六七八九十\d]+)条提示词|定稿|这版|原文|上一版|这个|确认的提示词)|全部|直接|开始|继续|执行|批量|都)*(?:生成(?:图片|图像|关键帧|画面)?|出图|生图|画图|做图|generate images)(?:吧|了)?$/iu,
  /^(?:请|现在|帮我|就|按(?:这版|原图|这些图片|这个)|全部|直接|开始|继续|都)*(?:生成视频|做视频|制作视频|生视频|转视频|合成视频|generate video)(?:吧|了)?$/iu,
];

// Consent attaches to a specific kind of deliverable. Even a valid
// statement of approval for another stage is not approval for this one.
function approvesArtifact(clause, phase) {
  const approval = approvedPhrase.exec(clause);
  if (!approval) return false;
  const {unit, artifact} = approval.groups;
  return phase === 'images'
    ? unit !== '张' && (!artifact || artifact === '提示词')
    : unit !== '条' && artifact !== '提示词';
}

function approvalForNamedArtifact(clause) {
  return Boolean(approvedPhrase.exec(clause)?.groups.artifact);
}

export function approvedMediaDecision(phase, text, resuming = false) {
  const index = stages.indexOf(phase)-1;
  if (![2,3].includes(index) || !text || text.length>1000) return false;
  const clauses=decisionClauses(text,index);
  const execute = release[index-2];
  if (!clauses.length || !clauses.every(part => approvesArtifact(part,phase) || execute.test(part))) return false;
  // After an explicit hold, one or more acknowledgements are still a hold.
  return !resuming || clauses.some(part => execute.test(part) || approvalForNamedArtifact(part) ||
    /确认|定稿|通过|批准|同意|验收|定了|approved?/iu.test(part));
}

const shotNumber = '(?:\\d{1,2}|[一二]?十[一二三四五六七八九]?|两|[一二三四五六七八九])';
const shotRange = new RegExp('^(前|后|最后|第)(' + shotNumber + ')(?:(?:个?镜头?)?(?:到|至|[-~])第?(' +
  shotNumber + '))?个?镜头?$', 'u');
const shotList = new RegExp('^第' + shotNumber + '(?:(?:个?镜头?)?[、和及]第?' + shotNumber + ')+个?镜头?$', 'u');
const remainingShots = new RegExp('^(?:剩下|剩余|其余)的?(' + shotNumber + ')?个?镜头?$','u');
const currentImageModel = /^(?:就|直接)?(?:用|使用|沿用)(?:当前|现在|本对话)(?:已?配置好?|已?选好?|设置好?)?的?(?:图片|生图|图像)模型/u;
const setupDone = /^(?:(?:图片|生图|图像)?模型)?(?:已经|已)?(?:设置|选|配置)好了(?:[,，。]\s*(?:可以)?(?:开始|继续)?(?:生图|出图|生成图片?))?[。!！]?$/u;
const imageAction = /^(?:请|现在|开始|继续|直接)*(?:生成(?:图片|图像|首帧图?|预览图)?|生图|出图)(?:吧)?$/u;
const stopAfterPreview = /^(?:(?:其他|其它|剩下的?|其余)(?:镜头?)?(?:先|暂时)?(?:不做|不生成|别做|不要做)|(?:先|暂时)?(?:不|别|不要)(?:做|生成|制作)视频)$/u;

export function localImageSelected(input) {
  return /^local-[a-z-]+::[^@]/.test(input.nativeMedia?.image?.model || '');
}

function shotNumbers(value,total,remaining) {
  const rest = remainingShots.exec(value);
  if (rest) return remaining?.length && (!rest[1] || quantity(rest[1])===remaining.length) ? remaining : undefined;
  if (shotList.test(value)) return value.match(new RegExp(shotNumber,'gu')).map(quantity);
  const range = shotRange.exec(value);
  if (!range) return;
  const [,prefix,from,to] = range;
  if (prefix !== '第' && to) return;
  const n = quantity(from);
  const start = prefix==='第' ? n : prefix==='前' ? 1 : total-n+1;
  const end = prefix==='第' ? quantity(to || from) : prefix==='前' ? n : total;
  if (!n || start<1 || end<start || end>total) return;
  return Array.from({length:end-start+1},(_,i)=>start+i);
}

// Resolve the whole instruction, not a range found somewhere inside it.
// An approval, an image action and its scope may be in separate clauses.
function requestedShots(text, total, remaining, pending, lastCount) {
  if (!total || total > 24 || text.length > 1000) return;
  const clauses = reviewInstructions(text).normalize('NFKC').split(/[,。;!\n]/u);
  let shots, useCurrent = false, generate = false, approved = false;
  for (const part of clauses) {
    let clause = part.replace(/\s+/gu,'');
    if (!clause) continue;
    if (shots && stopAfterPreview.test(clause)) continue;
    if (clause==='按这版提示词') continue;
    // "这两张没问题" refers to the previous preview. It can accompany
    // a separate request for more images, never commission them on its own.
    if (lastCount && approvesArtifact(clause,'video') && /张|图片|画面|关键帧/u.test(clause)) {
      if (!matchesBatchSize(clause,lastCount)) return;
      approved = true;
      continue;
    }
    if (approvesArtifact(clause,'images')) {
      if (!matchesBatchSize(clause,total)) return;
      approved ||= approvalForNamedArtifact(clause);
      continue;
    }
    if (currentImageModel.test(clause)) {
      useCurrent = true;
      clause = clause.replace(currentImageModel,'');
      if (!clause) continue;
    }
    if (imageAction.test(clause)) { generate = true; continue; }
    if (shots) return;
    if (lastCount) clause=clause.replace(/^再(?=(?:做|生成|画|出)(?:剩下|剩余|其余))/u,'');
    const command = /^(?:请|帮我|现在|就|直接|先|只|仅|开始|继续)*(生成|制作|做|画|出)(.+?)(?:的?(首帧图?|预览图|关键帧|图片|画面|图像|图))?(?:给我看看?|让我看看?|给我预览|吧)?$/u.exec(clause);
    shots = command && shotNumbers(command[2],total,remaining);
    if (!shots) return;
    generate ||= command[1]==='生成' || command[1]==='画' || Boolean(command[3]);
  }
  if (!generate && !(approved && shots)) return;
  if (shots) return shots;
  if (useCurrent && generate && !remaining && !pending) return Array.from({length:total},(_,i)=>i+1);
}

function scopedImageReview(input, source, last, remaining, lastCount) {
  const text = input.userText.trim();
  const pending = last?.creativeReview;
  const binding = source.reviewBinding;
  const phase = remaining ? 'images' : 'prompts';
  const hold = {phase,hold:true};
  let shots = requestedShots(text,binding?.shotCount,remaining,pending?.awaitingImageModel,lastCount);
  if (!shots && pending?.awaitingImageModel && pending.hold) {
    // A short follow-up can resume this one order but must not silently
    // fall through to the legacy "approve the whole board" action.
    if (revision.test(text)) return;
    if (pending.sourceTurnId !== source.turnId || last.error || last.cancelled || last.undone ||
        last.clarification || last.supplements?.length || last.continuationId ||
        !(setupDone.test(text) || imageAction.test(text.replace(/[。!！]$/u,'')))) return hold;
    shots = pending.shots;
  }
  if (!shots) return;
  if (!selectedBoard(binding,shots) || !promptBlocks(source.reply,binding.shotCount) ||
      (remaining && shots.some(n=>!remaining.includes(n))) ||
      input.permissionMode==='read-only' || input.selectedNodeIds?.length || input.attachments?.length ||
      input.references?.length || input.skills?.length || input.supplements?.length || input.supplementInputs?.length)
    return hold;
  const scope = {sourceTurnId:source.turnId,shots};
  if (!localImageSelected(input)) return {...scope,...hold,awaitingImageModel:true};
  return {...scope,phase:'images'};
}

// Only actual dispatch receipts consume shot numbers. A conversational
// summary, an unrelated edit or a model's claim of completion never does.
function continuePreview(input, previous, turns) {
  const id=previous.creativeReview.sourceTurnId;
  const source=turns.find(turn=>turn.turnId===id);
  if (!source || source.undone || source.cancelled || source.error || source.creativeReview?.phase!=='prompts' ||
      !source.reviewBinding?.shotCount || previous.nativeExecution?.kind!=='image') return {phase:'images',hold:true};
  const used=new Set(previewBatches(turns,id).flatMap(turn=>turn.creativeReview.shots || []));
  const remaining=Array.from({length:source.reviewBinding.shotCount},(_,i)=>i+1).filter(n=>!used.has(n));
  const lastCount=previous.creativeReview.shots.length;
  const next=scopedImageReview(input,source,turns.at(-1),remaining,lastCount);
  if (next) return next;
  if (!approvedMediaDecision('video',input.userText)) return;
  if (remaining.length) return {phase:'images',hold:true,remaining};
  // Approving the latest subset does not release earlier images for video.
  const total=source.reviewBinding.shotCount;
  if (lastCount<total) {
    const clauses=decisionClauses(input.userText,3);
    const whole=clauses.some(part=>approvesArtifact(part,'video') &&
      /全部|所有|整组|这[一两二三四五六七八九十\d]+[张镜个]/u.test(part));
    if (!whole || !matchesBatchSize(clauses.join('，'),total) || !clauses.some(part=>release[1].test(part)))
      return {phase:'images',hold:true,reviewAll:total};
  }
}

export function creativeReview(input, turns = []) {
  if (input?.agentMode !== 'super' || input.goalAdjustment || input.goalRevision || input.goalSummaryId ||
      input.nodeHandoff || !input.userText) return;
  const text = input.userText.trim();
  const phase = turns.at(-1)?.creativeReview?.phase;
  const index = stages.indexOf(phase);
  if (input.continuationId) return index < 0 ? undefined : { phase, hold:true };
  if (index >= 0 && turns.at(-1)?.clarification && text.startsWith('【澄清答复】')) return { phase };
  if (index < 0 || /新(?:的)?(?:项目|任务)|另一个项目|独立任务|另外帮我/u.test(text)) return startReview(text);
  const independent = (single.test(text) || /(?:做|生成|制作)一[段个条].{0,10}(?:视频|音效|配音)/u.test(text)) &&
    !/这版|按|根据|上面|[该本]片|分镜|重做|继续|修改|改第|第.{1,3}张|上一|刚才|基于|先别|这组/u.test(text);
  if (independent || (film.test(text) && complexBrief(text) && !affirmative.test(text) && !revision.test(text) && !/按|上面|基于|这版/u.test(text))) return startReview(text);
  const previous = previousDelivery(turns);
  const valid = previous?.turnId && !previous.error && !previous.cancelled && !previous.undone && !previous.clarification &&
    Boolean(previous.reply?.trim() || previous.change?.createdNodeIds?.length || previous.deliveredNodes?.length);
  const back = /(?:退回|回到|返回|重新做|重新写|重写)(?:上一步的|上一步|原来的)?(方向|创意|分镜|提示词)/u.exec(reviewInstructions(text));
  if (back && !question.test(text)) {
    const earlier = back[1] === '分镜' ? 1 : back[1] === '提示词' ? 2 : 0;
    if (earlier < index) return { phase: stages[earlier] };
  }
  const decision = decisionClauses(text,index).join('，');
  const hold = {phase, hold:true};
  // Distinguish “其他先不做” on a fully parsed preview from a general pause.
  if (valid && phase==='prompts' && !previous.creativeReview.changed) {
    const scoped = scopedImageReview(input,previous,turns.at(-1));
    if (scoped) return scoped;
  }
  if (valid && phase==='images' && previous.creativeReview.shots) {
    const preview=continuePreview(input,previous,turns);
    if (preview) return preview;
  }
  if (suspendedWork(decision)) return hold;
  if (revision.test(decision) && !question.test(decision)) return {phase};
  if (!valid || !decision || pendingInstruction(decision) || index===stages.length-1) return hold;
  // A changed source invalidates downstream approvals. Only an explicit
  // sign-off on the new board can resume, and only for drafting prompts.
  if (previous.creativeReview.changed && (!previous.reviewBinding?.boards?.length ||
      !/(?:确认|通过|同意|批准).{0,10}分镜|分镜.{0,12}(?:确认|通过|批准|没问题)/u.test(decision))) return hold;
  const next=stages[index+1];
  if (index>=2) {
    const lastUser = turns.findLast(turn => !turn.continuationId);
    const resuming = Boolean(lastUser?.creativeReview?.hold);
    if (portion.test(decision) || !approvedMediaDecision(next,text,resuming) || !matchesApprovalCount(previous,decision)) return hold;
  } else {
    const option = phase === 'concept' ? selectConcept(previous,decision,text) : {};
    if (option.unresolved || !(option.selected || affirmative.test(decision) || accepted.test(decision) ||
        phaseRequests[index+1].test(decision))) return hold;
  }
  return {phase:next, sourceTurnId:previous.turnId};
}
