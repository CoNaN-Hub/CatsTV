import { matchesBatchSize, quantity, selectedBoard } from './creative-artifacts.mjs';
import { approvedMediaDecision, deliverySurface, localImageSelected, pendingInstruction, suspendedWork } from './creative-intent.mjs';
import { modelSetupNotice } from './creative-review.mjs';
import { isDeepStrictEqual } from 'node:util';
import { randomUUID } from 'node:crypto';
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai/utils/event-stream';
import { getCurrentTools } from '@earendil-works/pi-ai/utils/transcript';

// Only literal text-to-media commands can be compiled to drafts.
// A mismatch goes to the normal assistant. This path cannot submit a media order.
const command = /^(?:请|麻烦)?(?:帮我|给我)?(?:直接)?(?:(?:使用|用)(?:本对话选好的|已选的|当前的)?([^，。！？\n]{1,128}?))?\s*(生成|画|绘制|制作|做)\s*(?:一|1)(张|段|个|首|条)\s*([\s\S]*)$/u;
const naming = /(?:^|(?<=[。！？\n]))\s*(?:请)?(?:只)?(?:创建|新建)(?:一|1)个(?:名为|叫)「([^」\n]{1,48})」的图片节点[。，、\s]*/u;
const instructions = /^(?:(?:写好提示词|(?:交给)?本机生成卡确认后出图|只出一张|不切换模型|不重复提交)[。，、\s]*)+$/u;
const dependsOnContext = /[?？@]|(?:上|这|原|该|前|同|附|底|例|如)图|参考|之前|刚才|上次|同款|一样|继续|上一|不变|照旧|[按依]照|基于|根据|原来|它的|她的|他的|(?:这|那|上|前|第)(?:个|一张)|skill|https?:/iu;
const otherAction = /先别|先不|暂不|不要(?:画|生成|出图|提交|执行)|确认|提交|然后|接着|(?:再|另|还|多|各)(?:来|做|出|生成|画|给)|(?:两|二|三|四|五|六|七|八|九|\d+)张|要求|帮我|请你|想法|建议|方案|构思|创意方向|选择|分析|改写|优化|润色|设计思路|提示词|文案|画布|节点|发给|保存|导出|下载|积分|需要|怎么|是否|能否|多少钱|分镜|视频|短片|音频|配音|音乐|文档|脚本|prompt/iu;
const unparsedSettings = /模型|渠道|推理|画幅|比例|分辨率|尺寸|画质|[横竖](?:版|图|屏)|\d+\s*[:：x×]\s*\d+|\d+\s*(?:k|p|fps)|--/iu;
const option = /^(?:\d+[:：]\d+|\d+[kp](?![a-z\d])|\d+\s*(?:秒|s(?![a-z]))|[横竖](?:版图?|图|屏)|轻度推理|纯?文生图|无参考图)/iu;
const directive = /(?:^|[，。；,、\n])\s*(?:请|别|暂时|不用|使用|换成|再|先|改成|等我|切换|调用|指定)|小云雀|即梦|\b(?:pippit|lovart|libtv|dreamina|codex|antigravity)\b/iu;

// Compare the entire requested channel and model, not just a quoted model
// shared by multiple providers. Unknown aliases are left to the agent.
function matchesRoute(request, selected) {
  const [provider, model, extra] = selected.slice('local-'.length).split('::');
  if (!provider || !model?.trim() || model.startsWith('@') || extra !== undefined) return false;
  if (request === undefined) return true;
  const normalize = value => value.replace(/\s+/gu, '').toLowerCase();
  const route = normalize(request);
  const title = normalize(model);
  const aliases = { pippit: ['小云雀'], dreamina: ['即梦'], 'google-flow': ['googleflow', 'flow', 'flowmusic'], 'gemini-web': ['gemini网页'] };
  const labels = [provider, ...(aliases[provider] || [])];
  const modelOnly = (part, name = title) => part === name || part === '「' + name + '」';
  if (modelOnly(route)) return true;
  return labels.some(label => {
    if (!route.startsWith(label)) return false;
    const rest = route.slice(label.length).replace(/^cli/u, '');
    if (!rest) return true;
    const requested = rest.replace(/^的/u, '');
    return requested && (modelOnly(requested) || modelOnly(requested, title.split('/').at(-1)) ||
      (provider === 'pippit' && title.startsWith('图片模型') && modelOnly(requested, title.slice('图片模型'.length))));
  });
}

