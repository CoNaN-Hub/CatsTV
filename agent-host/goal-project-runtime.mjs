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

function goalTaskTools(ops, job, request, imageEnabled, author, reviewer) {
  const auditResearch = job.task.requestedByTaskId && /^verify_[a-f0-9]{20}$/.test(job.task.id);
  const authorToolNames = auditResearch || job.task.kind === 'image' || job.task.mediaMode === 'confirm' ? evidenceTools : researchTools;
  const build = (toolNames, model) => ops.buildTools(job.canvasId, [], { permissionMode: job.permissionMode || 'canvas' },
    { turnId: job.runId }, job.runId, {
      goalLease: job.lease, toolNames, ...(model ? { mediaModel: { api: model.api, modelId: model.id } } : {}),
    });
  return {
    authorTools: [...build(authorToolNames, author).map(tool => tool.name === 'skill_get' ? {
      ...tool, name: 'skill_load',
      description: '读取已安装或来源会话选定的技能正文。通过 skill_catalog 取得准确的 skillId、versionId 和 contentHash。',
    } : tool), ...(auditResearch ? [] : [goalPrerequisiteTool({ request, lease: job.lease, imageEnabled })])],
    reviewerTools: build(evidenceTools, reviewer),
  };
}

export function createGoalProjectRuntime({ ops, dataDir, modelDispatch, getDurable, followTurn }) {
  const imageEnabled = Boolean(process.env.BEEFTV_GOAL_MOCK_IMAGE_URL && process.env.BEEFTV_GOAL_MOCK_IMAGE_MODEL);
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
  const worker = createGoalProjectWorker({
    claim: limit => modelDispatch.reason ? [] : runtime('claim', { limit }),
    renew: (lease, signal) => runtime('renew', lease, signal),
    saveCheckpoint: (lease, checkpoint, signal) => runtime('checkpoint', { lease, checkpoint }, signal),
    async finish(lease, output, failure, signal) {
      await runtime('finish', { lease, output, failure }, signal);
      summary.wake();
    },
    execute(job, signal, save, presence) {
      const taskEntry = { canvasId: job.canvasId, sessionId: job.sessionId, goalLease: job.lease, goalMediaReceipts: goalMediaReceipts(job),
        turn: { turnId: job.runId }, budgetDirectory, input: { requestId: job.runId }, generation: { durable: true } };
      const models = modelDispatch.getModels(taskEntry);
      const ref = modelDispatch.getModelRef();
      const reviewRef = taskEntry.reviewerModelRef || ref;
      const author = models.getModel(ref.provider, ref.modelId);
      const reviewer = models.getModel(reviewRef.provider, reviewRef.modelId);
      return modelDispatch.runWithBudget(taskEntry, () => runGoalProjectTask(job, {
        models, signal, save, presence, budget: taskEntry.budget.goal, author, reviewer,
        ...goalTaskTools(ops, job, requestPrerequisite, imageEnabled, author, reviewer),
        imageRuntime: (action, payload, requestSignal) => runtime(`image/${action}`, payload, requestSignal),
        mediaRuntime: (action, payload, requestSignal) => runtime(`media/${action}`, payload, requestSignal),
      }), 'goal');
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
      async start(entry, spec, signal) {
        const tasks = spec.tasks.map(task => goalProjectMediaDefaults({ ...task, deliverToCanvas: task.kind !== 'analysis' }, imageEnabled));
        const reviewers = [];
        if (tasks.some(task => task.mediaMode === 'confirm')) {
          const models = modelDispatch.getModels(entry);
          const ref = modelDispatch.getModelRef();
          for (const model of [ref, entry.reviewerModelRef || ref]) reviewers.push(models.getModel(model.provider, model.modelId));
        }
        const project = await ops.opsRequest('POST', `/assistant/runtime/turns/${encodeURIComponent(entry.turn.turnId)}/goals`, {
          ...spec, tasks: planGoalTasks(tasks, reviewers, spec.userRequest || spec.goal),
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
