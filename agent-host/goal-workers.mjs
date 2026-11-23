export const GOAL_WORKER_ROLES = Object.freeze({
  writer: '编剧', director: '导演', visual: '视觉设计', editor: '剪辑', sound: '声音设计', reviewer: '审片',
});

export const GOAL_TEAM_LIMITS = Object.freeze({
  minTasks: 1, maxTasks: 6, maxTotalTasks: 12, maxConcurrency: 2, goalChars: 16000, titleChars: 80,
  instructionChars: 1200, outputChars: 6000, feedbackChars: 1200, maxOutputTokens: 1200, maxAttempts: 3,
});

const failPlan = message => Object.assign(new Error(message), { reason: 'invalid_goal_team' });
const safeWorkerFailure = Symbol('safeWorkerFailure');

// Only the host's sanitized, user-facing reasons may appear in a durable progress snapshot.
export function goalWorkerError(message) {
  return Object.assign(new Error(message.slice(0, 200)), { [safeWorkerFailure]: true });
}

function requiredText(value, maxLength, name) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text || text.length > maxLength) throw failPlan(`${name}须为 1 至 ${maxLength} 个字符`);
  return text;
}

const terminalStates = new Set(['completed', 'failed', 'blocked', 'cancelled']);

function normalizeTask(item) {
  if (typeof item?.id !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(item.id)) {
    throw failPlan('任务 ID 最长 64 位，以字母或数字开头，可含下划线或短横线');
  }
  const { id, role, dependsOn = [] } = item;
  if (typeof role !== 'string' || !Object.hasOwn(GOAL_WORKER_ROLES, role)) throw failPlan(`任务 ${id} 的专员角色无效`);
  if (!Array.isArray(dependsOn) || dependsOn.length >= GOAL_TEAM_LIMITS.maxTotalTasks || new Set(dependsOn).size !== dependsOn.length) {
    throw failPlan(`任务 ${id} 的依赖须为无重复的任务 ID 列表`);
  }
  return {
    id, role, title: item.title === undefined ? GOAL_WORKER_ROLES[role] : requiredText(item.title, GOAL_TEAM_LIMITS.titleChars, '任务标题'),
    instruction: requiredText(item.instruction, GOAL_TEAM_LIMITS.instructionChars, '任务说明'), dependsOn: [...dependsOn],
  };
}

function dependencyOrder(byId) {
  const ordered = [], visiting = new Set(), visited = new Set();
  function visit(task) {
    if (visited.has(task.id)) return;
    if (visiting.has(task.id)) throw failPlan('协作计划中有循环依赖');
    visiting.add(task.id);
    for (const id of task.dependsOn) {
      const parent = byId.get(id);
      if (!parent) throw failPlan(`任务 ${task.id} 引用了不存在的依赖`);
      visit(parent);
    }
    visiting.delete(task.id);
    visited.add(task.id);
    ordered.push(task);
  }
  byId.forEach(visit);
  return ordered;
}

const hasOutput = task => typeof task?.output === 'string' && task.output.trim() && task.output.length <= GOAL_TEAM_LIMITS.outputChars;
const approved = task => task?.status === 'completed' && hasOutput(task) && task.reviewHistory?.at(-1)?.approved === true
  && task.reviewHistory.at(-1).version === task.version;

