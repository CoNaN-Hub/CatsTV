import { isJointReview } from './goal-joint-review.mjs';
import { projectAcceptance } from './goal-acceptance.mjs';
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai/utils/event-stream';

const startTag = '<goal_project_summary>\n';
const endTag = '\n</goal_project_summary>';
const inlineText = value => String(value || '').replace(/[\r\n]+/gu, ' ').replace(/[\\`*_\[\]<>]/gu, '\\$&').trim();

function deliveredNodeReceipts(tasks, assessments) {
  const seen = new Set();
  const delivered = [];
  for (const task of tasks) {
    if (task.deliveryIssue || task.output?.canvasEdit) continue;
    if (assessments.has(task.id) && assessments.get(task.id).status !== 'pass') continue;
    const output = task.status === 'completed' && task.output;
    const nodeId = output?.nodeId;
    if (typeof nodeId !== 'string' || !nodeId || seen.has(nodeId)) continue;
    const example = output.rows?.[0];
    const source = output.text || example?.plotDescription || example?.camera ||
      (output.rows?.length ? `已交付 ${output.rows.length} 镜分镜` : task.title);
    const snippet = [...String(source || '').trim().replace(/\s+/gu, ' ')].slice(0, 140).join('');
    seen.add(nodeId);
    delivered.push({ nodeId, title: task.title, kind: task.kind || 'text', snippet });
  }
  return delivered;
}

function summaryNextStep(tasks, deliveredNodes, assessments) {
  if (tasks.some(task => task.deliveryIssue)) return '请先确认未交付或发生变化的卡片，画布上的修改已保留。';
  if (tasks.some(task => task.status !== 'completed')) return '可以先处理未交付的任务，已经交付的卡片可继续使用。';
  if ([...assessments.values()].some(item => item.status !== 'pass')) return '请先处理未通过或尚未核实的稿件和素材。';
  if (deliveredNodes.some(node => node.kind === 'script')) return '可以从这份分镜里挑一个镜头，继续细化画面和运镜。';
  if (deliveredNodes.length) return `可以从「${deliveredNodes[0].title}」继续细化。`;
  return undefined;
}

function summaryContent(project, deliveredNodes, assessments) {
  const snippets = new Map(deliveredNodes.map(node => [node.nodeId, node.snippet]));
  // Internal exchanges are inputs, not extra user deliveries. Keep failures
  // visible so a blocked result still explains which evidence is missing.
  const tasks = project.tasks.filter(t => !(t.status === 'completed' && t.kind === 'analysis' &&
    (isJointReview(t) || t.replyAs || /^(?:expert_[a-f0-9]{20}|assist_\d+|outcome_\d+)$/.test(t.id))))
    .map(({ id, title, dependsOn, status, failure, deliveryIssue, output }) => ({
    id, title, dependsOn, status, failure, deliveryIssue, assessment: assessments.get(id),
    ...(!deliveryIssue && status === 'completed' && output ? {
      canvasEdit: output.canvasEdit === true,
      nodeId: output.nodeId,
      text: output.nodeId ? undefined : output.text?.slice(0, 1600),
      snippet: output.nodeId ? snippets.get(output.nodeId) : undefined,
      shotCount: output.rows?.length,
      ...(output.rows?.length ? { duration: output.rows.reduce((sum, row) => sum + (row.durationSeconds || 0), 0) } : {}),
    } : {}),
  }));
  return [{
    type: 'text',
    text: `${startTag}${JSON.stringify({ tasks })}${endTag}`,
  }];
}

function formatSummary(tasks) {
  const byId = new Map(tasks.map(task => [task.id, task]));
  const delivered = [], incomplete = [], reused = [];
  for (const task of tasks) {
    const title = inlineText(task.title);
    if (task.deliveryIssue) {
      incomplete.push(`- ${title} · ${inlineText(task.deliveryIssue)}`);
    } else if (task.canvasEdit) {
      reused.push(`- ${title}`);
    } else if (task.status === 'completed' && task.assessment && task.assessment.status !== 'pass') {
      const issue = task.assessment.status === 'fail' ? '内容未通过核对 · ' + inlineText(task.assessment.evidence) : '内容尚未核实';
      incomplete.push(`- ${title}（已生成，${issue}）`);
    } else if (task.status === 'completed') {
      const shots = task.shotCount ? `，${task.shotCount} 镜${task.duration ? `，共 ${task.duration} 秒` : ''}` : '';
      const highlight = task.snippet && task.snippet !== task.title ? ` · ${inlineText(task.snippet)}` : '';
      delivered.push(`- ${title}${task.nodeId ? `（已写入画布${shots}）` : ''}${highlight}${task.text ? `\n\n${task.text}` : ''}`);
    } else {
      const dependencies = task.dependsOn?.map(id => byId.get(id)).filter(parent => parent && parent.status !== 'completed') || [];
      const blockedBy = dependencies.length ? `等待上游「${dependencies.map(parent => inlineText(parent.title)).join('、')}」完成` : '上游交付尚未完成';
      const reason = task.status === 'blocked' ? blockedBy : task.failure || (task.status === 'cancelled' ? '任务已取消' : '任务未交付');
      incomplete.push(`- ${title} · ${inlineText(reason)}`);
    }
  }
  const opening = !delivered.length && reused.length && !incomplete.length ? '沿用了画布上的修改。' : delivered.length === 0 ? '这轮有几项工作还需要处理。' : incomplete.length
    ? `这次先交付了 ${delivered.length} 项，剩下的进度也一并记在这里。`
    : `这次的 ${delivered.length} 项工作都交付了。`;
  return [opening, delivered.length && `**已交付**\n\n${delivered.join('\n')}`,
    reused.length && `**沿用的画布修改**\n\n${reused.join('\n')}`,
    incomplete.length && `**未交付或待验收**\n\n${incomplete.join('\n')}`].filter(Boolean).join('\n\n');
}

export function streamGoalSummary(model, context) {
  const content = context.messages.findLast(message => message.role === 'user')?.content;
  const blocks = typeof content === 'string' ? [content] : content?.filter(part => part.type === 'text').map(part => part.text) || [];
  const source = blocks.find(text => text.startsWith(startTag) && text.endsWith(endTag));
  if (!source) return;
  let reply;
  try { reply = formatSummary(JSON.parse(source.slice(startTag.length, -endTag.length)).tasks); } catch { /* Missing receipt leaves this turn failed. */ }
  const stream = createAssistantMessageEventStream();
  const message = { role: 'assistant', api: model.api, model: model.id, provider: model.provider, timestamp: Date.now(),
    content: reply ? [{ type: 'text', text: reply }] : [], stopReason: reply ? 'stop' : 'error',
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
  if (reply) stream.push({ type: 'done', reason: 'stop', message });
  else stream.push({ type: 'error', reason: 'error', error: { ...message, errorMessage: '目标工程回执不可用' } });
  return stream;
}

const deferred = new Set(['session_busy', 'session_not_current', 'model_not_configured', 'model_unavailable_for_resume']);
const unavailable = new Set(['session_not_found', 'goal_not_found', 'goal_source_denied']);

export function createGoalSummaryWorker({ runtime, getDurable, followTurn, ops, report, enabled, pollMs = 2500 }) {
  const running = new Set();
  const controller = new AbortController();
  let polling = false;
  let timer;
  const { signal } = controller;

  function claimReceipt(project) {
    const { id: goalId, summaryTurnId: turnId, summaryClaimedAt: claimedAt } = project;
    return { goalId, turnId, claimedAt };
  }

  async function publish(project) {
    const { canvasId, sessionId } = project;
    const outcome = claimReceipt(project);
    const { goalId, turnId } = outcome;
    const durable = getDurable();
    const requestId = `goal-summary-${turnId}`;
    try {
      const state = await durable.busyState(canvasId);
      if (state.busy && state.recoverableSummaryTurnId !== turnId) {
        outcome.deferred = true;
      } else {
        const history = await durable.history(canvasId, sessionId);
        const readReply = view => view.turns.find(turn => turn.turnId === turnId);
        let record = readReply(history);
        if (!record) {
          await runtime('summary/verify', outcome, signal);
          const entry = await durable.activateSession(canvasId, sessionId, { publishPointer: false });
          if (history.active?.turnId === turnId || state.recoverableSummaryTurnId === turnId) {
            const recovery = await durable.recoverForRead(entry);
            if (recovery.unresumableReason) throw Object.assign(new Error(recovery.unresumableReason), { reason: recovery.unresumableReason });
            record = recovery.submission ? await followTurn(entry, recovery.submission) : readReply(await durable.history(canvasId, sessionId));
          }
          if (!record) {
            const authority = await ops.opsRequest('POST', '/assistant/runtime/turns', {
              turnId, canvasId, sessionId, permissionMode: 'read-only',
            }, signal);
            let pending;
            const assessments = new Map(projectAcceptance(project.tasks).map(item => [item.id, item]));
            const deliveredNodes = deliveredNodeReceipts(project.tasks, assessments);
            const submission = authority.open === false ? null : await durable.submit(entry, {
              turnId, requestId, goalSummaryId: goalId, content: summaryContent(project, deliveredNodes, assessments), deliveredNodes,
              nextStep: summaryNextStep(project.tasks, deliveredNodes, assessments),
              userText: '目标工程自动汇总', revisionBefore: authority.revision ?? 0,
            }, { onSubmitted: current => { pending = followTurn(entry, current); } });
            if (!submission && authority.open === false) await durable.recoverForRead(entry);
            if (submission) {
              record = await (pending || followTurn(entry, submission));
            } else {
              const latest = await durable.history(canvasId, sessionId);
              record = readReply(latest);
              if (!record && latest.active?.turnId === turnId) throw Object.assign(new Error('session_busy'), { reason: 'session_busy' });
            }
          }
        }
        outcome.failed = !record?.reply?.trim() || Boolean(record.cancelled || record.error);
      }
    } catch (error) {
      if (signal.aborted || error?.reason === 'goal_summary_claim_lost') return;
      if (unavailable.has(error?.reason)) {
        outcome.failed = true;
      } else {
        outcome.deferred = true;
        if (!deferred.has(error?.reason)) report(error);
      }
    }
    if (!signal.aborted) await complete(outcome);
  }

  async function complete(outcome) {
    try { await runtime('summary/complete', outcome, signal); }
    catch (error) {
      if (!signal.aborted && error?.reason !== 'goal_summary_claim_lost') throw error;
    }
  }

  async function poll() {
    if (signal.aborted || polling) return;
    polling = true;
    try {
      const limit = 4 - running.size;
      if (limit < 1 || !enabled()) return;
      const projects = await runtime('summary/claim', { limit }, signal);
      for (const project of projects) {
        if (signal.aborted) break;
        if (running.has(project.canvasId)) {
          void complete({ ...claimReceipt(project), deferred: true }).catch(report);
          continue;
        }
        running.add(project.canvasId);
        void publish(project).catch(report).finally(() => running.delete(project.canvasId));
      }
    } catch (error) {
      if (!signal.aborted) report(error);
    } finally {
      polling = false;
      wake(pollMs);
    }
  }
  function wake(delay = 0) {
    if (signal.aborted) return;
    clearTimeout(timer);
    timer = setTimeout(() => void poll(), delay);
    timer.unref();
  }
  return { wake, stop() { controller.abort(); clearTimeout(timer); } };
}
