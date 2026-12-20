import { createHash } from 'node:crypto';
import { mediaVersion } from './studio-evidence.mjs';
import { resolveStudioScope, storyboardRows } from './studio-focus.mjs';
import { reviewInstructions } from './goal-review-policy.mjs';

const fields = new Map([
  ['imageGenerationPrompt',/(?:图片|画面|首帧|生图|图像|绘图)(?:的)?提示词|imageGenerationPrompt/iu],
  ['videoMotionPrompt',/(?:视频|动态|运动|运镜|动作)(?:的)?提示词|videoMotionPrompt/iu],
  ['durationSeconds',/时长|秒数|durationSeconds/iu], ['camera',/机位|镜位|运镜|camera/iu],
  ['dialogue',/台词|对白|dialogue/iu], ['shotSize',/景别|shotSize/iu],
  ['plotDescription',/剧情|画面描述|剧情描述|plotDescription/iu], ['motion',/动作描述|motion\b/iu],
]);

// Restrict an explicit row edit. A mention for comparison or as a reference
// does not designate an edit target, and quoted text never supplies authority.
export function shotEditQuery(active) {
  if (active?.agentMode !== 'super' || active.goalNodeScope || active.goalRevision || active.goalAdjustment ||
      active.continuationId || active.goalSummaryId || active.nodeHandoff) return;
  const text = reviewInstructions(active.userText || '');
  if (!/(?:第\s*[\d一二三四五六七八九十百零两]|镜头?\s*#?\s*\d|rowId|shots?\s*#?\s*\d)/iu.test(text) ||
      !/改|润色|更新|调整|重写|替换|换成|换为|写入|写回|缩小|放大|挪|改为|edit|change|revise|replace|update/iu.test(text)) return;
  if (/^(?:按|参考|照着|基于|对照).{0,50}(?:新建|创建|写一|生成一)/u.test(text)) return;
  return text;
}

function editableFields(query) {
  const clauses = query.split(/[，,。；;！!\n]/u);
  const preserved = /保持|保留|不变|不改|不要动|别改|不能改|不要改|不要修改|不要调整|不许动|别动|不动|unchanged|preserve/iu;
  const requested = new Set(), locked = new Set();
  for (const clause of clauses) {
    const target = preserved.test(clause) ? locked : requested;
    for (const [name,pat] of fields) if (pat.test(clause)) target.add(name);
    if (/提示词/u.test(clause) && !/(?:图片|首帧|视频|动作|画面|生图|图像|绘图|动态|运动|运镜)(?:的)?提示词/u.test(clause)) {
      target.add('imageGenerationPrompt'); target.add('videoMotionPrompt');
    }
  }
  return [...fields.keys()].filter(field => !locked.has(field) && (!requested.size || requested.has(field)));
}

function resourceVersion(node) {
  if (!node) return;
  const m=node.metadata || {};
  return [node.id, node.type, mediaVersion(m), m.prompt, m.nativeCreation?.state];
}

// Bind by identity, field and source version. Unrelated edits elsewhere on
// the canvas can proceed. Store only hashes, never original asset addresses.
function version(nodes,locator) {
  const board = nodes.get(locator.boardId);
  const row = storyboardRows(board).find(item=>item.id===locator.rowId);
  const referenced = [row?.imageNodeId,row?.videoNodeId,...(row?.imageRefs || []).map(ref=>ref.nodeId)].filter(Boolean);
  return createHash('sha256').update(JSON.stringify([row,referenced.map(id=>resourceVersion(nodes.get(id)))])).digest('hex');
}

export function shotScope(active,canvas) {
  const query=shotEditQuery(active);
  if (!query) return;
  const scope=resolveStudioScope(canvas,query,active.selectedNodeIds || []);
  if (!scope.requested) return;
  const nodes = new Map((canvas?.nodes||[]).map(node=>[node.id,node]));
  return { fields:editableFields(query),
    rows:scope.rows.map(loc=>({...loc, snapshot:version(nodes,loc)})) };
}

export function shotInstruction(scope) {
  if (!scope.rows.length) return '没有唯一匹配的镜头。说明缺失或歧义并请用户指明分镜表，不得写入或改用邻近镜头。';
  return '本轮仅可用 canvas_script_row_update 修改以下分镜行，nodeId 指向分镜表，patches 各填 rowId 和实际改动的字段。' +
    '可写字段 ' + scope.fields.join('、') + '。不改机位等其余字段，不增删镜头。当前定位 ' +
    JSON.stringify(scope.rows.map(({boardId,rowId,number})=>({nodeId:boardId,rowId,number}))) + '。';
}

export async function checkShotWrite(active,canvasId,operation,args,read) {
  const scope=active?.shotScope;
  if (!scope) return;
  if (operation!=='canvas.script.row.update' || args.canvasId && args.canvasId !== canvasId || !args.patches?.length ||
      new Set(args.patches.map(p=>p.rowId)).size !== args.patches.length ||
      args.patches.some(p=>!scope.rows.some(r=>r.boardId===args.nodeId && r.rowId===p.rowId) ||
        Object.keys(p).some(key=>key!=='rowId' && !scope.fields.includes(key)))) {
    throw new Error('请只改用户指定分镜行的目标字段，保留其他内容。');
  }
  const current=await read();
  const next=shotScope(active,current);
  if (!next || !Number.isSafeInteger(current?.revision) || current?.id && current.id!==canvasId ||
      !scope.rows.every(locked=>next.rows.some(now=>now.rowId===locked.rowId && now.boardId===locked.boardId &&
        now.number===locked.number && now.snapshot===locked.snapshot))) {
    throw new Error('指定分镜或绑定素材发生变化。请保留画布当前版本，说明冲突并等待核对。');
  }
  return current.revision;
}