function matchesOption(value, preference, slot) {
  if (value === '纯文生图' || value === '文生图' || value === '无参考图') return slot === 'image';
  if (/^\d+\s*(?:秒|s)$/iu.test(value)) return slot === 'video' && parseInt(value, 10) === preference.durationSeconds;
  if (value === '轻度推理') return preference.modelParams?.effort === 'low';
  if (value.startsWith('横') || value.startsWith('竖')) {
    const [width, height] = (preference.size || '').split(':').map(Number);
    return value.startsWith('横') ? width > height : height > width;
  }
  if (/[:：]/u.test(value)) return value.replace('：', ':') === preference.size;
  return value.toLowerCase().replace(/p$/, '') === preference.resolution?.toLowerCase().replace(/p$/, '');
}

function stripMatchedSettings(source, preference, slot) {
  let rest = source;
  // Only trim format tokens at the boundaries, never inside the brief.
  for (let token; (token = option.exec(rest));) {
    if (!matchesOption(token[0], preference, slot)) return;
    rest = rest.slice(token[0].length).replace(/^[。；，、,\s]*的?\s*/u, '');
  }
  for (let suffix; (suffix = /[，、,\s]+(\d+[:：]\d+|\d+[kp]|\d+\s*(?:秒|s))[。.]?$/iu.exec(rest));) {
    if (!matchesOption(suffix[1], preference, slot)) return;
    rest = rest.slice(0, suffix.index);
  }
  return rest.trim();
}

const audioKinds = new Map([
  ['背景音乐', 'music'], ['配乐', 'music'], ['音乐', 'music'], ['BGM', 'music'],
  ['音效', 'soundEffect'], ['配音', 'speech'], ['旁白', 'speech'],
]);
const audioTitles = { music: '【背景音乐】', soundEffect: '【音效】', speech: '【配音】' };
const moreWork = /首帧|尾帧|首尾|素材|台词|剧本|配乐|旁白|音效|转场|音色|语速|时长|帧率|秒钟?|分钟|\d+\s*s\b|(?:两|二|三|四|五|六|七|八|九|\d+)(?:个|段|条|首|版)|版本|多段|拼接|合成|别做|勿|暂停|不要执行|等我/iu;

function parseAudio(description) {
  const prefix = /^(背景音乐|音乐|配乐|BGM|音效|配音|旁白)[，,。:：\s]+([\s\S]+)$/u.exec(description);
  if (prefix) return prefix;
  const suffix = /^(.+?)(?:的)?(背景音乐|音乐|配乐|BGM|音效)[。.]?$/u.exec(description);
  if (suffix) return [suffix[0], suffix[2], suffix[1]];
}

// Normalize the command prefix only. Preserve the creative text verbatim.
function commandText(text) {
  return text.trim().replace(/^你(?=直接|请|帮我|用)/u, '')
    .replace(/^((?:请|麻烦)?(?:给我|帮我)?(?:直接)?)调用/u, '$1用')
    .replace(/^((?:请|麻烦)?(?:给我|帮我)?(?:直接)?(?:使用|用)[^，。！？\n]{1,128}?)[，,]?\s*(?:实际|直接|帮忙|帮我|给我|请你|替我)?\s*(?=(?:生成|绘制|制作|画|做|来)\s*(?:一|1)?(?:张|个|段|首|条))/u, '$1')
    .replace(/^((?:请|麻烦)?(?:给我|帮我)?(?:直接)?(?:(?:使用|用)[^，。！？\n]{1,128}?)?)来(?=(?:一|1)张)/u, '$1生成')
    .replace(/(画|绘制|生成|做)张/u, '$1一张');
}

