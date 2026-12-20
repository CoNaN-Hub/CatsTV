import { setTimeout as delay } from 'node:timers/promises';
import { goalResultObject, runGoalSpecialist } from './goal-specialist.mjs';
import { goalPrerequisiteInstruction, goalResumeContext } from './goal-project-tool.mjs';

const fail = goalFeedback => Object.assign(new Error('goal_image_unverified'), { goalFeedback });
const terminalSubmit = {
  goal_image_authorization_required: '这张画布的模拟图片额度未授权、已用完或已到期。',
  goal_image_target_changed: '图片原卡已变化，请检查画布。',
  goal_image_mock_unavailable: '这张原卡没有使用已授权的本机模拟图片模型。',
};

export async function runGoalProjectImage(job, { models, author, reviewer, signal, budget, save, presence, imageRuntime, authorTools = [], reviewerTools = [] }) {
  if (!author || !reviewer?.input?.includes('image')) throw fail('缺少可读取实际图片的独立审稿模型');
  const { task, lease } = job;
  const run = (stage, model, prompt, data, image) => runGoalSpecialist({
    model, models, signal, budget, prompt, image, maxOutputTokens: 1500,
    reserveReview: stage === 'image_prompt', finishAtToolLimit: true,
    tools: stage === 'image_prompt' ? authorTools : reviewerTools,
    guard: () => signal.throwIfAborted(), identity: [job.runId, stage],
    brief: { goal: job.userRequest || job.goal, context: job.context, upstreamRefs: job.inputs, resumeContext: goalResumeContext(job.checkpoint),
      deliverable: { phase: stage, title: task.title, instruction: task.instruction, targetNodeId: task.targetNodeId, ...data }, acceptance: task.acceptance },
  });
  const drafted = job.checkpoint?.imagePrompt;
  const prompt = drafted ?? await run('image_prompt', author,
    `按这项图片任务写可直接用于生图的提示词。遵照最新改动，保留其余角色设定和原卡构图用途。只输出完整提示词。${goalPrerequisiteInstruction}`);
  if (!prompt?.trim()) throw fail('图片专员没有交付提示词');
  if (!drafted) await save({ imagePrompt: prompt });
  const deadline = Date.now() + 180_000;
  let admission = job.checkpoint?.imageAdmission;
  while (!admission && Date.now() < deadline) {
    try {
      admission = await imageRuntime('submit', { lease, prompt }, signal);
    } catch (error) {
      if (error.reason === 'goal_lease_lost') throw error;
      if (error.reason === 'goal_image_wait_previous' || !error.reason || error.reason.startsWith('http_5')) {
        await delay(750, undefined, { signal });
        continue;
      }
      throw fail(terminalSubmit[error.reason] || '图片订单无法提交，请查看原卡和模拟授权。');
    }
  }
  if (!admission) throw fail('等待模拟图片提交超时，请检查原卡上的任务。');
  if (!job.checkpoint?.imageAdmission) await save({ imagePrompt: prompt, imageAdmission: admission });
  // Once admitted, observe the same receipt. The lease signal owns cancellation.
  let unavailableSince;
  while (true) {
    let image;
    try {
      signal.throwIfAborted();
      image = await imageRuntime('observe', lease, signal);
      unavailableSince = undefined;
    } catch (error) {
      if (error.reason === 'goal_lease_lost' || signal.aborted) throw error;
      unavailableSince ??= Date.now();
      if (Date.now() - unavailableSince > 180_000) throw fail('暂时无法查询已提交的图片，请检查原卡上的任务。');
      if (error.reason && !error.reason.startsWith('http_5')) throw fail('无法读取原卡上的实际图片进行审稿。');
      await delay(750, undefined, { signal });
      continue;
    }
    if (image.state === 'target_changed') throw fail('图片原卡已变化，当前图片无法验收。');
    if (image.state === 'failed') throw fail('这次图片生成未交付，请检查原卡上的任务。');
    if (image.state === 'ready') {
      if (image.taskId !== admission.taskId || image.proposalId !== admission.proposalId || !image.data || !image.resourceId) {
        throw fail('原卡上保存的图片与本次生成单不一致。');
      }
      await presence?.('polishing');
      const result = await run('image_review', reviewer,
        '独立审查实际附图，逐项对照交付要求。只根据图中可见内容判断，不能把提示词当作验收证据。返回 JSON {"approved":true,"feedback":"图上实际看到的证据"}。',
        { prompt }, { type: 'image', data: image.data, mimeType: image.mimeType });
      const review = goalResultObject(result);
      const feedback = typeof review?.feedback === 'string' ? review.feedback.trim().slice(0, 1100) : '';
      if (review?.approved !== true || !feedback) throw fail(feedback || '独立审稿未确认实际图片符合要求。');
      return { resourceId: image.resourceId, review: { approved: true, feedback } };
    }
    await delay(600, undefined, { signal });
  }
}
