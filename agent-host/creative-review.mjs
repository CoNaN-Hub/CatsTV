import { storyboardRows } from './studio-focus.mjs';
import { promptBlocks, selectedBoard, previewBatches } from './creative-artifacts.mjs';
import { stages as phases } from './creative-intent.mjs';
export { creativeReview } from './creative-intent.mjs';

const labels = ['创意方向', '分镜', '逐镜提示词', '关键图片', '视频'];

// A set of distributed previews has a different job owner and evidence
// per batch. Reassemble by shot number only after verifying each batch.
export function framesForVideo(review,source,canvas,turns) {
  const evidence=id=>turns.findLast(turn=>turn.reviewedOutput?.sourceTurnId===id &&
    !turn.undone && !turn.cancelled && !turn.error)?.reviewedOutput.outputs;
  if (!source?.creativeReview?.shots) return approvedImages(review,source,canvas,evidence(source?.turnId));
  if (review?.phase!=='video' || source.turnId!==review.sourceTurnId) return;
  const id=source.creativeReview.sourceTurnId;
  const draft=turns.find(turn=>turn.turnId===id);
  const binding=draft?.reviewBinding;
  const batches=previewBatches(turns,id);
  if (!binding?.turnId || batches.at(-1)?.turnId!==source.turnId || batches.length>24) return;
  const nodes=new Map((canvas?.nodes || []).map(node=>[node.id,node]));
  const ordered=new Map();
  for (const batch of batches) {
    const {shots}=batch.creativeReview;
    const board=selectedBoard(binding,shots);
    const prompts=approvedReviewPrompts(batch.creativeReview,draft);
    if (!board || !prompts || batch.reviewBinding?.turnId!==binding.turnId ||
        batch.reviewBinding.boards?.[0]?.hash!==board.hash ||
        batch.nativeExecution.prompts?.length!==prompts.length ||
        prompts.some((prompt,i)=>prompt!==batch.nativeExecution.prompts[i])) return;
    const batchFrames=verifiedFrames(batch,nodes,evidence(batch.turnId),[board]);
    if (!batchFrames || batchFrames.length!==shots.length) return;
    for (const [index,n] of shots.entries()) {
      if (ordered.has(n)) return;
      ordered.set(n,batchFrames[index]);
    }
  }
  if (ordered.size!==binding.shotCount || new Set([...ordered.values()].map(f=>f.nodeId)).size!==ordered.size) return;
  return Array.from({length:ordered.size},(_,i)=>ordered.get(i+1));
}

// A conversation message about a result is not evidence that its files exist.
// Check the authoritative canvas snapshot, including *all* requested images.
export function approvedImages(review, source, canvas, verified) {
  if (review?.phase !== 'video' || !source || source.turnId !== review.sourceTurnId ||
      source.creativeReview?.phase !== 'images' || source.undone || source.error || source.cancelled || source.clarification) return;
  const nodes = new Map((canvas?.nodes || []).map(node => [node.id, node]));
  return verifiedFrames(source,nodes,verified,source.reviewBinding?.boards || []);
}

