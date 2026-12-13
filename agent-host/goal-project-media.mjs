import { goalResultObject, runGoalSpecialist } from './goal-specialist.mjs';
import { goalPrerequisiteInstruction, goalResumeContext } from './goal-project-tool.mjs';

const fail = goalFeedback => Object.assign(new Error('goal_media_unverified'), { goalFeedback });

export async function runGoalProjectMedia(job, { models, author, signal, budget, save = async () => {}, mediaRuntime, authorTools = [] }) {
  const { task, lease } = job;
  if (task.mediaProposalId) {
    const result = await mediaRuntime('observe', lease, signal);
    if (result.state === 'target_changed') throw fail('媒体原卡已变化，请查看原卡和生成任务。');
    if (result.state === 'failed') throw fail('生成任务未交付，请在原卡检查状态或取回已有结果。');
    if (result.state !== 'ready' || result.proposalId !== task.mediaProposalId || result.nodeId !== task.targetNodeId ||
        !result.resourceId || !result.taskId || !Number.isSafeInteger(result.canvasRevision)) {
      throw fail('原卡尚未保存与本次生成单一致的素材。');
    }
    return result;
  }
  let prompt = task.speechText || job.checkpoint?.mediaPrompt;
  if (!prompt) {
    if (!author) throw fail('缺少撰写生成提示词的模型。');
    const instruction = '只完成 deliverable 指定的这一项素材。最终答复只交付 JSON {"input":""}，把 input 替换成实际生成输入。图片和视频只写这段画面及拍摄条件，音乐只写声音特征，配音只写朗读原文。时长、尺寸、分辨率由原卡控制，提示词中不另设这些参数。不要在输入里复述派工、创建卡片、报价、确认、其他素材或交付流程。系统负责解析模型和报价。';
    const brief = {
      goal: task.title, context: job.context, upstreamRefs: job.inputs,
      resumeContext: goalResumeContext(job.checkpoint),
      deliverable: { kind: task.kind, operation: task.mediaOperation, title: task.title, instruction: task.instruction },
      acceptance: task.acceptance,
    };
    for (let attempt = 0; attempt < 2 && !prompt; attempt++) {
      const draft = await runGoalSpecialist({
        model: author, models, signal, budget, maxOutputTokens: 2600, finishAtToolLimit: true,
        tools: attempt === 0 ? authorTools : [],
        identity: [job.runId, 'media-prompt', attempt], guard: () => signal?.throwIfAborted(),
        prompt: attempt === 0 ? instruction + goalPrerequisiteInstruction : instruction,
        brief,
      });
      const answer = (draft || '').split(/<\/think\s*>/iu).at(-1);
      prompt = goalResultObject(answer, value => typeof value?.input === 'string' && Object.keys(value).length === 1, true)?.input.trim();
      if (/^(?:请)?(?:在.{0,24}(?:画布|工程)|创建.{0,30}(?:原卡|节点)|为.{0,24}(?:派工|准备生成单))/u.test(prompt || '')) prompt = '';
    }
    if (!prompt) throw fail('媒体专员未按指定格式交付可生成的内容。');
    await save({ mediaPrompt: prompt });
  }
  try {
    const result = await mediaRuntime('prepare', { lease, prompt }, signal);
    if (!result?.proposalId) throw fail('生成单没有返回可确认的记录。');
  } catch (error) {
    if (error?.reason && !error.reason.startsWith('http_5') && error.reason !== 'goal_lease_lost') throw fail(error.message);
    throw error;
  }
  // Preparing the proposal releases this lease. Only owner approval and
  // the normal provider delivery can make the task claimable again.
  throw Object.assign(new Error('goal_task_requeued'), { reason: 'goal_task_requeued' });
}
