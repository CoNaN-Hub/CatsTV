// 单轮预算与可选总预算。
//
// 之前的实现把「历史请求日志的行数」当成本次进程的已用额度，默认上限 250：
// 重启不重置、并发画布互相计数，等于产品被一个越跑越小的终身额度锁死。
// 这里改成两条互不干扰的线：
// 1. 每轮预算——在该轮自己的上下文里计数，轮结束即作废，下一轮从零开始；
// 2. 总预算——只有显式配置才启用，计数存在独立的小文件里，与请求日志无关。

function positiveInt(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? Math.floor(number) : 0;
}

/** 一轮对话的独立预算；max 为 0 表示这一层不限制。 */
export function createTurnBudget({ maxRequests = 0, maxToolSteps = 0 } = {}) {
  return {
    requests: 0,
    toolSteps: 0,
    maxRequests: positiveInt(maxRequests),
    maxToolSteps: positiveInt(maxToolSteps),
  };
}

// Background runs own separate per-run counters, but share the host limit.
export function remainingRequests(budget, { includeReserved = false } = {}) {
  const local = budget?.maxRequests > 0 ? budget.maxRequests - budget.requests : Infinity;
  const shared = includeReserved && budget?.remainingBeforeReserves || budget?.sharedRemaining;
  return Math.min(local, shared?.() ?? Infinity);
}

export function spendModelRequest(budget) {
  if (!budget) return { allowed: true };
  if (budget.maxRequests > 0 && budget.requests >= budget.maxRequests) {
    if (budget.scope === 'goal') return {
      allowed: false,
      reason: "goal_request_budget_exhausted",
      message: `这一轮的专员与质检请求达到上限（${budget.maxRequests}），请在新一轮继续未完成的任务`,
    };
    return {
      allowed: false,
      reason: "turn_request_budget_exhausted",
      message: `这一轮的模型请求达到上限（${budget.maxRequests}），已停止继续调用；下一轮会重新计数`,
    };
  }
  // Concurrent authors can pass the same earlier preflight. The caller
  // reserves lifetime budget and records dispatch synchronously after this.
  if (budget.projectDispatched && remainingRequests(budget) < (budget.reserveReview ? 2 : 1)) {
    return { allowed: false, reason: 'goal_request_budget_exhausted',
      message: '剩余调用已预留给独立审稿或其他任务，本次请求未发出。' };
  }
  budget.requests += 1;
  return { allowed: true };
}

export function spendToolStep(budget) {
  if (!budget) return { allowed: true };
  if (budget.maxToolSteps > 0 && budget.toolSteps >= budget.maxToolSteps) {
    if (budget.scope === 'goal') return {
      allowed: false,
      reason: 'goal_tool_step_budget_exhausted',
      message: `这一轮的专员与质检工具步骤达到上限（${budget.maxToolSteps}），请在新一轮继续未完成的任务`,
    };
    return {
      allowed: false,
      reason: "turn_tool_step_budget_exhausted",
      message: `这一轮的工具步骤达到上限（${budget.maxToolSteps}），已停止继续调用；下一轮会重新计数`,
    };
  }
  budget.toolSteps += 1;
  return { allowed: true };
}

/** 总预算只在 limit > 0 时启用；used 由独立计数文件提供。 */
export function createLifetimeBudget({ limit = 0, used = 0 } = {}) {
  return { limit: positiveInt(limit), used: positiveInt(used) };
}

export function lifetimeBudgetEnabled(budget) {
  return Boolean(budget && budget.limit > 0);
}

export function spendLifetimeRequest(budget) {
  if (!lifetimeBudgetEnabled(budget)) return { allowed: true };
  if (budget.used >= budget.limit) {
    return {
      allowed: false,
      reason: "request_budget_exhausted",
      message: `模型请求总预算已耗尽（${budget.limit}）；这是显式配置的总量上限`,
    };
  }
  budget.used += 1;
  return { allowed: true };
}