function verifiedFrames(source,nodes,verified,boards) {
  const expected = source.nativeExecution?.kind === 'image' ? source.nativeExecution.nodeIds :
    [...new Set([...(source.change?.createdNodeIds || []), ...(source.change?.updatedNodeIds || [])])]
      .filter(id => !nodes.has(id) || nodes.get(id).type === 'image');
  if (!expected?.length || new Set(expected).size !== expected.length || verified && verified.length !== expected.length) return;
  if (source.nativeExecution?.kind === 'image') {
    // A filled thumbnail alone is not evidence from the authenticated job.
    if (source.nativeReviewModel && !verified) return;
    const linked = boards.flatMap(board => {
      const rows = storyboardRows(nodes.get(board.nodeId));
      return (board.rowIds || []).map(id=>rows.find(row=>row.id===id)?.imageNodeId);
    });
    if (linked.length && (linked.length!==expected.length || linked.some((id,i)=>id!==expected[i]))) return;
  }
  const frames = [];
  for (const id of expected) {
    const node = nodes.get(id);
    const meta = node?.metadata;
    if (node?.type !== 'image' || !meta || (meta.status && meta.status !== 'success') ||
        (meta.nativeCreation && meta.nativeCreation.state !== 'completed') ||
        (meta.taskStatus && meta.taskStatus !== 'succeeded') ||
        (meta.nativeCreation?.assistantTurnId && meta.nativeCreation.assistantTurnId !== source.turnId) ||
        !(meta.storageKey || meta.resourceId || meta.assetId)) return;
    const resourceId = /^resource:([\w-]{1,80})$/u.exec(meta.storageKey || '')?.[1];
    if (resourceId && meta.resourceId && meta.resourceId !== resourceId) return;
    const expectedPrompt = source.nativeExecution?.prompts?.[frames.length];
    if (expectedPrompt && meta.prompt?.trim() !== expectedPrompt) return;
    const evidence = verified?.[frames.length];
    if (verified && (!evidence || evidence.nodeId !== id || evidence.resourceId !== resourceId ||
        evidence.jobId !== meta.nativeCreation?.id)) return;
    frames.push({ nodeId: id, ...(resourceId ? {resourceId} : {}) });
  }
  return frames;
}

export function approvedReviewPrompts(review, source) {
  if (review?.phase !== 'images' || !review.sourceTurnId || review.sourceTurnId !== source?.turnId ||
      source.creativeReview?.phase !== 'prompts' || source.cancelled || source.error || source.undone || source.clarification) return;
  const prompts = promptBlocks(source.reply,source.reviewBinding?.shotCount);
  if (!review.shots) return prompts;
  if (prompts && selectedBoard(source.reviewBinding,review.shots)) return review.shots.map(n=>prompts[n-1]);
}

export function modelSetupNotice(review) {
  if (!review?.hold || !review.awaitingImageModel || !review.shots?.length) return;
  return '已保留第 ' + review.shots.join('、') + ' 镜的提示词。本轮没有收到可用的本机图片模型，尚未提交生成。' +
    '在当前对话选好图片模型后回复「设置好了」，我会只生成这 ' + review.shots.length + ' 张。';
}

export function reviewInstruction(review) {
  if (!review) return '';
  const index = phases.indexOf(review.phase);
  if (index < 0) return '';
  const current = labels[index];
  if (review.awaitingImageModel) return modelSetupNotice(review);
  if (review.reviewAll) return '图片分批制作。请用户明确是否确认全部 ' + review.reviewAll +
    ' 张首帧并生成视频。不要将对其中一批的认可当作整片确认，也不要提交生成。';
  if (review.remaining?.length) return '仅安排过部分首帧，第 ' + review.remaining.join('、') +
    ' 镜尚未安排。请用户决定是否继续生成其余首帧，不要自动补做、重复提交或生成视频。';
  const deliver = [
    '只在对话交付可选的创意方案，标题独立成行，按 A · 方案名称、B · 方案名称依次标识。沿用用户指定的名称，说明区别，询问选择。不要提前撰写分镜或提示词。',
    '沿用已选方向，交付逐镜内容、景别和时长，等用户审核分镜。不要写提示词、绑定媒体或填写 imageGenerationPrompt 和 videoMotionPrompt。',
    '依据已确认的分镜，在对话逐镜展示完整可执行的图片提示词，每镜一段独立的 text 围栏代码块，镜号与说明放在块外。等用户确认，不要提前修改分镜或新建媒体节点。',
    '只根据已确认的提示词准备对应的图片，逐字使用上一版各 text 代码块内容，顺序和张数一致。新建图片时按镜号顺序用 canvas_nodes_create 写入，不能重新润色。已有图按要求修订。回填后等待用户审核图片。不要生成视频。',
    '只使用用户验收的图片处理视频。尚无可用图片时停下说明，不能用空节点代替。不要自行追加其他交付。',
  ][index];
  return '本轮阶段限制优先于常规制作、立项和技能指令。当前只处理「' + current + '」。' +
    (review.changed ? '原分镜已改动、撤回或暂时无法读取。说明原因，请用户核对当前分镜，禁止沿用旧确认。' :
      review.missingImages ? '图片还未全部回填或无法核实，请说明现状，等图片实际回填并经用户确认后再做视频。禁止继续制作或重复提交。' :
      review.hold ? '本轮只答复用户的疑问，或直接询问还缺哪项创作决定，禁止继续制作。阶段由系统管理，不要让用户手动切换阶段。' :
      review.shots ? '只按已确认的提示词处理第 ' + review.shots.join('、') + ' 镜，每镜一张。禁止提交其他镜头或视频。' :
      (review.reformat ? '未找到可逐镜对应的定稿，请按原文整理并展示完整提示词，供核对。' : '') + deliver) +
    (review.frames?.length ? '审核通过的图片节点依次为 ' + review.frames.map(item => item.nodeId).join('、') +
      '。有本机视频渠道时在同一次 canvas_nodes_create 内依次写入每镜视频提示词，每张图对应一个视频节点，按上述顺序。' : '') +
    '用户确认一次只进入一阶段，修改意见留在当前阶段。不要启动整片后台任务或安排后续阶段自动执行。';
}

