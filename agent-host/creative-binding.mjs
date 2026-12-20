import { createHash } from 'node:crypto';
import { proposalCandidates, selectedBoard } from './creative-artifacts.mjs';
import { storyboardRows } from './studio-focus.mjs';
import { documentText, mediaVersion } from './studio-evidence.mjs';

const fingerprint = data => createHash('sha256').update(JSON.stringify(data)).digest('hex');
const invalid = {invalid:true};

function boardState(node,nodes) {
  if (node?.type==='script') {
    const rows=storyboardRows(node);
    if (!rows.length || rows.some(row=>!row.id) || new Set(rows.map(row=>row.id)).size!==rows.length) return;
    // Adding the commissioned media links is expected. The shot content and
    // order, not the node position or the global canvas revision, are fixed.
    const content=rows.map(({imageNodeId,videoNodeId,...rest})=>Object.entries(rest).sort(([a],[b])=>a.localeCompare(b)));
    const references = new Set([...(node.metadata?.storyboard?.referenceNodeIds || []),
      ...rows.flatMap(row => (row.imageRefs || []).map(ref => ref.nodeId))]);
    const versions = [...references].map(id => {
      const source = nodes.get(id);
      return [id, source?.type, mediaVersion(source?.metadata || {})];
    });
    return {nodeId:node.id, rowIds:rows.map(r=>r.id), hash:fingerprint([content,versions]),
      ...(references.size ? {references:true} : {}),
      ...(rows.some(row => row.imageNodeId) ? {hasImages:true} : {})};
  }
  if (node?.type==='text' || node?.type==='markdown') {
    const text=documentText(node);
    if (text) return {nodeId:node.id,hash:fingerprint(text)};
  }
}

async function storyboardReceipt(active,change,read) {
  const ids=[...new Set([...(change?.createdNodeIds || []),...(change?.updatedNodeIds || []),
    ...(active.deliveredNodes || []).map(n=>n.nodeId).filter(Boolean)])];
  if (!ids.length) return;
  let canvas;
  try {canvas=await read();} catch {return invalid;}
  if (!canvas?.nodes || (change?.revisionAfter && canvas.revision!==change.revisionAfter)) return invalid;
  return captureBoards(active.turnId,canvas,ids);
}

export function refreshBinding(turnId,canvas,previous) {
  if (!previous?.boards?.length || !canvas?.nodes || previous.invalid) return invalid;
  return captureBoards(turnId,canvas,previous.boards.map(board=>board.nodeId));
}

function captureBoards(turnId,canvas,ids) {
  const nodes=new Map(canvas.nodes.map(node=>[node.id,node]));
  const boards=ids.map(id=>boardState(nodes.get(id),nodes));
  if (boards.some(b=>!b)) return invalid;
  const shotCount=boards.reduce((total,b)=>total+(b.rowIds?.length||0),0);
  return {turnId,boards,...(shotCount?{shotCount}:{})};
}

// Receipts supplement the user-visible reply. They are not transcript entries,
// provider instructions or web-controlled capabilities.
export async function reviewReceipt(active,completion,change,read) {
  if (completion.error || completion.cancelled || active.stopped || active.clarification) return {};
  if (active.nativeReview) {
    return {reviewedOutput:{sourceTurnId:active.sourceTurnId,outputs:active.nativeReview.outputs}};
  }
  const stage=active.creativeReview;
  if (stage?.changed && stage.hold && active.reviewBinding?.turnId===active.turnId)
    return {reviewBinding:active.reviewBinding};
  if (!stage || stage.hold) return {};
  if (stage.phase==='concept') return {creativeOptions:proposalCandidates(completion.reply || '',active.userText)};
  const reviewBinding=stage.phase==='storyboard' ? await storyboardReceipt(active,change,read) : active.reviewBinding;
  return reviewBinding ? {reviewBinding} : {};
}