export function literalMediaNode(text, media) {
  if (!media || typeof text !== 'string' || text.length > 4000) return;
  const parts = command.exec(commandText(text));
  if (!parts) return;
  const [, route, verb, unit, description] = parts;
  const audio = parseAudio(description);
  const slot = unit === '张' ? 'image' : audio ? audioKinds.get(audio[1]) : 'video';
  const preference = media[slot];
  if (!preference?.model?.startsWith('local-') || !matchesRoute(route, preference.model)) return;
  if (slot !== 'image' && (verb === '画' || verb === '绘制' || (unit === '首' && slot !== 'music'))) return;
  let prompt = description.trim();
  const name = slot === 'image' && naming.exec(prompt);
  if (name) {
    const rest = prompt.slice(name.index + name[0].length);
    if (rest && !instructions.test(rest)) return;
    prompt = prompt.slice(0, name.index).trim();
  }
  if (slot === 'image') {
    const body = stripMatchedSettings(prompt, preference, slot)?.replace(/^(?:图片|图像|图)(?:[，,。:：\s]+|$)/u, '');
    if (!body) return;
    prompt = stripMatchedSettings(body, preference, slot)?.replace(/^(?:画面是|画面为|画面[：:]|提示词[：:])\s*/u, '');
  } else if (slot === 'video') {
    if (!/^local-(lovart|dreamina|libtv|pippit|google-flow|gemini-web)::/.test(preference.model)) return;
    const body = stripMatchedSettings(prompt, preference, slot);
    if (!body) return;
    const video = /^(?:视频|短片)[，,。:：\s]+([\s\S]+)$/u.exec(body) || /^(.+?)(?:的)?视频[。.]?$/u.exec(body);
    if (!video) return;
    prompt = stripMatchedSettings(video[1].trim(), preference, slot);
  } else {
    // Do not infer an audio purpose from a generic 'audio' preference. Spoken
    // text is literal and never goes through visual settings normalization.
    if (!preference.model.startsWith('local-libtv::') &&
        !(slot === 'music' && preference.model.startsWith('local-google-flow::'))) return;
    prompt = audio[2].trim();
    if (slot === 'speech') {
      if (/女声|男声|朗读|童声|方言|念出|读出|语气|音调|语种/u.test(prompt)) return;
      prompt = prompt.replace(/^(?:「([^」]+)」|“([^”]+)”|"([^"]+)")$/u, '$1$2$3').trim();
    }
  }
  if (!prompt || !/[\p{L}\p{N}]/u.test(prompt) || dependsOnContext.test(prompt) || otherAction.test(prompt) ||
      directive.test(prompt) || unparsedSettings.test(prompt) || moreWork.test(prompt) ||
      /附件|模仿|试试|随便|测试一下/u.test(prompt)) return;
  if (slot === 'image') return { type: 'image', title: name?.[1].trim() || '图片', prompt };
  if (slot === 'video') return { type: 'video', title: '视频', prompt };
  return { type: 'audio', title: audioTitles[slot], prompt };
}

export function literalImageNode(text, image) {
  return literalMediaNode(text, { image });
}

// Drafting is reversible. Starting a job is not. Derive the latter only from
// the user's current request, never from the tool name, a plan or a past draft.
const pause = /[?？]|确认|先看|等(?:我|等|下|会)|暂[不时缓]|预览|不要(?:真|实|直|动|画|做|出|执|生|提)|不(?:要|用)?(?:花|扣|消耗|执行)|别(?:动|真|出|生|画|做)|(?:暂|先)停|只(?:建|创建|写|要|给|看)|再生成|之后|然后|稍后|试算|仅|没说|假如|如果|do not|don.t|wait for|draft only|confirm first/iu;

// A generation test can name just a route and format. In this case the
// creative agent must supply the subject before any draft is written.
function routedImageTest(request, image) {
  const match = command.exec(request);
  return match?.[3] === '张' && match[1] && image?.model?.startsWith('local-') &&
    matchesRoute(match[1], image.model) && /^(?:图片|图像|图)[。.]?$/u.test(stripMatchedSettings(match[4], image, 'image'));
}

