import { approvedGoalTask, goalTaskBindings, parseScriptGoalDraft, pendingCanvasDeliveries, verifyDelivery } from './goal-delivery.mjs';

export function reviewedStoryboardRequest(active) {
  return active?.agentMode === 'super' && active.permissionMode !== 'read-only' && !active.goalRevision &&
    !active.goalSourceTurnId && !active.continuationId && typeof active.userText === 'string' &&
    /结构化分镜|分镜表/u.test(active.userText) &&
    /做成|制作|创作|编写|撰写|写一|生成|先审核|先验收|做.{0,32}(交付|分镜)/u.test(active.userText);
}

export function finishedStoryboardRequest(active) {
  return reviewedStoryboardRequest(active) && active.goalTeam?.status === 'completed' &&
    active.goalTeam.tasks.length === 1 && active.goalTeam.tasks[0]?.deliveryKind === 'script' &&
    !pendingCanvasDeliveries(active).length && !/(?:再|并|接着|还要|同时)[^。；\n]{0,22}(?:生成|制作|交付|配音)|视频|音频|首帧|色彩卡|声音卡|短片/u.test(active.userText);
}

export function storyboardDispatchPrompt(active) {
  const declaration = /(?:分镜任务|任务)\s*ID\s*(?:用|为|[:：])\s*([a-zA-Z0-9][a-zA-Z0-9_-]{0,63})(?![a-zA-Z0-9_-])/giu;
  const declared = [...active.userText.matchAll(declaration)];
  const id = declared.find(match => match[0].startsWith('分镜任务'))?.[1] || (declared.length === 1 ? declared[0][1] : 'storyboard');
  return `现在调用 goal_team_run 派导演。任务字段 role="director"、deliveryKind="script"、id="${id}"。instruction 保留用户的镜数、逐镜秒数、指定镜号和固定原文。acceptance.timecodes 填总时长，acceptance.storyboard.shotDurations 填明确的逐镜秒数，acceptance.storyboard.exactDialogue 填须逐字保留的对白（{shot, text}）。requiredFields 只填每一镜都必须有的字段，例如画面 plotDescription、摄影机 camera。没有明确字数要求就省略 minChars 和 maxChars。等分镜验收并由工作台保存绑定，再派发媒体任务。`;
}

export function explicitStoryboardRules(text) {
  const result = {};
  const sequence = text.match(/(?:镜(?:头)?\s*[,，]|(?:分镜|逐镜|各镜)时长)\s*依次(?:为|是)?\s*(\d+(?:\.\d+)?(?:\s*[、，,／/]\s*\d+(?:\.\d+)?)+)\s*秒/u)?.[1];
  const durations = sequence?.split(/[、，,／/]/u).map(Number);
  if (durations?.length <= 24 && durations.every(value => value >= 1 && value <= 60)) result.shotDurations = durations;
  const digits = '一二三四五六七八九';
  const lines = [...text.matchAll(/第\s*(\d{1,2}|[一二三四五六七八九])\s*镜(?:头)?(?:的)?对白须逐字(?:为|是)\s*「([^」]+)」/gu)]
    .map(([, shot, text]) => ({ shot: digits.includes(shot) ? digits.indexOf(shot) + 1 : Number(shot), text }))
    .filter(({ shot, text }) => shot > 0 && shot <= 24 && text.trim() && [...text].length <= 1200);
  if (lines.length) result.exactDialogue = lines.slice(0, 24);
  return result;
}

export function assertReviewedStoryboardCall(operation, args) {
  if ((operation === 'canvas.script.prepare' && args?.script) || operation === 'canvas.document.commit' ||
      ['canvas.script.rows.append', 'canvas.script.row.update', 'canvas.script.row.remove'].includes(operation) ||
      (operation === 'canvas.nodes.create' && args?.nodes?.some(node => node?.type === 'script'))) {
    throw new Error('本轮结构化分镜须由导演派工并通过独立质检，工作台会将验收稿保存并绑定。');
  }
}

export function storyboardPrerequisites(tasks, { mediaNodeIds, taskId } = {}) {
  const byId = new Map(tasks.map(task => [task.id, task]));
  if (!mediaNodeIds) return tasks.filter(task => task.deliveryKind === 'script');
  const requested = new Set(mediaNodeIds);
  const pending = tasks.filter(task => task.id === taskId || requested.has(task.media?.nodeId)).flatMap(task => task.dependsOn || []);
  const visited = new Set();
  const scripts = [];
  while (pending.length) {
    const id = pending.pop();
    if (visited.has(id)) continue;
    visited.add(id);
    const task = byId.get(id);
    if (task?.deliveryKind === 'script') scripts.push(task);
    pending.push(...(task?.dependsOn || []));
  }
  return scripts;
}

export function requireBoundStoryboards(tasks, nodes, scope) {
  const scripts = storyboardPrerequisites(tasks, scope);
  if (!scripts.length && !scope?.mediaNodeIds) throw new Error('分镜尚未验收并绑定，暂不能继续媒体提案。');
  for (const task of scripts) {
    const refs = goalTaskBindings({ tasks }, task);
    if (!approvedGoalTask(task) || !refs.some(ref => ref.kind === 'script' && ref.revision === task.version &&
      verifyDelivery(task, nodes?.find(node => node.id === ref.nodeId), 'script'))) {
      throw new Error(`分镜「${task.title}」缺少与当前画布一致的已验收稿次和节点绑定，暂不能继续媒体提案。`);
    }
  }
}

export async function saveReviewedStoryboards({ active, readCanvas, record, prepare, bind }) {
  if (!reviewedStoryboardRequest(active) || !['completed', 'failed'].includes(active.goalTeam?.status)) return [];
  const saved = [];
  for (const task of pendingCanvasDeliveries(active)) {
    if (task.deliveryKind !== 'script' || goalTaskBindings(active.goalTeam, task).length) continue;
    const key = `${task.id}:${task.version}`;
    let write = active.goalStoryboardWrites?.[key];
    if (!write?.nodeId) {
      if (!write) {
        const expectedRevision = (await readCanvas())?.revision;
        if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1) throw new Error('无法读取当前画布版本，分镜验收稿未保存。');
        write = { expectedRevision };
        await record(key, write);
      }
      const nodeId = await prepare(key, { expectedRevision: write.expectedRevision,
        script: { title: task.title, rows: parseScriptGoalDraft(task.output) } });
      if (typeof nodeId !== 'string' || !nodeId) throw new Error('保存分镜后未取得画布节点回执。');
      write = { ...write, nodeId };
      await record(key, write);
    }
    const delivery = { taskId: task.id, nodeId: write.nodeId, kind: 'script', revision: task.version };
    await bind(delivery);
    saved.push(delivery);
  }
  return saved;
}