/** 把预算拒绝包成带机器可读 reason 的错误，宿主与后端都靠 reason 分支。 */
export function budgetError(verdict) {
  const error = new Error(verdict.message);
  error.reason = verdict.reason;
  return error;
}

// A claim describes the minimum remaining inference for its whole project.
// The shared balance already counts dispatched requests. Keep only outstanding
// work here, and hold new specialist slots before awaiting the backend.
export function createProjectReserves() {
  const projects = new Map();
  function refresh(jobs) {
    if (!jobs.length) return jobs;
    for (const job of jobs) {
      const id = job.lease.goalId;
      const project = projects.get(id) ?? { holds: new Map(), live: new Map() };
      const floors = new Map(Object.entries(job.requestFloors || {}));
      // Claims can arrive between dispatch and the next durable checkpoint.
      if (project.live.get(job.lease.taskId) !== job.lease.token) project.live.delete(job.lease.taskId);
      for (const taskId of project.live.keys()) {
        if (project.floors.has(taskId)) floors.set(taskId, project.floors.get(taskId));
      }
      project.floors = floors;
      projects.set(id, project);
      job.reserve = project;
    }
    // Jobs retain their snapshot until completion. Drop dormant projects.
    for (const [id, p] of projects) if (!p.live.size && !jobs.some(j => j.lease.goalId === id)) projects.delete(id);
    return jobs;
  }
  function checkpoint(lease, value) {
    const p = projects.get(lease.goalId);
    if (!p || !p.floors.has(lease.taskId)) return;
    if (p.live.has(lease.taskId) && p.live.get(lease.taskId) !== lease.token) return;
    if (value.receipt || value.mediaPrompt) p.floors.set(lease.taskId, 0);
    else if (value.text || value.imagePrompt) p.floors.set(lease.taskId, 1);
    else if (value.revisionDraft) p.floors.set(lease.taskId, 2);
  }
  async function run(job, budget, fn) {
    const p = job.reserve;
    if (!p || !Number.isFinite(budget?.sharedRemaining?.())) return fn();
    const remaining = budget.sharedRemaining;
    const self = job.lease.taskId;
    const current = () => p.live.has(self) && p.live.get(self) === job.lease.token;
    p.live.set(self, job.lease.token);
    budget.projectDispatched = () => {
      const pending = p.floors.get(self) ?? 0;
      p.floors.set(self, Math.max(budget.reserveReview ? 1 : 0, pending - 1));
    };
    budget.remainingBeforeReserves = remaining;
    budget.sharedRemaining = () => {
      if (!current()) return 0;
      let available = remaining();
      for (const [id, count] of p.floors) if (id !== self) available -= count;
      for (const [id, count] of p.holds) if (!p.floors.has(id)) available -= count;
      return Math.max(0, available);
    };
    budget.holdHelpers = (tasks, reviewCost = 0) => {
      const ids = tasks.map(t => t.id);
      if (ids.some(id => p.holds.has(id) || p.floors.has(id))) return;
      // A consultation consumes the current response. The requester will
      // need another draft and a review after the helper finishes.
      const previous = p.floors.get(self);
      p.floors.set(self, 2);
      // Hold the new gate with the first helper until the next backend
      // snapshot assigns the gate its own task ID and request floor.
      for (const id of ids) p.holds.set(id, id === ids[0] ? 2 + reviewCost : 2);
      return committed => {
        if (!committed) {
          if (previous === undefined) p.floors.delete(self);
          else p.floors.set(self, previous);
        }
        for (const id of ids) {
          const reserved = p.holds.get(id);
          p.holds.delete(id);
          if (committed && !p.floors.has(id)) p.floors.set(id, reserved);
        }
      };
    };
    try { return await fn(); }
    finally {
      if (current()) p.live.delete(self);
      delete budget.projectDispatched;
      delete budget.reserveReview;
      budget.sharedRemaining = remaining;
      delete budget.holdHelpers;
      delete budget.remainingBeforeReserves;
    }
  }
  return { refresh, checkpoint, run };
}
