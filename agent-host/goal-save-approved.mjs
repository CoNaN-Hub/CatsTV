import { saveInstructions } from './creative-intent.mjs';
import { approvedGoalTask, completeGoalScriptRows, goalTaskBindings, parseScriptGoalDraft, pendingCanvasDeliveries,
  verifyDelivery, GOAL_DELIVERY_TOOL, GOAL_SCRIPT_SAVE_TOOL } from './goal-delivery.mjs';

// Explicit version binding requires synchronous task receipts for later edits.
export function versionedDraft(input) {
  if (input?.agentMode !== 'super' || input.goalNodeScope || input.goalAdjustment || input.goalSummaryId ||
      input.creativeReview || input.continuationId || input.goalRevision?.editedNode || input.goalRevision?.scope === 'task') return false;
  const text = saveInstructions(input.userText);
  if (/(?:生成|制作)(?:图片|视频|音频|成片)|(?:只|仅)讨论|(?:等|待|确认后|点头后|通过后|批准后)[^。；\n]{0,32}(?:写回|写入|更新|保存|绑定)|(?:不要|不必|暂不|无需|禁止|先别|不[可得]|别|不能|不允许|先不|勿)[^，,。；\n]{0,12}(?:保存|写入|写回|修改|更新|绑定|关联|动.{0,3}画布)|[?？]/u.test(text)) return false;
  return input.goalRevision ? /(?:更新|修改|沿用|写回).{0,10}原节点/u.test(text)
    : /(?:保存|写入|写回).{0,10}画布.{0,10}(?:绑定|关联).{0,12}(?:稿次|审核版本|已审版本)/u.test(text);
}

export function rowChanges(task, node) {
  const rows = node.metadata.storyboard.rows;
  const next = completeGoalScriptRows(parseScriptGoalDraft(task.output));
  if (rows.length !== next.length) throw new Error('镜头数量变化，须单独处理分镜结构。');
  const current = completeGoalScriptRows(rows);
  return next.flatMap((row, i) => {
    const fields = Object.entries(row).filter(([key, value]) => JSON.stringify(current[i][key]) !== JSON.stringify(value));
    if (!fields.length) return [];
    if (!rows[i].id) throw new Error('原镜头缺少行 ID。');
    return [{ rowId: rows[i].id, ...Object.fromEntries(fields) }];
  });
}

// A failed revision may have a new draft but still point to the previous
// canvas version. Follow only this conversation branch to the bound version.
export function priorGoalDraft(turns, sourceId, task, binding) {
  const seen = new Set();
  while (sourceId && !seen.has(sourceId)) {
    seen.add(sourceId);
    const team = turns?.find(t => t.turnId === sourceId && !t.undone)?.goalTeam;
    const old = team?.tasks.find(t => t.id === task.id && t.deliveryKind === task.deliveryKind);
    if (!old || old.media) return;
    if (binding && old.deliveryRef?.nodeId !== binding.nodeId) return;
    if (old.version < task.version && approvedGoalTask(old) && (!binding ||
        (old.version === binding.revision && old.deliveryRef.revision === binding.revision))) return old;
    sourceId = team.sourceTurnId;
  }
}

export async function saveApproved({ entry, state, readCanvas, authorization, tools, signal, progress }) {
  const { turnId } = entry.turn;
  const check = async () => {
    signal?.throwIfAborted();
    await authorization(entry, turnId);
    const doc = await state(entry, { goalTurnId: turnId });
    const a = doc.active;
    if (a?.turnId !== turnId || a.agentMode !== 'super' || a.stopped || a.goalNodeScope ||
        a.goalRevision?.editedNode || a.goalTeam?.status !== 'completed' || entry.generation.aborted ||
        entry.generation.pendingInput || entry.generation.intentEpoch !== entry.generation.modelEpoch ||
        entry.generation.permissionMode === 'read-only') throw new Error('当前回合没有可批量保存的已审核稿。');
    return doc;
  };
  const invoke = async (name, key, args) => {
    const tool = tools.find(t => t.label === name);
    if (!tool) throw new Error('缺少画布交付工具');
    const reply = await tool.execute(key, args, signal, progress);
    if (reply.isError) throw new Error('保存未完成，请核对画布版本。');
    return reply;
  };
  const { active, turns } = await check();
  const team = active.goalTeam;
  const canvas = () => readCanvas(entry, signal, turnId);
  const pending = pendingCanvasDeliveries(active);
  for (const task of pending) {
    const kind = task.deliveryKind;
    const refs = goalTaskBindings(team, task);
    const key = 'approved:' + JSON.stringify([turnId, task.id, task.version]);
    const version = { taskId: task.id, revision: task.version };
    const live = (await check()).active;
    if (!pendingCanvasDeliveries(live).some(t => t.id === task.id && t.version === task.version && t.output === task.output))
      throw new Error('审核稿次已变化，请重新核对。');
    if (!refs.length && kind === 'script') {
      await invoke(GOAL_SCRIPT_SAVE_TOOL, key, version);
      continue;
    }
    const current = await canvas();
    const expectedRevision = current.revision;
    if (!Number.isSafeInteger(expectedRevision)) throw new Error('缺少画布版本。');
    let nodeId = refs[0]?.nodeId;
    if (refs.length) {
      const node = current.nodes.find(n => n.id === nodeId);
      const previous = priorGoalDraft(turns, team.sourceTurnId, task, refs[0]);
      if (refs.length !== 1 || !previous) throw new Error('无法确认原稿绑定。');
      if (!verifyDelivery(task, node, kind)) {
        if (!verifyDelivery(previous, node, kind)) throw new Error('原节点已被修改，保留现稿。');
        if (kind === 'script') {
          await invoke('canvas.script.row.update', key, { expectedRevision, nodeId, patches: rowChanges(task, node) });
        } else {
          await invoke('canvas.node.update', key, { expectedRevision, nodeId, patch: { content: task.output } });
        }
      }
    } else {
      const reply = await invoke('canvas.nodes.create', key, { expectedRevision,
        nodes: [{ type: kind, title: task.title, prompt: task.output }] });
      nodeId = JSON.parse(reply.content[0].text).result.created[0].id;
    }
    await invoke(GOAL_DELIVERY_TOOL, key + ':bind', { deliveries: [{ ...version, nodeId, kind }] });
  }
  const saved = (await check()).active.goalTeam.tasks.filter(t => t.deliveryKind).map(t => t.deliveryRef);
  return saved;
}