export function bindingFor(review,turns) {
  if (!review || (review.hold && !review.awaitingImageModel) || !['prompts','images','video'].includes(review.phase)) return;
  const previous=review.sourceTurnId ? turns.find(t=>t.turnId===review.sourceTurnId) :
    turns.findLast(t=>!t.creativeReview?.hold && !t.continuationId);
  const binding=previous?.reviewBinding;
  if (!binding) return;
  const board=turns.find(t=>t.turnId===binding.turnId);
  if (!board || board.undone || board.error || board.cancelled) return invalid;
  return binding;
}

export function bindingIsCurrent(binding,canvas,shots) {
  if (!binding || binding.invalid || !binding.boards?.length || !canvas?.nodes) return false;
  const nodes=new Map(canvas.nodes.map(node=>[node.id,node]));
  if (shots) {
    const selected=selectedBoard(binding,shots);
    if (!selected) return false;
    const rows=storyboardRows(nodes.get(selected.nodeId));
    if (shots.some((n,i)=>rows[n-1]?.id!==selected.rowIds[i] || rows[n-1].imageNodeId)) return false;
  }
  return binding.boards.every(previous=>boardState(nodes.get(previous.nodeId),nodes)?.hash===previous.hash);
}

export function boardInstruction(active) {
  const binding = active.reviewBinding;
  if (!binding?.shotCount || binding.invalid || active.creativeReview?.hold) return '';
  // Row identities live on the receipt and are only required when linking
  // media. For prompt writing the readable order is the useful reference.
  if (active.creativeReview?.phase === 'prompts') {
    const boards = binding.boards.map(({nodeId, rowIds}) => ({nodeId, shots:rowIds?.length}));
    return '已核实的分镜共 ' + binding.shotCount + ' 镜。逐表按镜头顺序写，以画面、机位和时长为准。' +
      '只用镜号标注给用户的内容。下列编号仅供内部补读，不写进回复或提示词。' + JSON.stringify(boards);
  }
  const shots = active.creativeReview?.shots;
  if (shots) {
    const selected=selectedBoard(binding,shots);
    return selected ? '仅按此顺序绑定，以下为内部定位信息。' + JSON.stringify({nodeId:selected.nodeId,shots,rowIds:selected.rowIds}) : '';
  }
  const order = binding.boards.map(({nodeId, rowIds}) => ({nodeId, rowIds}));
  return '已核实的分镜共 ' + binding.shotCount + ' 镜，按表内顺序逐一对应。以下只含定位信息，内容不全时按 ID 读取。' +
    JSON.stringify(order);
}

export async function checkBoundWrite(entry,canvasId,operation,args,read) {
  const binding=entry.input?.reviewBinding;
  if (!binding) return;
  const canvas=await read();
  const shots=entry.input.creativeReview?.shots;
  if ((args.canvasId && args.canvasId!==canvasId) || (canvas?.id && canvas.id!==canvasId) ||
      !Number.isSafeInteger(canvas?.revision) || !bindingIsCurrent(binding,canvas,shots))
    throw new Error('已确认的分镜发生变化或暂时无法核对，请保留最新内容，等待用户重新确认分镜。');
  if(operation==='canvas.script.row.update') {
    const boards=shots ? [selectedBoard(binding,shots)] : binding.boards;
    const rows=boards.flatMap(b=>(b.rowIds || []).map(id=>({nodeId:b.nodeId,id})));
    const field=entry.input.creativeReview.phase==='images' ? 'imageNodeId' : 'videoNodeId';
    if (!args.patches?.length || (shots && (args.patches.length!==shots.length ||
        new Set(args.patches.map(p=>p.rowId)).size!==shots.length)) || args.patches.some(p=>{
      const row=rows[entry.turn.createdNodeIds.indexOf(p[field])];
      if (!row || args.nodeId!==row.nodeId || p.rowId!==row.id) return true;
      const live = storyboardRows(canvas.nodes.find(n => n.id === args.nodeId)).find(r => r.id === p.rowId);
      return !live || Boolean(live[field] && live[field] !== p[field]);
    })) throw new Error('只可按已确认的顺序绑定对应镜头。');
  }
  return canvas.revision;
}