function preparePlan(input = [], previousTasks = [], reviseTaskIds = []) {
  const { maxTasks, maxTotalTasks } = GOAL_TEAM_LIMITS;
  if (!Array.isArray(input) || !Array.isArray(reviseTaskIds) || !Array.isArray(previousTasks)
      || input.length > maxTasks || reviseTaskIds.length > maxTasks || previousTasks.length > maxTotalTasks) {
    throw failPlan(`每批最多指定 ${maxTasks} 项任务，每个目标最多 ${maxTotalTasks} 项`);
  }
  const history = new Map(previousTasks.map(task => [task.id, task]));
  const byId = new Map();
  for (const task of previousTasks) {
    if (byId.has(task.id) || !terminalStates.has(task.status)) throw failPlan('上一批分工尚未结算或任务 ID 重复');
    byId.set(task.id, { ...structuredClone(task), ...normalizeTask(task) });
  }
  const requested = new Set();
  for (const item of input) {
    const task = normalizeTask(item);
    if (requested.has(task.id)) throw failPlan(`分工中存在重复的任务 ID：${task.id}`);
    byId.set(task.id, task);
    requested.add(task.id);
  }
  for (const id of reviseTaskIds) {
    if (!history.has(id)) throw failPlan('指定返工的任务不存在');
    requested.add(id);
  }
  if (!requested.size || requested.size > maxTasks || byId.size > maxTotalTasks) {
    throw failPlan(`每批须指定 1 至 ${maxTasks} 项任务，每个目标最多 ${maxTotalTasks} 项`);
  }
  const ordered = dependencyOrder(byId);
  const reasons = new Map([...requested].map(id => [id, history.has(id) ? 'requested' : 'new']));
  // Replacing a task invalidates its downstream branch. An old, unaudited
  // predecessor must go through a real review before any new handoff.
  let size;
  do {
    size = reasons.size;
    for (const task of ordered) {
      if (!reasons.has(task.id) && task.dependsOn.some(id => reasons.has(id))) reasons.set(task.id, 'dependency_changed');
    }
    for (const id of reasons.keys()) {
      for (const parentId of byId.get(id).dependsOn) {
        if (reasons.has(parentId) || approved(history.get(parentId))) continue;
        const parent = history.get(parentId);
        if (parent?.status !== 'completed' || !hasOutput(parent)) throw failPlan(`依赖任务 ${parentId} 没有可交接的成果`);
        reasons.set(parentId, 'legacy_review');
      }
    }
  } while (size !== reasons.size);

  const round = 1 + previousTasks.reduce((latest, task) => Math.max(latest, task.round ?? 1), 0);
  const work = new Map();
  for (const task of ordered) {
    if (!reasons.has(task.id)) continue;
    const prior = history.get(task.id);
    const reason = reasons.get(task.id);
    work.set(task.id, { prior, reason, attempts: 0 });
    // Never expose an obsolete delivery as current while the new version is pending.
    delete task.output;
    delete task.error;
    delete task.reworkReason;
    Object.assign(task, { round, status: 'pending', version: prior?.version ?? (prior && hasOutput(prior) ? 1 : 0),
      reviewHistory: structuredClone(prior?.reviewHistory ?? []), dependencyVersions: {} });
  }
  return { byId, ordered, work };
}

export function validateGoalTasks(tasks, previousTasks, reviseTaskIds) {
  const { byId, work } = preparePlan(tasks, previousTasks, reviseTaskIds);
  return [...byId.values()].filter(task => work.has(task.id));
}

function startTask(task, ctx, parents) {
  task.dependencyVersions = Object.fromEntries(parents.map(parent => [parent.id, parent.version]));
  const { prior, reason } = ctx;
  const sameInputs = parents.every(parent => parent.version === (prior?.dependencyVersions?.[parent.id] ?? 1));
  if (reason === 'dependency_changed' && approved(prior) && sameInputs) {
    // A legacy parent needed a review only, and its accepted text did not change.
    Object.assign(task, structuredClone(prior));
    return;
  }
  ctx.attempts = 1;
  if (ctx.suppliedDraft !== undefined) {
    task.version++;
    task.reworkReason = 'requested';
    ctx.draft = ctx.suppliedDraft;
    task.status = 'reviewing';
    return;
  }
  if (reason === 'legacy_review' && sameInputs) {
    ctx.draft = prior.output;
    task.status = 'reviewing';
    return;
  }
  task.version++;
  task.status = prior ? 'revising' : 'running';
  if (prior) {
    task.reworkReason = reason === 'requested' ? 'requested' : 'dependency_changed';
    if (hasOutput(prior)) ctx.revision = { output: prior.output, feedback: reason === 'requested'
      ? '根据本次修改要求更新上一版交付。' : '上游成果已更新，请对照本次收到的依赖版本修订。' };
  }
}

async function executeStage({ goal, task, ctx, parents, runWorker, runReviewer, signal }) {
  const { id, role, title, instruction, dependsOn, round, version, dependencyVersions } = task;
  const dependencies = parents.map(({ id, role, output }) => ({ id, role, output }));
  // Reviewer history belongs to the durable record. Each model gets only this
  // assignment and its current inputs, even after many rounds of revisions.
  const assignment = { id, role, title, instruction, dependsOn: [...dependsOn], round, version, dependencyVersions: { ...dependencyVersions } };
  const args = { goal, task: assignment, dependencies, signal, maxOutputTokens: GOAL_TEAM_LIMITS.maxOutputTokens };
  try {
    if (task.status === 'reviewing') {
      const verdict = await runReviewer({ ...args, output: ctx.draft });
      if (typeof verdict?.approved !== 'boolean' || typeof verdict.feedback !== 'string' || !verdict.feedback.trim()
          || verdict.feedback.trim().length > GOAL_TEAM_LIMITS.feedbackChars) throw goalWorkerError('独立审核未返回有效的结论和意见');
      return { id, review: { version: task.version, approved: verdict.approved, feedback: verdict.feedback.trim() } };
    }
    const draft = await runWorker({ ...args, ...(ctx.revision ? { revision: { ...ctx.revision } } : {}) });
    if (typeof draft !== 'string' || !draft.trim()) throw goalWorkerError('专员未返回交付内容');
    if (draft.trim().length > GOAL_TEAM_LIMITS.outputChars) throw goalWorkerError('专员交付内容过长，请将任务拆小后重试');
    return { id, draft: draft.trim() };
  } catch (error) {
    return { id, error: error?.[safeWorkerFailure] ? error.message : task.status === 'reviewing'
      ? '独立审核失败，当前版本未获通过' : '专员模型调用失败，请检查模型连接后重试' };
  }
}

