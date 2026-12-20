import { createProjectReserves } from './request-budget.mjs';
import { addJointReview, isJointReview } from './goal-joint-review.mjs';
import { projectNotePreview } from './project-memory.mjs';
import { consultTool } from './goal-dialogue.mjs';
import { planGoalTasks } from './goal-planning.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { goalPrerequisiteTool, goalProjectMediaDefaults } from './goal-project-tool.mjs';
import { createGoalProjectWorker, runGoalProjectTask } from './goal-project-worker.mjs';
import { createGoalSummaryWorker } from './goal-project-summary.mjs';
import { goalMediaReceipts } from './goal-media-evidence.mjs';

const evidenceTools = ['canvas_get', 'canvas_nodes_get', 'media_overview', 'media_inspect'];
const researchTools = [...evidenceTools, 'skill_catalog', 'skill_get', 'skill_file', 'asset_list', 'asset_get'];

function goalTaskTools(ops, job, request, imageEnabled, author, reviewer, budget) {
  const prerequisite = goalPrerequisiteTool({ request, lease: job.lease, imageEnabled, budget, draftsUntilJoint: job.draftsUntilJoint });
  const auditResearch = Boolean(job.task.replyAs) || (job.task.requestedByTaskId && /^verify_[a-f0-9]{20}$/.test(job.task.id))
    || (job.task.kind === 'analysis' && /^(?:assist_\d+|expert_[a-f0-9]{20})$/.test(job.task.id));
  const authorToolNames = auditResearch || job.task.kind === 'image' || job.task.mediaMode === 'confirm' ? evidenceTools : researchTools;
  const build = (toolNames, model) => ops.buildTools(job.canvasId, [], { permissionMode: job.permissionMode || 'canvas' },
    { turnId: job.runId }, job.runId, {
      goalLease: job.lease, toolNames, ...(model ? { mediaModel: { api: model.api, modelId: model.id, localRuntime: model.localRuntime } } : {}),
    });
  return {
    authorTools: [...build(authorToolNames, author).map(tool => tool.name === 'skill_get' ? {
      ...tool, name: 'skill_load',
      description: '读取已安装或来源会话选定的技能正文。通过 skill_catalog 取得准确的 skillId、versionId 和 contentHash。',
    } : tool), ...(auditResearch ? [] : [prerequisite, consultTool(job, prerequisite)])],
    reviewerTools: build(evidenceTools, reviewer),
  };
}