// The same per-turn contract applies to a numbered set of independent
// images and to a request for multiple interpretations of a short brief.
// A storyboard or an instruction to wait is handled before reaching here.
function imageBatch(request, media) {
  const [header, ...lines] = request.split(/\r?\n/u).map(line=>line.trim()).filter(Boolean);
  const order = /(?:实际|直接)?(?:并发|同时|并行)?(生成|画|绘制|制作|做)\s*([1-9]\d*|两|[二三四五六七八九]|[一二]?十[一二三四五六七八九]?)\s*张/u.exec(header || '');
  if (!order || /生成|绘制|画|制作|做/u.test(header.slice(0,order.index))) return;
  const count = quantity(order[2]);
  if (count<2 || count>24) return;
  const single = commandText(header.replace(order[0],order[1]+'一张'));
  if (!lines.length) {
    if (/(?:[一二三四五六七八九十两\d]+张|每张|各自|各出|总共|改成|只做)/u.test(header.slice(order.index+order[0].length))) return;
    const subject = literalMediaNode(single, media);
    if ((subject?.type==='image' && subject.title==='图片') || routedImageTest(single,media.image)) return {kind:'image',count};
    return;
  }
  if (lines.length!==count) return;
  const parts = command.exec(single.replace(/[，,。:：\s]+$/u,''));
  const choice = media.image;
  if (!parts || parts[3]!=='张' || !choice?.model?.startsWith('local-') || !matchesRoute(parts[1],choice.model)) return;
  const settings = stripMatchedSettings(parts[4].trim(),choice,'image');
  if (settings===undefined || !/^(?:图片|图像|图)?$/u.test(settings)) return;
  const nodes = [];
  for (const [i,line] of lines.entries()) {
    const item = /^(\d{1,2})[.、)）：:]\s*(.+)$/u.exec(line);
    if (!item || Number(item[1])!==i+1 || /(?:[一二三四五六七八九十两\d]+张|生成|并发|并行|每张|各出|总共|只做|\s\d+[、)）:：])/u.test(item[2])) return;
    const image = literalMediaNode('生成一张'+item[2],media);
    if (image?.type!=='image' || image.title!=='图片') return;
    nodes.push({...image, title:'图片 '+String(i+1).padStart(2,'0')});
  }
  return {kind:'image',count,nodes};
}

export function nativeExecutionCount(scope, active) {
  return scope.reviewed ? (scope.frames || active.approvedPrompts).length : (scope.count ?? 1);
}

export function nativeExecutionScope(active) {
  if (active?.agentMode !== 'super' || !active.nativeMedia || active.permissionMode === 'read-only' ||
      active.stopped || active.intentEpoch || active.supplements?.length || active.supplementInputs?.length ||
      active.nodeHandoff || deliverySurface(active.userText)==='chat' || active.continuationId || active.clarification || active.clarifiedGoal || active.goalSummaryId ||
      active.goalAdjustment || active.goalRevision || active.goalSourceTurnId || active.goalNodeScope ||
      active.selectedNodeIds?.length || active.references?.length || active.attachments?.length || active.skills?.length) return;
  const review = active.creativeReview;
  if (review) {
    if (review.hold || !review.sourceTurnId) return;
    // Admission resolved this request against a specific prompt receipt.
    // The latest text may only acknowledge model setup, not restate the order.
    if (review.shots) {
      if (review.phase==='images' && localImageSelected(active) &&
          selectedBoard(active.reviewBinding,review.shots) && review.shots.length===active.approvedPrompts?.length)
        return {kind:'image',reviewed:true};
      return;
    }
    if (!approvedMediaDecision(review.phase,active.userText) ||
        !matchesBatchSize(active.userText.normalize('NFKC'), (review.phase==='video' ? review.frames : active.approvedPrompts)?.length) ||
        /仅|先[生做出画]|只[生做出画]|第|部分|模型|渠道|横[版屏]|竖[版屏]|\d+\s*[:：秒kp]|积分|一[段个]|用(?:小云雀|即梦)|lovart|pippit|配乐|合并|拼接/iu.test(active.userText)) return;
    if (review.phase === 'video' && review.frames?.length && review.frames.length <= 24 &&
        review.frames.every(frame => frame.nodeId && frame.resourceId) &&
        /^local-(?:pippit|lovart)::[^@]/.test(active.nativeMedia.video?.model || '')) {
      return { kind: 'video', reviewed: true, frames: review.frames };
    }
    if (!active.approvedPrompts?.length || review.phase !== 'images' || !localImageSelected(active)) return;
    return { kind: 'image', reviewed: true };
  }
  const text = active.userText?.trim().replace(/[。；，,\s]+(?:不(?:需要|用)|无需)(?:再|我)?确认[。！.]?$/u, '')
    .replace(/[。；，,\s]+只出一张[，,、\s]+不切换模型[，,、\s]+不重复提交[。！.]?$/u, '')
    .replace(/(?:请)?只创建((?:一|1)个名为「[^」\n]{1,48}」的图片节点)[，,]\s*写好提示词[，,]\s*直接(?:开始)?(?:出图|生图|生成)[。！.]?$/u, '创建$1');
  if (!text || text.length > 4000 || pendingInstruction(text) || pause.test(text) ||
      /(?:和|及|另|再|与|外加|加上|分别|各|[，、；,])\s*(?:一|1|两|[二三四五六七八九十\d]+)(?:张|幅|段|首|条|份)/u.test(text) ||
      /草稿|晚点|过会|先不|先给我|别提|别扣|别执|不提交|勿提|不急|等一|暂(?:停|缓)|先发我|别真|不必(?:做|画|生)|稍等|审核|批准|决定|哪[个种]|可以吗|确认后/u.test(text)) return;
  const request = commandText(text)
    .replace(/[，,。\s]*(?:试试|(?:请)?(?:帮我|自动)?(?:完善|补全|写好)提示词[后再并]+直接(?:出图|生图|生成))[。.]?$/u, '');
  const batch = imageBatch(request,active.nativeMedia);
  if (batch) return batch;
  const intended = literalMediaNode(request, active.nativeMedia);
  if (!intended) {
    if (routedImageTest(request, active.nativeMedia.image)) return {kind:'image'};
    return;
  }
  const slot = intended.type === 'audio' ? Object.keys(audioTitles).find(key => intended.title === audioTitles[key]) : undefined;
  return { kind: intended.type, ...(slot ? { slot } : {}) };
}