export function guardReview(review, operation, args = {}) {
  if (!review) return;
  const { phase } = review;
  const kind = phase === 'images' ? 'image' : phase === 'video' ? 'video' : undefined;
  const blocked = () => { throw new Error('本轮只处理' + labels[phases.indexOf(phase)] + '，请等待用户确认当前成果后再进入下一阶段。'); };
  if (operation === 'plan.update' || operation === 'clarify_questions' || operation === 'skill.load') return;
  if (review.hold) blocked();
  if (operation === 'goal_delivery_bind' && phase === 'storyboard') return;
  if (operation === 'canvas.edge.create' && kind) return;
  if (operation === 'goal_media_sync' && kind) return;
  // Check the actual operation schema, including row patches, before a write.
  const rows = operation === 'canvas.script.prepare' ? args.script?.rows :
    operation === 'canvas.script.row.update' ? args.patches :
      operation === 'canvas.script.rows.append' ? args.rows : undefined;
  for (const row of rows || []) {
    if ((kind !== 'image' && (row?.imageNodeId || row?.imageGenerationPrompt)) ||
        (kind !== 'video' && (row?.videoNodeId || row?.videoMotionPrompt))) blocked();
  }
  if (operation === 'goal_team_run') {
    if (!args.tasks?.length || args.previousGoalTurnId || args.reviseTaskIds?.length) blocked();
    for (const task of args.tasks) {
      if (task.media && (!kind || task.media.kind !== kind || task.media.final)) blocked();
      if (task.role === 'layout' || task.deliveryKind && (phase !== 'storyboard' || task.deliveryKind !== 'script')) blocked();
    }
    return;
  }
  if (operation === 'canvas.nodes.create') {
    const allowed = kind ? [kind] : phase === 'storyboard' ? ['text', 'markdown', 'script'] : [];
    if (args.nodes?.some(node => !allowed.includes(node.type))) blocked();
    return;
  }
  if (operation === 'canvas.script.prepare') {
    if (phase === 'concept' || phase === 'prompts' || (args.image && kind !== 'image') ||
        ((args.video || args.combineVideo) && kind !== 'video')) blocked();
    return;
  }
  if (operation === 'canvas.generation.propose') {
    if (!kind || kind !== args.kind || args.productionNodeIds?.some(id => !args.nodeIds?.includes(id))) blocked();
    return;
  }
  if ((operation === 'canvas.script.rows.append' || operation === 'goal_delivery_save_script') && phase === 'storyboard') return;
  if (operation === 'canvas.script.row.update' && (phase === 'storyboard' || kind) &&
      (kind === 'video' || !args.videoNodeId) && (kind === 'image' || !args.imageNodeId)) return;
  // Unrecognized writes, including tools added by a future plugin, are not
  // approved just because they were absent from a deny-list.
  blocked();
}