export function createGoalProjectRuntime({ ops, readLiveCanvas, dataDir, modelDispatch, getDurable, followTurn }) {
  const imageEnabled = Boolean(process.env.CATSTV_GOAL_MOCK_IMAGE_URL && process.env.CATSTV_GOAL_MOCK_IMAGE_MODEL);
  const budgetDirectory = path.join(dataDir, 'goal-task-budgets');
  fs.mkdirSync(budgetDirectory, { recursive: true, mode: 0o700 });
  function runtime(action, body, signal) {
    const deadline = AbortSignal.timeout(8000);
    return ops.opsRequest('POST', `/assistant/runtime/goals/${action}`, body, signal ? AbortSignal.any([signal, deadline]) : deadline);
  }
  async function requestPrerequisite(body, signal) {
    for (let attempt = 0; ; attempt++) {
      try {
        return await runtime('request-prerequisite', body, signal);
      } catch (error) {
        if (attempt >= 1 || signal?.aborted || (error?.reason && !error.reason.startsWith('http_5'))) throw error;
        await delay(200, undefined, { signal });
      }
    }
  }
  let lastLog = 0;
  function report(error) {
    if (error?.reason === 'http_404' || Date.now() - lastLog < 30000) return;
    lastLog = Date.now();
    console.error('agent-host: 目标工程后台操作遇到问题', error?.reason || error?.name || 'unknown');
  }
  const summary = createGoalSummaryWorker({ runtime, getDurable, followTurn, ops, report, enabled: () => !modelDispatch.reason });
  const reserves = createProjectReserves();
  const worker = createGoalProjectWorker({
    claim: async limit => modelDispatch.reason ? [] : reserves.refresh(await runtime('claim', { limit })),
    renew: (lease, signal) => runtime('renew', lease, signal),
    async saveCheckpoint(lease, checkpoint, signal) {
      await runtime('checkpoint', { lease, checkpoint }, signal);
      reserves.checkpoint(lease, checkpoint);
    },
    async finish(lease, output, failure, signal) {
      await runtime('finish', { lease, output, failure }, signal);
      summary.wake();
    },
    async execute(job, signal, save, presence) {
      const taskEntry = { permissionMode: job.permissionMode || 'canvas', canvasId: job.canvasId, sessionId: job.sessionId, goalLease: job.lease, goalMediaReceipts: goalMediaReceipts(job),
        turn: { turnId: job.runId }, budgetDirectory, input: { requestId: job.runId }, generation: { durable: true } };
      // Refresh on each claim (including a resumed task). Author and reviewer
      // share the same bounded excerpt, never a cached copy across runs.
      if (readLiveCanvas && !job.task.mediaMode && ['text', 'markdown', 'analysis', 'script'].includes(job.task.kind)) {
        try {
          const canvas = await readLiveCanvas(taskEntry, AbortSignal.any([signal, AbortSignal.timeout(5000)]), job.runId);
          if (canvas) {
            const query = [job.task.title, job.task.instruction, job.userRequest || job.goal].join(' ');
            const memory = projectNotePreview(canvas.nodes || [], query, [], { relevantOnly: true });
            if (memory) job = { ...job, projectMemory: { revision: canvas.revision, memory } };
          }
        } catch (error) {
          signal.throwIfAborted();
          if (error?.reason === 'goal_lease_lost') throw error;
          report(error);
          job = { ...job, projectMemory: { unavailable: '未读取到最新记忆。涉及项目设定时先用 canvas_get 核实，不要假定旧设定有效。' } };
        }
      }
      const models = modelDispatch.getModels(taskEntry);
      const ref = modelDispatch.getModelRef();
      const reviewRef = taskEntry.reviewerModelRef || ref;
      const author = models.getModel(ref.provider, ref.modelId);
      const reviewer = models.getModel(reviewRef.provider, reviewRef.modelId);
      return modelDispatch.runWithBudget(taskEntry, () => reserves.run(job, taskEntry.budget.goal, () => runGoalProjectTask(job, {
        models, signal, save, presence, budget: taskEntry.budget.goal, author, reviewer,
        ...goalTaskTools(ops, job, requestPrerequisite, imageEnabled, author, reviewer, taskEntry.budget.goal),
        imageRuntime: (action, payload, requestSignal) => runtime(`image/${action}`, payload, requestSignal),
        mediaRuntime: (action, payload, requestSignal) => runtime(`media/${action}`, payload, requestSignal),
      })), 'goal');
    },
    report,
  });

  return {
    wake() { worker.wake(); summary.wake(); },
    stop() { worker.stop(); summary.stop(); },
    async publish(record) {
      const { published } = await runtime('summary/publish', {
        goalId: record.goalSummaryId, turnId: record.turnId,
        failed: !record.reply?.trim() || Boolean(record.cancelled || record.error),
      });
      return published;
    },
    projects: {
      sharedRemaining: modelDispatch.sharedRemaining,
      async start(entry, spec, signal) {
        const tasks = spec.tasks.map(task => goalProjectMediaDefaults({ ...task, deliverToCanvas: task.kind !== 'analysis' }, imageEnabled));
        const reviewers = [];
        if (tasks.some(task => task.mediaMode === 'confirm')) {
          const models = modelDispatch.getModels(entry);
          const ref = modelDispatch.getModelRef();
          for (const model of [ref, entry.reviewerModelRef || ref]) reviewers.push(models.getModel(model.provider, model.modelId));
        }
        const request = spec.userRequest || spec.goal;
        const planned = addJointReview(planGoalTasks(tasks, reviewers, request), request);
        // Count only necessary model calls, after helper expansion and gate reuse.
        // Fixed speech and already submitted proposals do not need a new prompt.
        const remaining = modelDispatch.sharedRemaining?.();
        const minimum = planned.reduce((sum, task) => {
          if (isJointReview(task)) return sum + 1;
          if (task.mediaMode === 'confirm') return sum + (task.speechText || task.mediaProposalId ? 0 : 1);
          return sum + 2;
        }, 0);
        if (Number.isFinite(remaining) && minimum > remaining) {
          throw Error(`当前计划至少需要 ${minimum} 次模型调用，剩余 ${Math.max(0, remaining)} 次，尚未启动。仅合并非必要的中间任务，保留用户要求的独立交付和验收。额度仍不够时说明缺口，停止重试。`);
        }
        const project = await ops.opsRequest('POST', `/assistant/runtime/turns/${encodeURIComponent(entry.turn.turnId)}/goals`, {
          ...spec, tasks: planned,
        }, signal, entry.turn.turnId);
        worker.wake();
        return project;
      },
      async mutate(entry, { goalId, ...spec }, signal) {
        const project = await ops.opsRequest('POST', `/assistant/runtime/goals/${encodeURIComponent(goalId)}/mutate`, spec, signal, entry.turn.turnId);
        worker.revise(project);
        worker.wake();
        summary.wake();
        return project;
      },
      ...(imageEnabled ? {
        async reviseImage(entry, spec, signal) {
          const project = await ops.opsRequest('POST', `/assistant/runtime/turns/${encodeURIComponent(entry.turn.turnId)}/goals/revise-image`, spec, signal, entry.turn.turnId);
          worker.revise(project);
          return project;
        },
      } : {}),
    },
  };
}
