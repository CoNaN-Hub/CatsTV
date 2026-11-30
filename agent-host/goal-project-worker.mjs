import { setTimeout as delay } from 'node:timers/promises';
import { runGoalProjectImage } from './goal-project-image.mjs';
import { runGoalSpecialist } from './goal-specialist.mjs';
import { locationEvidence, reviewTextDraft, sourceLocationChecks, sourceTextChecks, textOverallCheck, textSentences } from './goal-text-review.mjs';

async function retryGoalWrite(write, signal) {
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    try {
      return await write();
    } catch (error) {
      if (attempt >= 2 || error?.reason === 'goal_lease_lost') throw error;
      await delay(200 * (attempt + 1), undefined, { signal });
    }
  }
}

export function createGoalProjectWorker({ claim, renew, saveCheckpoint, finish, execute, report = () => {}, pollMs = 2500, maxJobs = 2 }) {
  const jobs = new Map();
  let closed = false;
  let polling = false;
  let timer;

  function wake(delay = 0) {
    if (closed) return;
    clearTimeout(timer);
    timer = setTimeout(() => void poll(), delay);
    timer.unref();
  }

  async function work(job, controller) {
    const renewTimer = setInterval(() => {
      if (controller.signal.aborted) return;
      void renew(job.lease, controller.signal).catch(error => {
        if (controller.signal.aborted) return;
        if (error?.reason === 'goal_lease_lost') controller.abort();
        else report(error);
      });
    }, 12000);
    renewTimer.unref();
    try {
      const { signal } = controller;
      let checkpointError;
      const save = async checkpoint => {
        if (!saveCheckpoint) return;
        try {
          await retryGoalWrite(() => saveCheckpoint(job.lease, checkpoint, signal), signal);
        } catch (error) {
          checkpointError = error;
          throw error;
        }
      };
      let receipt = job.checkpoint?.receipt;
      if (!receipt) {
        try {
          const output = await execute(job, signal, save);
          if (!output || typeof output !== 'object') throw new Error('goal_invalid_output');
          receipt = { output };
        } catch (error) {
          if (signal.aborted || error?.reason === 'goal_lease_lost') return;
          if (checkpointError) throw checkpointError;
          report(error);
          receipt = { failure: error?.goalFeedback || '子 Agent 未能完成交付' };
        }
        await save({ receipt });
      }
      await retryGoalWrite(() => finish(job.lease, receipt.output, receipt.failure, signal), signal);
    } catch (error) {
      if (!controller.signal.aborted && error?.reason !== 'goal_lease_lost') report(error);
    } finally {
      clearInterval(renewTimer);
      jobs.delete(controller);
      wake();
    }
  }

  async function poll() {
    if (closed || polling || jobs.size >= maxJobs) return;
    polling = true;
    try {
      const ready = await claim(maxJobs - jobs.size);
      if (closed) return;
      for (const task of ready) {
        const controller = new AbortController();
        jobs.set(controller, task.lease);
        void work(task, controller);
      }
    } catch (error) {
      if (!closed) report(error);
    } finally {
      polling = false;
      if (jobs.size < maxJobs) wake(pollMs);
    }
  }

  return { wake, revise(project) {
    for (const [controller, lease] of jobs) {
      if (lease.goalId === project.id && project.tasks.some(task => task.id === lease.taskId && task.revision > lease.revision)) controller.abort();
    }
    wake();
  }, stop() {
    closed = true;
    clearTimeout(timer);
    for (const controller of jobs.keys()) controller.abort();
  } };
}

const failure = goalFeedback => Object.assign(new Error('goal_task_unverified'), { goalFeedback });

export async function runGoalProjectTask(job, options) {
  if (job.task.kind === 'image') return runGoalProjectImage(job, options);
  const { models, author, reviewer, signal, budget, save = async () => {} } = options;
  const { task } = job;
  if (!['text', 'markdown', 'analysis'].includes(task.kind)) throw failure('该媒体任务还没有接入后台执行');
  if (!author || !reviewer) throw failure('没有可用的创作或独立审稿模型');
  const facts = sourceLocationChecks(task.instruction);
  const sourceChecks = sourceTextChecks(task.instruction);
  const sentenceCount = task.acceptance?.sentenceCount;
  const checks = [textOverallCheck, ...sourceChecks.checks, ...facts];
  if (sentenceCount) checks.push({ id: 'sentence-count', required: true, sentenceCount, instruction: `全文恰好 ${sentenceCount} 句，引用完整正文。` });
  const guide = Array.isArray(task.acceptance?.checks) ? task.acceptance.checks : [];
  checks.push(...guide.slice(0, 8).map((instruction, index) => ({ id: `criterion-${index + 1}`, required: true, instruction })));
  const run = (mode, model, prompt, deliverable, acceptance, draftNumber) => runGoalSpecialist({
    model, models, prompt, brief: {
      goal: job.userRequest || job.goal,
      context: [job.context, JSON.stringify(job.inputs)].filter(Boolean).join('\n'),
      deliverable: { title: task.title, instruction: task.instruction, ...deliverable },
      acceptance,
    },
    tools: [], budget, maxOutputTokens: mode === 'author' ? 3000 : 2000, signal,
    guard: () => signal?.throwIfAborted(), identity: [job.runId, mode, draftNumber],
  });
  let revisionDraft = job.checkpoint?.revisionDraft;
  async function revise(version, text, feedback) {
    revisionDraft = { output: text, feedback };
    await save({ version: version + 1, revisionDraft });
  }
  const checkpointVersion = job.checkpoint?.version ?? 1;
  for (let version = checkpointVersion; version <= 3; version++) {
    const savedDraft = version === checkpointVersion ? job.checkpoint?.text : undefined;
    const text = savedDraft ?? await run('author', author,
      '你是本任务的创作子 Agent。按任务要求、参考资料及独立检查项完成当前交付。只输出正文。若在返工，只修正被指出的内容。',
      { phase: 'work', revisionDraft }, checks, version);
    const countWrong = sentenceCount && textSentences(text) !== sentenceCount;
    const factWrong = facts.some(fact => !locationEvidence(fact, text));
    const missingPhrase = sourceChecks.quoted && !text.includes(sourceChecks.quoted);
    const tooLong = sourceChecks.limit && [...text.trim()].length > sourceChecks.limit;
    if (!text.trim() || countWrong || factWrong || missingPhrase || tooLong) {
      const mistakes = [];
      if (countWrong) mistakes.push(`正文必须有 ${sentenceCount} 句。`);
      if (factWrong) mistakes.push('逐项核对物品和地点。');
      if (missingPhrase) mistakes.push(`正文必须逐字包含「${sourceChecks.quoted}」。`);
      if (tooLong) mistakes.push(`正文不能超过 ${sourceChecks.limit} 个字。`);
      await revise(version, text, mistakes.join('') || '补齐正文。');
      continue;
    }
    if (savedDraft === undefined) await save({ version, text });
    const review = await reviewTextDraft({
      checklist: checks, output: text, facts, feedbackLimit: 1100,
      ask: (prompt, acceptance) => run('review', reviewer, prompt, { phase: 'review', draft: text }, acceptance, version),
    });
    if (review.approved) return { text, review: { ...review, draftNumber: version, sameModel: reviewer.id === author.id } };
    if (review.pause) throw failure(review.feedback || '独立审稿仍有必验项未核实');
    await revise(version, text, review.feedback);
  }
  throw failure(revisionDraft?.feedback || '正文未通过独立审稿');
}