// Only rebase an unambiguous absolute cue. Keep the original draft and audit
// trail intact and leave durations, other branches and ambiguous edits alone.
export function reviseTiming(tasks, ids, message) {
  const seconds = text => [...new Set(Array.from(text.matchAll(/(\d+(?:\.\d+)?)\s*秒/gu), m => m[1]))];
  if (!tasks || ids.length !== 1 || !/(?:改为|改成|调整为|移到)\s*(?:全片)?第\s*\d/u.test(message)) return tasks;
  const root = tasks.find(t => t.id === ids[0]);
  if (!root || root.media) return tasks;
  const from = seconds(root.instruction);
  const to = seconds(message);
  if (from.length !== 1 || to.length !== 1 || from[0] === to[0] ||
      !seconds(root.output || '').includes(from[0])) return tasks;
  const affected = new Set(ids);
  for (let size = 0; size !== affected.size;) {
    size = affected.size;
    for (const t of tasks) if (t.dependsOn?.some(id => affected.has(id))) affected.add(t.id);
  }
  const replace = text => text.replace(/(\d+(?:\.\d+)?)\s*秒/gu, (match, n, offset) =>
    n === from[0] && !/(?:每镜|时长|持续|长达)\s*$/u.test(text.slice(0, offset)) ? to[0] + '秒' : match);
  return tasks.map(t => {
    if (!affected.has(t.id) || t.media) return t;
    const next = structuredClone(t);
    next.instruction = replace(t.instruction);
    for (const check of next.acceptance?.checks || []) check.instruction = replace(check.instruction);
    return next;
  });
}

// Only enforce an explicit, unambiguous timestamp on the requested source
// and its directly dependent sound column. Other timestamps may be durations.
export function timingIssue(active, task, output) {
  const ids = active.goalRevision?.taskIds;
  if (ids?.length !== 1 || !versionedDraft(active)) return;
  const message = active.userText;
  const target = message.match(/(?:改为|改成|调整为|移到)\s*(?:全片)?第\s*(\d+(?:\.\d+)?)\s*秒/u)?.[1];
  const times = text => Array.from(String(text ?? '').matchAll(/(\d+(?:\.\d+)?)\s*秒/gu), m => Number(m[1]));
  if (!target || new Set(times(message)).size !== 1) return;
  if (task.id === ids[0] && ['text', 'markdown'].includes(task.deliveryKind)) {
    if (!times(output).includes(Number(target))) return `正文须写明本轮指定的第 ${target} 秒。`;
    return;
  }
  if (task.deliveryKind !== 'script' || !task.dependsOn?.includes(ids[0])) return;
  const shots = [...message.matchAll(/第\s*([1-9]\d*)\s*镜(?:的)?\s*(?:声音|音效)/gu)];
  if (shots.length !== 1) return;
  const index = Number(shots[0][1]);
  const row = parseScriptGoalDraft(output)[index - 1];
  if (!times(row?.audioEffects).includes(Number(target))) {
    return `第 ${index} 镜的 audioEffects 须写明第 ${target} 秒，保留其他镜头和时长。`;
  }
}

export function stoppedRevisionIssue(team) {
  const stopped = team?.tasks?.find(t => t.status === 'failed' && t.draftRuleReworkStopped &&
    t.reviewHistory?.at(-1)?.source === 'rules');
  if (!stopped) return;
  const feedback = stopped.reviewHistory.at(-1).feedback;
  return `「${stopped.title || stopped.id}」未通过检查，已停止自动返修。${feedback?.slice(0, 260) || '请查看分镜修改要求。'}`;
}

export async function finalDeliveryIssue(active, read) {
  const team = active.goalTeam;
  if (team?.status !== 'completed' || active.permissionMode === 'read-only' || !versionedDraft(active)) return;
  const tasks = team.tasks.filter(t => t.deliveryKind);
  if (!tasks.length) return;
  try {
    const canvas = await read();
    const nodes = new Map(canvas.nodes.map(n => [n.id, n]));
    const seen = new Set();
    for (const task of tasks) {
      const refs = goalTaskBindings(team, task);
      const ref = refs[0];
      const fresh = (task.dependsOn || []).every(id => {
        const parent = team.tasks.find(t => t.id === id);
        return parent && task.dependencyVersions?.[id] === parent.version;
      });
      if (!fresh || !approvedGoalTask(task) || refs.length !== 1 || !ref.nodeId || seen.has(ref.nodeId) ||
          ref.revision !== task.version || (ref.kind && ref.kind !== task.deliveryKind) ||
          !verifyDelivery(task, nodes.get(ref.nodeId), task.deliveryKind)) {
        return `「${task.title || task.id}」的交付内容或版本与审核记录不符。已保留当前画布，请复核。`;
      }
      seen.add(ref.nodeId);
      const issue = !active.supplements?.length && timingIssue(active, task, task.output);
      if (issue) return issue;
    }
  } catch {
    return '无法核对最终画布，请检查已保存的节点后再继续。';
  }
}
