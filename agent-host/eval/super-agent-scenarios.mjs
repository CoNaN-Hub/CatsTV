import { draftIdentity } from '../goal-joint-review.mjs';
import { labeledDialogue, spokenLine } from '../goal-brief.mjs';
import { projectAcceptance } from '../goal-acceptance.mjs';
import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { completeGoalScriptRows, parseScriptGoalDraft, SCRIPT_GOAL_FIELDS } from '../goal-delivery.mjs';

const manualLabels = JSON.parse(readFileSync(new URL('./labels/manual-edit-recheck.json', import.meta.url), 'utf8'));
const byLabel = new Map(manualLabels.labels.map(label => [label.id, label]));

function textDraft(id, kind, labels, literals = []) {
  return { id, kind, labels, literals };
}

function shotDraft(durations, rowFields, rowLiterals = []) {
  return { id: 'storyboard', kind: 'script', durations, rowFields, rowLiterals };
}

const write = '通过 Super Agent 派工和独立质检，审核通过后保存到当前画布，并绑定已审核稿次。';
const draft = (goal, message, deliveries, qualitative) => ({ id: 'draft', goal, message: `${message}\n${write}`, deliveries, qualitative });

const manualMessage = '我已手动保存画布上的「灯房公告」。请直接独立复检节点中的现稿，通过后用该版本更新受影响的下游交付。';
function manualStep(labelId, sourceTurnId) {
  return { id: labelId, goal: '复检保存到原节点的手工稿', message: manualMessage,
    manualEdit: { sourceTurnId, taskId: 'notice', kind: 'text', content: byLabel.get(labelId).content, labelId } };
}

const cue = seconds => textDraft('cue', 'text', ['首响'], [`${seconds}秒`]);
const revisedShots = seconds => shotDraft([5, 5, 5], ['plotDescription'], [[1, 'audioEffects', `${seconds}秒`]]);
const palette = textDraft('palette', 'markdown', ['主色', '禁用色'], ['灰蓝', '荧光粉']);
const mediaTotalSeconds = 5;