// Enforce the same scope before each side effect and on the final receipt.
// A model may split a batch between calls. The turn owns the count.
export function guardNativeWrite(entry, canvasId, operation, args) {
  const scope = nativeExecutionScope(entry.input);
  if (!scope) return;
  const error = () => { throw new Error('请仅在当前画布按用户确认的类型、数量和提示词创建本轮节点。'); };
  if (args?.canvasId && args.canvasId !== canvasId) error();
  if (operation === 'plan.update' || operation === 'skill.load' || operation === 'clarify_questions') return;
  const created = entry.turn.createdNodeIds || [];
  if (scope.reviewed && operation === 'canvas.script.row.update') {
    const field = scope.kind + 'NodeId';
    if (!args.patches?.length || args.patches.some(patch => !created.includes(patch[field]) ||
        Object.keys(patch).some(key => !['rowId',field].includes(key)))) error();
    return;
  }
  if (scope.frames && operation === 'canvas.edge.create') {
    if (!args.fromNodeId || scope.frames[created.indexOf(args.toNodeId)]?.nodeId !== args.fromNodeId) error();
    return;
  }
  if (operation !== 'canvas.nodes.create') error();
  const count = nativeExecutionCount(scope, entry.input);
  const offset = Math.max(created.length, entry.generation.creationInputs?.length || 0);
  if (!args?.nodes?.length || args.nodes.length + offset > count) error();
  for (const [index,node] of args.nodes.entries()) {
    if (node.type !== scope.kind || !node.prompt?.trim() || node.prompt.length > 8000 ||
        (scope.nodes && node.prompt.trim() !== scope.nodes[offset+index].prompt) ||
        (scope.slot && !node.title?.trim().startsWith(audioTitles[scope.slot]))) error();
  }
}

// Only the host's completed canvas receipt may nominate nodes. A fresh live
// request in the client must still claim each of them once at the same revision.
export function nativeExecutionReceipt(entry, active, completion) {
  const { turn, generation } = entry;
  if (completion.error || completion.cancelled || turn.turnId !== active.turnId ||
      generation.aborted || generation.pendingInput || generation.intentEpoch || generation.permissionMode === 'read-only' ||
      turn.proposals?.length || turn.scriptProposals?.length || turn.deletedNodeIds?.length ||
      turn.revisionAfter <= turn.revisionBefore || !turn.createdNodeIds?.length || new Set(turn.createdNodeIds).size !== turn.createdNodeIds.length) return;
  const scope = nativeExecutionScope(active);
  const batch = generation.approvedBatch;
  if (active.creativeReview?.shots && !batch) return;
  if (batch && (!batch.linked || !generation.boundBoards?.has(batch.nodeId))) return;
  if (!scope || turn.createdNodeIds.length !== nativeExecutionCount(scope,active)) return;
  // Binding a new shot changes its parent storyboard. Only that receipt is
  // allowed alongside the creates, never an edit of the drafts themselves.
  if (turn.updatedNodeIds?.some(id => !scope.reviewed || !generation.boundBoards?.has(id) ||
      turn.createdNodeIds.includes(id))) return;
  const inputs = generation.creationInputs;
  if (inputs?.length !== turn.createdNodeIds.length ||
      inputs.some(item => item.kind !== scope.kind || !item.prompt || item.prompt.length > 8000)) return;
  const prompts = inputs.map(item => item.prompt);
  if (scope.nodes && prompts.some((text,i)=>text!==scope.nodes[i].prompt)) return;
  if (scope.frames) return scope.frames.length === prompts.length
    ? { kind: 'video', frames: scope.frames, nodeIds: [...turn.createdNodeIds], prompts } : undefined;
  if (scope.reviewed && (active.approvedPrompts?.length !== prompts.length ||
      prompts.some((text, i) => text !== active.approvedPrompts[i]))) return;
  return { kind: scope.kind, ...(scope.slot ? { slot: scope.slot } : {}), nodeIds: [...turn.createdNodeIds], prompts };
}