function applyResult(task, ctx, result) {
  if (result.error !== undefined) {
    task.status = 'failed';
    task.error = result.error;
    return;
  }
  if (result.draft !== undefined) {
    ctx.draft = result.draft;
    task.status = 'reviewing';
    return;
  }
  task.reviewHistory.push(result.review);
  if (result.review.approved) {
    task.output = ctx.draft;
    task.status = 'completed';
  } else if (ctx.attempts >= GOAL_TEAM_LIMITS.maxAttempts) {
    task.status = 'failed';
    task.error = `已提交 ${ctx.attempts} 稿，独立审核仍未通过：${result.review.feedback}`;
  } else {
    ctx.revision = { output: ctx.draft, feedback: result.review.feedback };
    ctx.attempts++;
    task.version++;
    task.reworkReason = 'review_feedback';
    task.status = 'revising';
  }
}

// One scheduler serializes durable snapshots and gates both kinds of model call.
export async function runGoalTeam({ goal, tasks, previousTasks, reviseTaskIds, suppliedDrafts, runWorker, runReviewer, onProgress, signal,
  maxConcurrency = GOAL_TEAM_LIMITS.maxConcurrency }) {
  goal = requiredText(goal, GOAL_TEAM_LIMITS.goalChars, '协作目标');
  const { byId, ordered, work } = preparePlan(tasks, previousTasks, reviseTaskIds);
  for (const [id, text] of Object.entries(suppliedDrafts ?? {})) {
    if (!reviseTaskIds?.includes(id) || !work.get(id)?.prior || typeof text !== 'string' || !text.trim() || text.length > GOAL_TEAM_LIMITS.outputChars) {
      throw failPlan('已编辑的交付稿须属于指定的历史任务，并且在可审核的长度范围内');
    }
    work.get(id).suppliedDraft = text;
  }
  if (!Number.isInteger(maxConcurrency) || maxConcurrency < 1 || maxConcurrency > GOAL_TEAM_LIMITS.maxConcurrency) {
    throw failPlan(`并行数须为 1 至 ${GOAL_TEAM_LIMITS.maxConcurrency}`);
  }
  if (typeof runWorker !== 'function' || typeof runReviewer !== 'function') throw new TypeError('需要创作专员和独立审核执行器');
  const active = new Map();
  const controller = new AbortController();
  let stop;
  const cancelled = new Promise(resolve => {
    stop = () => { controller.abort(); resolve(null); };
  });
  if (signal?.aborted) stop();
  else signal?.addEventListener('abort', stop, { once: true });
  const publish = async status => {
    const snapshot = structuredClone({ goal, status, tasks: [...byId.values()] });
    await onProgress?.(snapshot);
    return snapshot;
  };
  try {
    while (!controller.signal.aborted) {
      const ready = [];
      for (const task of ordered) {
        const ctx = work.get(task.id);
        if (!ctx || terminalStates.has(task.status) || active.has(task.id)) continue;
        const parents = task.dependsOn.map(id => byId.get(id));
        if (task.status === 'pending') {
          const failed = parents.find(parent => terminalStates.has(parent.status) && !approved(parent));
          if (failed) {
            task.status = 'blocked';
            task.error = `依赖任务「${failed.title}」未通过审核`;
            continue;
          }
          if (!parents.every(approved) || active.size + ready.length >= maxConcurrency) continue;
          startTask(task, ctx, parents);
        }
        if (!terminalStates.has(task.status) && active.size + ready.length < maxConcurrency) ready.push({ task, ctx, parents });
      }
      if (!ready.length && !active.size) return await publish([...byId.values()].every(approved) ? 'completed' : 'failed');
      await publish('running');
      for (const step of ready) {
        if (controller.signal.aborted) break;
        active.set(step.task.id, executeStage({ ...step, goal, runWorker, runReviewer, signal: controller.signal }));
      }
      const result = await Promise.race([cancelled, ...active.values()]);
      if (!result || controller.signal.aborted) break;
      active.delete(result.id);
      applyResult(byId.get(result.id), work.get(result.id), result);
    }
    for (const id of work.keys()) {
      const task = byId.get(id);
      if (!terminalStates.has(task.status)) task.status = 'cancelled';
    }
    return await publish('cancelled');
  } finally {
    signal?.removeEventListener('abort', stop);
    if (active.size) controller.abort();
  }
}