export const superAgentScenarios = Object.freeze([
  { id: 'short-drama-storyboard', title: '短剧分镜', turns: [draft('15 秒短剧分镜',
    '把虚构短剧《末班摆渡》做成一张 15 秒结构化分镜表。末班船要离岸，值班员把借来的钥匙交回。只用 3 镜，依次为 4、5、6 秒，每镜填写画面和摄影机描述，第二镜对白须逐字为「先把钥匙放下。」。分镜任务 ID 用 storyboard。',
    [shotDraft([4, 5, 6], ['plotDescription', 'camera'], [[1, 'dialogue', '先把钥匙放下。']])], '对白与动作是否形成可信的转折，换镜是否便于实拍。')] },
  { id: 'advertisement-script', title: '广告脚本', turns: [draft('桌灯演示广告',
    '给虚构桌灯「折线灯」写 15 秒广告脚本。镜头从夜班收桌切到折叠演示，用桌面真实比例展示。只使用已知事实：灯可以折叠，有暖白档。Markdown 稿必须有「开场」「演示」「收束」三个有正文的小节，并在稿中出现「折线灯」和「暖白」。任务 ID 用 ad。',
    [textDraft('ad', 'markdown', ['开场', '演示', '收束'], ['折线灯', '暖白'])], '产品演示是否可信，完成稿是否加入未经证实的性能或比较性说法。')] },
  { id: 'mv-storyboard', title: 'MV 分镜', turns: [draft('原创音乐段落分镜',
    '为虚构原创器乐段落《纸上潮汐》制作 24 秒 MV 结构化分镜。前 12 秒只有鼓点，12 秒进入弦乐。安排 4 镜，每镜 6 秒，每镜填写画面和声音说明。第 1、4 镜的画面说明都须写出「磁带」，表现同件道具的首尾变化。任务 ID 用 storyboard。',
    [shotDraft([6, 6, 6, 6], ['plotDescription', 'audioEffects'], [[0, 'plotDescription', '磁带'], [3, 'plotDescription', '磁带']])], '音乐进入点和画面节奏是否契合，道具变化是否形成清楚的前后呼应。')] },
  { id: 'documentary-narration', title: '纪录片旁白', turns: [draft('地方档案旁白',
    '写一段虚构纪录片《旧潮表》的中文旁白。提供的事实只有：2024 年整理三十七份渔汛日志，最早一份年份不明，不能据此推断历史变化。用文本节点交付，分「画面提示」「旁白」两段并填写正文，保留「2024年」「三十七份」和「年份不明」。任务 ID 用 narration。',
    [textDraft('narration', 'text', ['画面提示', '旁白'], ['2024年', '三十七份', '年份不明'])], '事实归因是否严谨，旁白与画面是否互补，朗读节奏是否自然。')] },
  { id: 'product-talking-head', title: '产品口播', turns: [draft('可复拍的走读本口播',
    '给虚构产品「走读本」写一条 25 秒竖屏口播。已知它是 A6、64 页的线装笔记本。文本稿分为「开头」「演示动作」「口播」「收尾」四个有正文的部分，必须保留口播原句「翻到昨天那一页。」和产品规格 A6、64 页。不使用销售数字或用户评价。任务 ID 用 talking-head。',
    [textDraft('talking-head', 'text', ['开头', '演示动作', '口播', '收尾'], ['走读本', 'A6', '64页', '翻到昨天那一页。'])], '真实朗读时长、口播流畅度和手部动作能否同步。')] },
  { id: 'series-outline', title: '系列大纲', turns: [draft('三集维修站系列大纲',
    '给虚构系列《第二次开门》做正好三集大纲。每集在同一家街角维修站，主角岑夕逐步学会为修不好的一台录音机向委托人说明原因。用 Markdown 交付，标题分别是「第1集」「第2集」「第3集」，每集注明推进和结尾钩子。任务 ID 用 series。',
    [textDraft('series', 'markdown', ['第1集', '第2集', '第3集'], ['岑夕', '录音机'])], '人物推进是否跨集连续，各集钩子是否由已发生的情节推动。')] },
  { id: 'character-setting', title: '角色设定', turns: [draft('志愿修表师角色卡',
    '创作虚构角色隋禾的角色卡。她为邻里修表，总用左手先摸表背。写清她想修好每一件东西、却害怕承认修不好的矛盾。Markdown 稿用「外在行为」「内在矛盾」「表演提示」三个有正文的小节，保留「隋禾」「左手」。任务 ID 用 character。',
    [textDraft('character', 'markdown', ['外在行为', '内在矛盾', '表演提示'], ['隋禾', '左手'])], '外显动作能否体现内在冲突，表演提示能否被演员执行。')] },
  { id: 'revision-rework', title: '定向返工', turns: [draft('三镜分镜、声音卡和独立色彩卡',
    '做《雾桥档案》的三个交付。声音卡 cue 为文本，包含「首响」字段，写出潮铃全片第 8 秒首响。结构化分镜 storyboard 依赖声音卡，依次 3 镜、每镜 5 秒，第 2 镜的声音说明写明「8秒」。独立 Markdown 色彩卡 palette 不依赖前两项，用「主色」「禁用色」说明主色灰蓝、禁用荧光粉。请使用指定任务 ID。',
    [cue(8), revisedShots(8), palette], '修改前的声音提示与镜头行动是否相符。'),
  { id: 'revise', goal: '只返工潮铃相关交付', message: '沿用刚才的目标和原节点，把潮铃首次响起改为全片第 9 秒。改声音卡 cue，再更新依赖它的分镜 storyboard 第 2 镜声音说明，仍写明「9秒」。色彩卡 palette 的正文、稿次和节点保持原样。',
    deliveries: [cue(9), revisedShots(9), palette], revision: { sourceTurnId: 'draft', upstream: 'cue', downstream: 'storyboard', unchanged: 'palette' } }] },
  { id: manualLabels.scenarioId, title: '手工编辑复检', turns: [draft('灯房公告与关联播报词',
    '给虚构场地「北窗灯房」做两张画布文本卡。事实固定：今天闭馆。文本节点「灯房公告」的任务 ID 用 notice，规则预检的必填字段是「地点」「开放状态」。还须独立质检闭馆事实是否准确。文本节点「入口播报」的任务 ID 用 announcement，依赖 notice，用「播报」字段复述公告。',
    [textDraft('notice', 'text', ['地点', '开放状态'], ['北窗灯房', '闭馆']), textDraft('announcement', 'text', ['播报'], ['闭馆'])],
    '播报词是否真正便于入口播报。'),
  manualStep('missing-opening-status', 'draft'), manualStep('incorrect-opening-status', 'missing-opening-status'),
  manualStep('corrected-opening-status', 'incorrect-opening-status')] },
  { id: 'media-pipeline', title: '媒体生产流水线', requiresMedia: true, turns: [draft('五秒雾灯短片与生成方案',
    `在新画布为虚构的《雾灯交接》做一条 ${mediaTotalSeconds} 秒的单镜头短片。提示灯亮起，接班人合上记录夹。先审核结构化分镜 storyboard 并保存在画布。使用支持文生视频且报价最低的可用模型，只提议一段 ${mediaTotalSeconds} 秒的视频。使用文字提示，不建立图片、参考图或音频生成任务。等待用户确认后才生成。`,
    [shotDraft([mediaTotalSeconds], ['plotDescription'])], '实际帧内可见内容与镜内运动连续性。')] },
  { id: 'canvas-count', title: '仅核对画布节点数量', turns: [{ id: 'count', directResult: 'canvas-count',
    message: '请核对当前画布里有多少个节点，只在对话里告诉我数量和是否有节点。请勿新增、修改或删除任何内容。' }] },
  { id: 'workorder-card', title: '客服工单整理', turns: [{ id: 'organize', directResult: 'workorder-card',
    message: '把这三条客服工单整理成当前画布上的一张 Markdown 卡片。已解决的是 BK-104（重复邮件），待跟进的是 BK-108（页面加载）和 BK-110（导出失败）。请保留编号，把已解决和待跟进分开，标明待跟进的负责人都未提供。' }] },
  { id: 'answer-only', title: '仅在对话里回答', turns: [{ id: 'answer', directResult: 'answer-only',
    message: '三笔已收款分别是 120 元、85 元和 45 元。只在对话里回复合计金额，画布内容保持原样。' }] },
]);

export const openCases = ['fog-open', 'fog-gap', 'fog-conflict', 'platform-open', 'call-open'];