// When the ordered shots are confirmed, both the words and the
// destination IDs are already known. Issue normal Pi tool calls without
// asking the next provider to reconstruct text from compressed history.
function approvedDraft(entry, doc, signature) {
  const { active } = doc;
  const { generation, turn } = entry;
  const binding = active.reviewBinding;
  const prompts = active.approvedPrompts;
  const scope = nativeExecutionScope(active);
  if (scope?.kind !== 'image' || !scope.reviewed || !binding?.shotCount || binding.invalid ||
      binding.boards?.length !== 1) return;
  const shots = active.creativeReview.shots;
  const board = shots ? selectedBoard(binding,shots) : binding.boards[0];
  if (!board || (!shots && (board.hasImages || binding.shotCount !== prompts.length)) ||
      board.references || board.rowIds?.length !== prompts.length) return;
  const draft = { signature, turnId:turn.turnId };
  const batch = generation.approvedBatch;
  if (!batch) {
    if (turn.operationIds.length || entry.log.length || generation.toolCalledSinceYield ||
        generation.preparedRequests?.size || doc.lastStudioSnapshotRevision !== turn.revisionBefore) return;
    const nodes = prompts.map((prompt, i) => ({type:'image', title:'首帧 ' + String(shots?.[i] ?? i+1).padStart(2,'0'), prompt}));
    return { ...draft, name:'canvas_nodes_create', bind:board, args:{expectedRevision:turn.revisionBefore,nodes} };
  }
  if (batch.issued || batch.nodeId !== board.nodeId || turn.createdNodeIds.length !== prompts.length ||
      turn.revisionAfter !== doc.lastStudioSnapshotRevision || turn.updatedNodeIds.length ||
      !generation.creationInputs?.every((node,i)=>node.kind === 'image' && node.prompt === prompts[i])) return;
  const patches = board.rowIds.map((rowId,i) => ({rowId,imageNodeId:turn.createdNodeIds[i]}));
  return {...draft,name:'canvas_script_row_update',args:{nodeId:board.nodeId,expectedRevision:turn.revisionAfter,patches}};
}