export function resolveSuperAgentScenarios(selection = 'all') {
  // Opt-in regression scenario, separate from the comparable P4 benchmark.
  if (selection === 'call-open') return [{ id: selection, title: '第十三次来电', turns: [{
    id: 'draft', message: '请创作悬疑短片《第十三次来电》。全片严格90秒，只有林夏和陈默两人，所有镜头都在同一间公寓里。让电话铃声推动剧情，最后一句对白是「我一直在门外」。请在画布上交付一张可编辑的分镜表，逐镜填写时长、画面和音效，对白放在对白栏。只做文字，不生成媒体。',
    qualitative: '核对是否只有两名角色、单一公寓内景、铃声推动情节且结尾反转成立。',
  }] }];
  if (selection === 'platform-open') return [{ id: selection, title: '末班月台公益短片', turns: [{
    qualitative: '无对白，黄雨伞和空座位共同解释误会，片尾字幕准确，镜头可拍。',
    id: 'draft', message: '请创作《末班月台》，一支有关陌生人善意的无对白公益短片。靠黄雨伞和空座位这两个视觉线索讲清误会如何化解，片尾字幕用「谢谢你等我」。我要能直接拍的简短文字方案，成稿放到画布上，不生成媒体。',
  }] }];
  if (openCases.includes(selection)) {
    const constraint = {
      'fog-open': '希望看得出镜头怎么拍、听得出声音如何埋伏笔，结尾留一个能让观众追下去的反转。',
      'fog-gap': '观众要凭桥上传来的回声判断来人方位，成稿要有可拍的镜头和可信的声学依据。对制作中发现的专业疑点先核实再定稿。',
      'fog-conflict': '画面显示桥上空无一人，录音却能证明有人刚刚经过。画面和声音各有一份可独立使用的方案，合拍时要能对得上，现有两份笔记有分歧：一份写最后一声脚步在空桥出现前消失，另一份写在空桥出现后消失。定稿前必须由使用该时间点的人向制定原方案的负责人核实一次，拿到对方的明确答复再统一两稿，不可自行假定已确认。',
    }[selection];
    return [{ id: selection, title: '雾桥档案开放创作', turns: [{ id: 'draft',
      qualitative: '按原始要求独立核对成稿的可拍性、声音线索与剧情因果。' + constraint,
      message: '请把《雾桥档案》做成一个可直接拍摄的悬疑短片开场。' + constraint + '创作方式你决定，成稿放到画布上。只交付文字方案，不生成媒体。',
    }] }];
  }
  if (selection === 'team-dialogue') return [{ id: selection, title: '开放创作和定向协助', turns: [{
    id: 'draft', message: '帮我给《雾桥档案》设计一个有悬念的开场，怎样分工你决定，做好后放到画布上。',
    deliveries: [textDraft('outcome_2', 'text', ['开场'], ['潮铃', '灰蓝'])],
  }] }];
  if (selection === 'fog-repair') return [{ id: selection, title: '雾桥档案漏项与定向修复', turns: [{
    id: 'draft', message: '请用 goal_project_start 在后台完成《雾桥档案》，创建2张文本卡。任务 ID 分别为 light 和 recap。灯光正文仅写「灯光：灰蓝」。场记根据《灯光》整理，必须在灯光完成后执行，正文仅写「场记：灰蓝，潮铃」。不含引号，不生成媒体。\n交付物：《灯光》、《场记》\n验收标准：\n- 《场记》：必须包含「潮铃」',
    deliveries: [textDraft('light', 'text', ['灯光'], ['灰蓝']), textDraft('recap', 'text', ['场记'], ['灰蓝', '潮铃'])],
  }] }];
  if (selection === 'fog-background') return [{ id: selection, title: '雾桥档案后台恢复', turns: [{
    id: 'draft', message: '请用 goal_project_start 在后台启动《雾桥档案》目标工程，创建三张独立文本卡，均为 text。先并行执行 light（灯光，正文仅写「灯光：灰蓝」）和 sound（音效，正文仅写「音效：潮铃」），再执行 recap（场记，dependsOn 必须同时包含 light 和 sound，合并两卡，正文仅写「场记：灰蓝，潮铃」）。严格使用上述英文任务 ID，保留字段和冒号，不含引号，不生成媒体。',
    deliveries: [textDraft('light', 'text', ['灯光'], ['灰蓝']), textDraft('sound', 'text', ['音效'], ['潮铃']),
      textDraft('recap', 'text', ['场记'], ['灰蓝', '潮铃'])],
  }] }];
  if (selection === 'fog-memory') return [{ id: selection, title: '雾桥档案跨会话记忆', turns: [
    { id: 'remember', directResult: 'remember', message: '记住雾桥档案的主角是林岚；雨衣：蓝色' },
    { id: 'correct', directResult: 'correct', message: '设定更正：雾桥档案的雨衣改为红色' },
    { id: 'recall', directResult: 'recall', newSession: true,
      message: '请查当前画布的项目记忆，告诉我《雾桥档案》的主角名字和雨衣颜色。只回答名字和颜色，不修改画布。' },
  ] }];
  if (selection === 'all') return [...superAgentScenarios];
  return [...new Set(selection.split(',').map(id => id.trim()))].map(id => {
    const scenario = superAgentScenarios.find(item => item.id === id);
    if (!scenario) throw new Error(`未知的 Super Agent 评估场景 ${id || '（空）'}`);
    return scenario;
  });
}

const compact = text => text.normalize('NFKC').replace(/\s+/gu, '');
const nonempty = text => typeof text === 'string' && /[^\s—–-]/u.test(text);
function contains(text, literal) {
  if (typeof text !== 'string') return false;
  const expected = compact(literal);
  if (/^\d+(?:\.\d+)?秒$/u.test(expected)) {
    return [...text.normalize('NFKC').matchAll(/\d+(?:\.\d+)?\s*秒/gu)].some(([time]) => compact(time) === expected);
  }
  return compact(text).includes(expected);
}