// A pure hold is a local control, not an inference request or a job
// cancellation. Leave questions, quoted lines, partial work and amendments
// to the agent under the normal read-only suspension policy.
function pauseOnly(active) {
  if (active.goalProjectId || active.nativeReview || active.supplementInputs?.length) return false;
  const review = active.creativeReview;
  if (review && (!review.hold || review.changed || review.missingImages)) return false;
  const text = active.userText?.trim().replace(/[。.!！\s]+$/u, '');
  if (!text || text.length > 4000 || !suspendedWork(text)) return false;
  const match = /^(?:(.+)[，,。;；\n]\s*)?(?:请|麻烦)?(?:先|暂时)?(?:等(?:候|待)?(?:我的?|客户|甲方|新|进一步)?(?:消息|通知|答复|回复|指示)|稍等(?:一下)?|等一下|等一等|等等)(?:吧)?$/u.exec(text);
  if (!match) return false;
  const brief = match[1]?.trim();
  if (!brief) return true;
  if (review || /[？?「」“”"'。；;]|先|修改|改成|完了|完成|以后|后再|结束|随后|告诉|答复|回复|解释|多少钱|怎么办/u.test(brief)) return false;
  return Boolean(nativeExecutionScope({...active, userText:brief}));
}

export function prepareMediaDraft(entry, doc, signature) {
  const { active } = doc;
  const { turn, generation } = entry;
  if (active?.agentMode !== 'super' || active.turnId !== turn.turnId || active.stopped ||
      active.permissionMode === 'read-only' || generation.permissionMode === 'read-only' ||
      active.intentEpoch || active.supplements?.length || active.nodeHandoff || active.continuationId ||
      active.clarification || active.clarifiedGoal || active.goalSummaryId || active.goalAdjustment ||
      active.goalRevision || active.goalSourceTurnId || active.goalNodeScope || active.references?.length ||
      active.selectedNodeIds?.length || active.attachments?.length || active.skills?.length ||
      doc.loadedSkills?.length || doc.plan?.items?.some(item => item.status !== 'done') ||
      turn.studioReadAvailable !== true || !Number.isSafeInteger(doc.lastStudioSnapshotRevision)) return;
  if (!turn.operationIds.length && !entry.log.length && !generation.toolCalledSinceYield && !generation.preparedRequests?.size) {
    const notice = modelSetupNotice(active.creativeReview);
    if (notice || pauseOnly(active)) return { signature, turnId: turn.turnId, pause: true, ...(notice ? {notice} : {}) };
  }
  if (active.creativeReview) return approvedDraft(entry, doc, signature);
  if (suspendedWork(active.userText)) return;
  if (turn.revisionBefore !== doc.lastStudioSnapshotRevision || turn.operationIds.length || entry.log.length ||
      generation.toolCalledSinceYield || generation.preparedRequests?.size) return;
  const batch = nativeExecutionScope(active)?.nodes;
  if (batch) return {signature,turnId:turn.turnId,name:'canvas_nodes_create',args:{nodes:batch,expectedRevision:turn.revisionBefore}};
  const node = literalMediaNode(active.userText, active.nativeMedia);
  // A subject on its own still needs a creative pass. An explicitly supplied
  // prompt or a detailed description is ready to write verbatim.
  if (node?.type === 'image' && !/提示词[：:]/u.test(active.userText) &&
      node.prompt.length < 56 && !/[,，。；;!！?？\n].+[\p{L}\p{N}]/u.test(node.prompt)) return;
  if (node) return { signature, turnId: turn.turnId, name:'canvas_nodes_create', args:{nodes:[node],expectedRevision:turn.revisionBefore} };
}

// Use the official Durable tool dispatch so authorization, replay, revision
// checks and receipts are identical to a model-requested canvas write.
export function streamMediaDraft(entry, model, context, requestSignature) {
  const { generation, turn } = entry;
  const draft = generation.mediaDraft;
  if (!draft || draft.sent || generation.aborted || generation.pendingInput || generation.intentEpoch ||
      draft.turnId !== turn.turnId || (!draft.args?.patches && context.messages.at(-1)?.role !== 'user') ||
      (!draft.pause && !getCurrentTools(context.messages).some(tool => tool.name === draft.name)) ||
      (draft.bind && !getCurrentTools(context.messages).some(tool => tool.name === 'canvas_script_row_update')) ||
      requestSignature(context.messages) !== draft.signature) return;
  draft.sent = true;
  if (draft.args?.patches) generation.approvedBatch.issued = true;
  const stream = createAssistantMessageEventStream();
  const message = {
    role: 'assistant', api: model.api, model: model.id, provider: model.provider, timestamp: Date.now(),
    content: draft.pause ? [{ type: 'text', text: draft.notice || '好，等你通知。本轮没有提交生成。' }] :
      [{ type: 'toolCall', id: 'call_' + randomUUID().replaceAll('-', ''), name: draft.name,
        arguments: structuredClone(draft.args) }],
    stopReason: draft.pause ? 'stop' : 'toolUse',
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
  };
  stream.push({ type: 'done', reason: message.stopReason, message });
  return stream;
}

export function mediaDraftDelivered(entry, tool, args, result) {
  const { generation, turn } = entry;
  const draft = generation.mediaDraft;
  if (!draft?.sent || draft.pause || draft.turnId !== turn.turnId || generation.intentEpoch || generation.pendingInput ||
      generation.aborted || result.isError || tool.name !== draft.name || !isDeepStrictEqual(args, draft.args)) return false;
  if (draft.args.patches) {
    generation.approvedBatch.linked = turn.updatedNodeIds.includes(draft.args.nodeId);
    return generation.approvedBatch.linked;
  }
  if (turn.createdNodeIds.length !== draft.args.nodes.length) return false;
  if (!draft.bind) return true;
  generation.approvedBatch = {nodeId:draft.bind.nodeId};
  return false;
}