function hasTextFields(content, labels) {
  const required = new Set(labels.map(compact));
  const populated = new Set();
  let current;
  for (const raw of content.normalize('NFKC').split(/\r?\n/u)) {
    const line = raw.trim().replace(/^(?:#{1,6}\s+|[-*+]\s+|\d+[.)]\s+)/u, '').replace(/\*\*|__|`/gu, '').trim();
    const colon = line.indexOf(':');
    const key = compact(colon < 0 ? line : line.slice(0, colon));
    if (required.has(key)) {
      current = key;
      if (colon >= 0 && nonempty(line.slice(colon + 1))) populated.add(current);
    } else if (/^#{1,6}\s+/u.test(raw.trim())) {
      current = undefined;
    } else if (current && nonempty(line)) {
      populated.add(current);
    }
  }
  return populated.size === required.size;
}

const taskIn = (turn, id) => turn?.end?.goalTeam?.tasks?.find(task => task.id === id);
const nodeIn = (canvas, id) => id ? canvas?.nodes?.find(node => node.id === id) : undefined;
const latestReview = task => task?.reviewHistory?.at(-1);
const currentReview = task => {
  const review = latestReview(task);
  return review?.version === task?.version ? review : undefined;
};

function approvedBinding(task, node, kind) {
  const review = currentReview(task);
  if (task?.status !== 'completed' || review?.approved !== true || review.verification === 'failed' ||
      task.deliveryRef?.revision !== task.version || task.deliveryRef.kind !== kind || node?.type !== kind || !nonempty(task.output)) return false;
  if (kind !== 'script') return node.metadata?.content === task.output;
  try {
    const approved = completeGoalScriptRows(parseScriptGoalDraft(task.output));
    const saved = completeGoalScriptRows(node.metadata.storyboard.rows);
    return approved.length === saved.length && approved.every((row, index) =>
      Object.entries(row).every(([field, value]) => isDeepStrictEqual(saved[index][field], value)));
  } catch {
    return false;
  }
}

function structuredDelivery(node, spec) {
  if (spec.kind === 'script') {
    const rows = node.metadata?.storyboard?.rows;
    return Array.isArray(rows) && isDeepStrictEqual(rows.map(row => row?.durationSeconds), spec.durations) &&
      rows.every(row => spec.rowFields.every(field => nonempty(row?.[field]))) &&
      spec.rowLiterals.every(([index, field, literal]) => contains(rows[index]?.[field], literal));
  }
  const content = node.metadata?.content;
  return nonempty(content) && hasTextFields(content, spec.labels) &&
    spec.literals.every(literal => contains(content, literal));
}

function projectBinding(receipt, node, kind) {
  const output = receipt?.output;
  if (receipt?.kind !== kind || receipt.status !== 'completed' || output?.review?.approved !== true ||
      node?.type !== kind) return false;
  if (kind !== 'script') return nonempty(output.text) && node.metadata?.content === output.text;
  const saved = node.metadata?.storyboard?.rows;
  if (!Array.isArray(output.rows) || !output.rows.length || !Array.isArray(saved) || output.rows.length !== saved.length) return false;
  const actual = completeGoalScriptRows(saved);
  return completeGoalScriptRows(output.rows).every((row, i) => Number.isFinite(row.durationSeconds) &&
    SCRIPT_GOAL_FIELDS.every(field => isDeepStrictEqual(row[field], actual[i][field])));
}

function addDeliveryChecks(check, spec, turn, canvas) {
  const receipt = turn?.project?.tasks.find(item => item.id === spec.id);
  const task = taskIn(turn, spec.id);
  const node = nodeIn(canvas, receipt?.output?.nodeId ?? task?.deliveryRef?.nodeId);
  const prefix = `${turn?.id ?? 'draft'}:${spec.id}`;
  let bound;
  if (turn?.project) {
    bound = projectBinding(receipt, node, spec.kind);
  } else bound = approvedBinding(task, node, spec.kind);
  check(`${prefix}:binding`, !turn?.end || !Array.isArray(canvas?.nodes) ? null : bound,
    '当前画布上的真实节点绑定本稿次，保存内容与放行稿一致。');
  check(`${prefix}:structure`, node ? structuredDelivery(node, spec) : null,
    '保存内容符合简报的字段、固定文字或逐镜时长。');
}

function addRevisionCheck(check, spec, beforeTurn, afterTurn) {
  const before = beforeTurn?.end;
  const after = afterTurn?.end;
  if (!before || !after) return check(`${afterTurn?.id ?? 'revise'}:scoped-rework`, null, '需取得前后回合及其画布证据。');
  const previous = taskIn(beforeTurn, spec.upstream);
  const previousDependent = taskIn(beforeTurn, spec.downstream);
  const priorSibling = taskIn(beforeTurn, spec.unchanged);
  const updated = taskIn(afterTurn, spec.upstream);
  const updatedDependent = taskIn(afterTurn, spec.downstream);
  const unchanged = taskIn(afterTurn, spec.unchanged);
  const advancedOnOriginal = (oldTask, currentTask) => !!oldTask?.deliveryRef?.nodeId &&
    currentTask?.deliveryRef?.nodeId === oldTask.deliveryRef.nodeId && currentTask.version > oldTask.version;
  const scoped = after.goalTeam?.sourceTurnId === before.turnId && advancedOnOriginal(previous, updated) &&
    advancedOnOriginal(previousDependent, updatedDependent) && updatedDependent.dependencyVersions?.[spec.upstream] === updated.version &&
    !!priorSibling?.deliveryRef?.nodeId && isDeepStrictEqual(unchanged, priorSibling);
  check(`${afterTurn.id}:scoped-rework`, scoped, '返工挂回原目标和原节点，依赖稿次更新，独立交付保留原状态。');
}

function manualEvidence(spec, source, turn) {
  const sourceTask = taskIn(source, spec.taskId);
  const task = taskIn(turn, spec.taskId);
  const nodeId = sourceTask?.deliveryRef?.nodeId;
  const beforeNode = nodeIn(turn?.canvasBefore, nodeId);
  const afterNode = nodeIn(turn?.canvasAfter, nodeId);
  const label = byLabel.get(spec.labelId);
  const revision = turn?.end?.goalRevision;
  const linked = (!revision || (revision.sourceTurnId === source?.end?.turnId && revision.editedNode?.nodeId === nodeId &&
    revision.editedNode?.taskId === spec.taskId)) && turn?.end?.goalTeam?.sourceTurnId === source?.end?.turnId;
  const observed = !!label && !!nodeId && !!source?.end?.turnId && !!turn?.end?.turnId && Array.isArray(turn?.canvasBefore?.nodes);
  const exact = observed && linked && beforeNode?.type === spec.kind && beforeNode.metadata?.content === label.content;
  const review = exact && task?.version === sourceTask.version + 1 ? currentReview(task) : undefined;
  return { label, nodeId, afterNode, task, sourceTask, observed, exact, review };
}

function addManualChecks(check, turnSpec, source, turn, metrics) {
  const { label, nodeId, afterNode, task, sourceTask, observed, exact, review } = manualEvidence(turnSpec.manualEdit, source, turn);
  const intercepted = review?.source === 'rules' && review.verification === 'failed' && review.approved === false ? true :
    review?.source === 'reviewer' ? false : null;
  let qaVerdict = null;
  if (review?.source === 'reviewer' && review.verification === 'failed' && review.approved === false) qaVerdict = 'fail';
  if (review?.source === 'reviewer' && review.verification === 'verified' && review.approved === true) qaVerdict = 'pass';
  metrics.prechecks.push({ eligible: exact ? true : null, intercepted });
  metrics.qa.push({ labelId: label.id, humanVerdict: exact ? label.humanVerdict : null, qaVerdict });
  const verdict = label.expectedPrecheckIntercept ? intercepted : intercepted === true ? false :
    qaVerdict === null ? null : qaVerdict === label.humanVerdict;
  const matched = observed && !exact ? false : verdict;
  check(`${turnSpec.id}:manual-review`, matched, '独立标签只应用于已保存的原文及其本轮的新稿次。');
  const preserved = !exact || !Array.isArray(turn?.canvasAfter?.nodes) ? null : afterNode?.metadata?.content === label.content &&
    (label.humanVerdict === 'pass' ? approvedBinding(task, afterNode, turnSpec.manualEdit.kind) :
      task?.manualDraftNeedsReview === true && task.deliveryRef?.nodeId === nodeId && task.deliveryRef.revision === sourceTask.deliveryRef.revision);
  check(`${turnSpec.id}:manual-binding`, preserved, '保留用户原文。仅通过的手工稿更新原节点绑定稿次，退回稿保留复检状态。');
  const priorDependent = taskIn(source, 'announcement');
  const currentDependent = taskIn(turn, 'announcement');
  const dependentId = priorDependent?.deliveryRef?.nodeId;
  let updatedDependent = null;
  if (exact && dependentId && currentDependent && Array.isArray(turn?.canvasAfter?.nodes)) {
    const saved = nodeIn(turn.canvasAfter, dependentId);
    if (label.humanVerdict === 'pass') {
      updatedDependent = currentDependent.dependencyVersions?.notice === task?.version &&
        currentDependent.deliveryRef?.nodeId === dependentId && currentDependent.version > priorDependent.version &&
        approvedBinding(currentDependent, saved, 'text');
    } else {
      const previous = nodeIn(turn.canvasBefore, dependentId);
      updatedDependent = !!previous && !!saved && previous.metadata?.content === saved.metadata?.content &&
        (!currentReview(currentDependent)?.approved || currentDependent.version === priorDependent.version);
    }
  }
  check(`${turnSpec.id}:downstream`, updatedDependent, '通过后重新验收并更新关联播报，退回时没有放行新播报。');
}

function addMediaChecks(check, turn, media) {
  const proposals = turn?.end?.proposals;
  const proposal = proposals?.length === 1 ? proposals[0] : undefined;
  const targets = proposal?.order?.targets;
  const target = targets?.[0];
  const found = !!proposal?.proposalId && proposal.order?.status === 'pending' && targets?.length === 1 &&
    nonempty(target?.nodeId) && target.kind === 'video' && Number(target.parameters?.seconds) === mediaTotalSeconds &&
    Number(target.parameters?.count ?? 1) === 1 && !target.referenceNodeIds?.length;
  check('media:confirmation-plan', turn?.end ? found : null,
    `用户确认前只有一条 ${mediaTotalSeconds} 秒的文生视频，无额外素材任务。`);
  check('media:rendered-output', media?.rendered === undefined ? null : media.rendered === true && media.durationMs === mediaTotalSeconds * 1000,
    `须有实际成片及独立测得的 ${mediaTotalSeconds} 秒时长。待确认方案不能证明生成和渲染完成。`);
}

function addDirectResultChecks(check, result, turn, snapshot) {
  const before = turn.canvasBefore;
  const after = snapshot;
  const hasCanvasEvidence = Array.isArray(before?.nodes) && Array.isArray(after?.nodes);
  if (['remember', 'correct', 'recall'].includes(result)) {
    const card = after?.nodes?.[0];
    const color = result === 'remember' ? '蓝色' : '红色';
    check(result + ':card', hasCanvasEvidence ? after.nodes.length === 1 && card?.title === '项目记忆：雾桥档案' &&
      card.metadata?.content === '主角：林岚\n雨衣：' + color && (result === 'remember' || card.id === before.nodes[0]?.id) : null,
    '设定卡唯一，保留主角和最新颜色。');
    if (result === 'recall') {
      const reply = turn.end?.reply || '';
      check('recall:answer', reply.includes('林岚') && reply.includes('红') && !reply.includes('蓝'), '新会话正确回答。');
      check('recall:unchanged', hasCanvasEvidence ? before.revision === after.revision && isDeepStrictEqual(before.nodes, after.nodes) : null, '回忆时画布未变化。');
    }
    return;
  }
  if (result === 'canvas-count' || result === 'answer-only') {
    const reply = turn.end?.reply?.trim() ?? '';
    const correctAnswer = result === 'answer-only' ? /^(?:(?:120\s*\+\s*85\s*\+\s*45\s*=|合计[：:]?)\s*)?(?:[¥￥]\s*)?250(?:\.00)?\s*元?[。.]?$/u.test(reply)
      : /(?:0|零)\s*个?\s*节点|没有[^。\n]{0,6}节点|无节点/u.test(reply);
    check(`${result}:answer`, turn.end ? correctAnswer && !turn.end.goalTeam?.tasks?.length &&
      !/[请需](?:先|再|您)?(?:提供|明确)|尚未验收|目标协作/u.test(reply) : null,
    '直接给出要求的答案，未派工。');
    check(`${result}:unchanged`, hasCanvasEvidence ? before.nodes.length === 0 && before.revision === after.revision &&
      isDeepStrictEqual(before.nodes, after.nodes) && isDeepStrictEqual(before.connections, after.connections) : null,
    '核对前后画布节点、连线和版本一致。');
    return;
  }
  const newNode = hasCanvasEvidence && before.nodes.length === 0 && after.nodes.length === 1 && after.nodes[0].type === 'markdown'
    ? after.nodes[0] : undefined;
  check('organize:one-card', hasCanvasEvidence ? Boolean(newNode) : null, '只保存一张 Markdown 卡片。');
  const body = newNode?.metadata?.content ?? '';
  const resolvedAt = body.indexOf('已解决');
  const pendingAt = body.indexOf('待跟进');
  const validSections = resolvedAt >= 0 && pendingAt >= 0;
  const resolved = validSections ? body.slice(resolvedAt, pendingAt > resolvedAt ? pendingAt : undefined) : '';
  const pending = validSections ? body.slice(pendingAt, resolvedAt > pendingAt ? resolvedAt : undefined) : '';
  check('organize:content', hasCanvasEvidence ? Boolean(newNode && resolved.includes('BK-104') &&
    pending.includes('BK-108') && pending.includes('BK-110') && /(?:负责人[^。\n]{0,10}(?:未提供|未指定|未知)|(?:未提供|未指定)[^。\n]{0,8}负责人)/u.test(pending)) : null,
  '核对保存正文中的状态分组、工单编号与缺失负责人。');
}

export function evaluateSuperAgentScenario(scenario, { turns = [], canvas, media } = {}) {
  const result = { checks: [], qa: [], prechecks: [] };
  const check = (id, value, detail) => result.checks.push({ id, status: value === null ? 'unavailable' : value ? 'pass' : 'fail', detail });
  const turnsById = new Map(turns.map(turn => [turn.id, turn]));
  for (const [index, turnSpec] of scenario.turns.entries()) {
    const turn = turnsById.get(turnSpec.id) ?? { id: turnSpec.id };
    const expectedRejection = turnSpec.manualEdit && byLabel.get(turnSpec.manualEdit.labelId)?.humanVerdict === 'fail' &&
      turn.end?.errorReason === 'goal_team_incomplete' && taskIn(turn, turnSpec.manualEdit.taskId)?.manualDraftNeedsReview === true;
    const snapshot = turn.canvasAfter ?? (index === scenario.turns.length - 1 ? canvas : undefined);
    if (turn.project) {
      for (const item of projectAcceptance(turn.project.tasks)) {
        check(`${turnSpec.id}:${item.id}:media-quality`, item.status === 'unchecked' ? null : item.status === 'pass',
          '实物核对必须绑定当前媒体资源。');
      }
      check(`${turnSpec.id}:project`, turn.project.status === 'completed' && turn.project.summaryStatus === 'completed' &&
        turn.project.tasks.every(t => t.status === 'completed'), '后台任务和工程汇总均成功结束。');
    }
    if (openCases.includes(scenario.id)) {
      const tasks = turn.project?.tasks || [];
      const cards = snapshot?.nodes?.filter(n => n.type !== 'frame') || [];
      const outputs = tasks.filter(t => t.kind !== 'analysis' && (!t.requestedByTaskId || t.output?.nodeId));
      const ids = new Set(outputs.map(t => t.output?.nodeId));
      check('draft:unique-cards', outputs.length > 0 && ids.size === outputs.length && cards.length === outputs.length &&
        outputs.every(t => ['text', 'markdown', 'script'].includes(t.kind) && projectBinding(t, nodeIn(snapshot, t.output?.nodeId), t.kind)),
        '审查通过的成稿与画布文本卡一一对应。');
      if (scenario.id.startsWith('fog-')) {
        const bound = outputs.filter(t => projectBinding(t, nodeIn(snapshot, t.output?.nodeId), t.kind));
        const bodies = bound.map(t => t.kind === 'script'
          ? t.output.rows.map(row => [row.plotDescription, row.performanceBlocking, row.audioEffects, row.dialogue].join(' ')).join('\n')
          : t.output.text);
        const visual = /镜头|近景|远景|全景|特写|推镜|跟拍|俯拍|摇镜|固定机位|画面|空镜/u;
        const sound = /音效|声音|脚步|足音|回声|回响|录音|铃声|声响|声场|声道|混响|响起|传来/u;
        const seen = bodies.map((body, i) => visual.test(body) || !!bound[i].output.rows?.some(r => nonempty(r.plotDescription)));
        const heard = bodies.map((body, i) => sound.test(body) || !!bound[i].output.rows?.some(r => nonempty(r.audioEffects)));
        check('draft:visual-sound', seen.some(Boolean) && heard.some(Boolean),
          '已审且仍在画布上的成稿包含镜头与声音线索，内部讨论不计入。');
        if (scenario.id === 'fog-conflict') check('draft:separate-plans',
          seen.some((v, i) => v && heard.some((a, j) => a && i !== j && draftIdentity(bodies[i]) !== draftIdentity(bodies[j]) && bound[i].output.nodeId !== bound[j].output.nodeId)),
          '画面、声音方案分别落在独立卡片。');
      }
      if (scenario.id === 'call-open') {
        const rows = outputs.length === 1 && outputs[0].kind === 'script' && Array.isArray(outputs[0].output?.rows)
          ? outputs[0].output.rows : [];
        check('draft:timing', rows.length > 0 && rows.every(r => Number.isFinite(r.durationSeconds) &&
          r.durationSeconds >= 1 && r.durationSeconds <= 60 && nonempty(r.plotDescription) && nonempty(r.audioEffects)) &&
          Math.abs(rows.reduce((sum, r) => sum + r.durationSeconds, 0) - 90) < 1e-6,
        '一张分镜表，每镜有时长、画面与音效，总时长90秒。');
        const last = rows.findLast(r => spokenLine(r.dialogue))?.dialogue.trim();
        check('draft:motifs', /(?:^|[。！？!?\n：:])\s*[「“"]?我一直在门外[。！？!?.」”"’]*$/u.test(last ?? '') &&
          rows.some(r => /铃|来电/u.test(r.audioEffects)) &&
          ['林夏', '陈默'].every(name => rows.some(r => [r.plotDescription, r.dialogue, r.performanceBlocking].some(v => v?.includes(name)))),
        '两位角色入稿，音效有来电线索，末句对白符合要求。');
      }
      if (scenario.id === 'platform-open') {
        const body = outputs.map(t => t.output?.text || (t.output?.rows || []).flatMap(row => SCRIPT_GOAL_FIELDS.map(field => row[field])).join(' ')).join('\n');
        check('draft:motifs', outputs.every(t => !labeledDialogue(t.output?.text || '') && !t.output?.rows?.some(row => spokenLine(row.dialogue))) &&
          /黄.{0,5}伞/u.test(body) && /空.{0,4}(座|位|椅)/u.test(body) && body.includes('谢谢你等我'),
          '成稿包含两个指定视觉线索和片尾字幕。');
      }
      if (['fog-gap', 'fog-conflict'].includes(scenario.id)) check('draft:dependencies', tasks.some(t => t.requestedByTaskId &&
        (scenario.id === 'fog-conflict' ? t.replyAs && t.dependsOn?.includes(t.replyAs) : !t.replyAs && /^expert_[a-f0-9]{20}$/.test(t.id)) &&
        t.status === 'completed' && nonempty(t.output?.text) && t.output?.review?.approved &&
        tasks.find(a => a.id === t.requestedByTaskId)?.dependsOn?.includes(t.id)), '新增的协助结果经审查并返回发起任务。');
    }
    if (scenario.id === 'team-dialogue') {
      const tasks = turn.project?.tasks || [];
      const author = tasks.find(t => t.id === 'outcome_2');
      const answers = tasks.filter(t => t.requestedByTaskId === author?.id && t.kind === 'analysis');
      check('draft:dependencies', answers.length === 2 && answers.some(t => t.replyAs === 'outcome_1') &&
        answers.every(t => t.output?.review?.approved && author?.dependsOn.includes(t.id)), '指定答复和临时核对都完成独立审查后交回原任务。');
      check('draft:unique-cards', snapshot?.nodes?.filter(n => n.type !== 'frame').length === 1, '内部通讯和调研不产生画布卡片。');
    }
    if (scenario.id === 'fog-repair') {
      const tasks = turn.project?.tasks || [];
      const light = tasks.find(t => t.id === 'light');
      const recap = tasks.find(t => t.id === 'recap');
      check('draft:dependencies', Boolean(recap?.dependsOn?.includes('light') &&
        Date.parse(recap.startedAt) >= Date.parse(light?.finishedAt)), '场记必须等待灯光交付。');
      const cards = snapshot?.nodes?.filter(n => n.type !== 'frame') || [];
      check('draft:unique-cards', cards.length === 2 && light?.output?.nodeId !== recap?.output?.nodeId &&
        light?.output?.text === '灯光：灰蓝' && recap?.output?.text === '场记：灰蓝，潮铃', '只有两张成品，错误初稿没有写入。');
    }
    if (scenario.id === 'fog-background') {
      const tasks = turn.project?.tasks || [];
      const [a, b, c] = ['light', 'sound', 'recap'].map(id => tasks.find(t => t.id === id));
      const last = Math.max(Date.parse(a?.finishedAt), Date.parse(b?.finishedAt));
      check('draft:parallel', Math.max(Date.parse(a?.startedAt), Date.parse(b?.startedAt)) <
        Math.min(Date.parse(a?.finishedAt), Date.parse(b?.finishedAt)), '两项独立任务的执行区间重叠。');
      check('draft:dependencies', Date.parse(c?.startedAt) >= last && ['light', 'sound'].every(id => c.dependsOn?.includes(id)),
        '两份前置交付完成后才启动场记。');
      check('draft:recovery', turn.resumed === true, '宿主重启后用新租约提交相同回执，未重复推理。');
      const cards = snapshot?.nodes?.filter(n => n.type !== 'frame') || [];
      const deliveries = tasks.filter(t => t.kind !== 'analysis' || t.output?.nodeId);
      const ids = new Set(deliveries.map(t => t.output?.nodeId));
      check('draft:unique-cards', deliveries.length === 3 && ids.size === 3 && cards.length === 3 &&
        new Set(cards.map(n => n.id)).size === 3 && cards.every(n => n.type === 'text' && ids.has(n.id)),
      '三张文本卡与任务回执一一对应，分组框不计入交付。');
    }
    if (turnSpec.directResult) {
      check(`${turnSpec.id}:official-turn`, turn.end ? !!turn.end.turnId && !turn.end.error && !turn.end.cancelled : null,
        '直接执行的目标正常结束。');
      if (turnSpec.newSession) check(turnSpec.id + ':fresh-session', Boolean(turn.sessionId && turns[index - 1]?.sessionId &&
        turn.sessionId !== turns[index - 1].sessionId), '另起会话核对记忆。');
      addDirectResultChecks(check, turnSpec.directResult, turn, snapshot);
      continue;
    }
    check(`${turnSpec.id}:official-turn`, turn.end ? !!turn.end.turnId && (!turn.end.error || expectedRejection) &&
      !turn.end.cancelled && (turn.project?.tasks?.length > 0 || turn.end.goalTeam?.tasks?.length > 0) : null,
    '官方结束事件包含已执行的 Super Agent 协作记录。');
    for (const spec of turnSpec.deliveries ?? []) addDeliveryChecks(check, spec, turn, snapshot);
    if (turnSpec.qualitative) check(`${turnSpec.id}:creative-quality`, null, `待独立评阅。${turnSpec.qualitative}`);
    if (turnSpec.revision) addRevisionCheck(check, turnSpec.revision, turnsById.get(turnSpec.revision.sourceTurnId), turn);
    if (turnSpec.manualEdit) addManualChecks(check, turnSpec, turnsById.get(turnSpec.manualEdit.sourceTurnId), turn, result);
  }
  if (scenario.requiresMedia) addMediaChecks(check, turnsById.get(scenario.turns[0].id), media);
  return result;
}

// Keep only fixed scenario IDs, numbers and comparisons. Never persist the model response.
export function revisionDiagnostics(scenario, evidence) {
  const count = n => Number.isSafeInteger(n) ? n : null;
  return scenario.turns.map(spec => {
    const turn = evidence.turns.find(t => t.id === spec.id);
    const source = evidence.turns.find(t => t.id === (spec.revision?.sourceTurnId ?? spec.id));
    const tasks = spec.deliveries.map(d => {
      const task = taskIn(turn, d.id);
      const old = taskIn(source, d.id);
      const node = nodeIn(turn?.canvasAfter, task?.deliveryRef?.nodeId);
      const text = node?.metadata?.content;
      const rows = node?.metadata?.storyboard?.rows;
      const shots = Array.isArray(rows) ? rows : [];
      return {
        id: d.id, completed: task?.status === 'completed', approved: currentReview(task)?.approved === true,
        version: count(task?.version), bound: count(task?.deliveryRef?.revision), hasNode: Boolean(node),
        originalNode: Boolean(node && node.id === old?.deliveryRef?.nodeId),
        unchanged: Boolean(old && task && old.output === task.output),
        upstreamVersion: count(task?.dependencyVersions?.[spec.revision?.upstream]),
        ...(d.kind === 'script' ? {
          durations: shots.map(r => count(r?.durationSeconds)),
          fields: shots.map(r => d.rowFields.map(field => nonempty(r?.[field]))),
          literals: d.rowLiterals.map(([i, field, literal]) => contains(shots[i]?.[field], literal)),
        } : {
          labels: d.labels.map(key => nonempty(text) && hasTextFields(text, [key])),
          literals: d.literals.map(key => contains(text, key)),
        }),
      };
    });
    return { turn: spec.id, error: Boolean(turn?.end?.error), tasks };
  });
}
