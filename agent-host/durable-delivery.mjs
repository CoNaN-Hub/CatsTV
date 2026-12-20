import { memoryReceipt } from './project-memory-write.mjs';
import { turnChange } from './canvas-turn.mjs';
import { nativeExecutionReceipt } from './native-image-draft.mjs';
import { settleGoalTeam } from './goal-team-tool.mjs';
import { finalDeliveryIssue, stoppedRevisionIssue } from './goal-save-approved.mjs';
import { pendingCanvasDeliveries } from './goal-delivery.mjs';
import { pendingGoalProposalHandoff } from './goal-media.mjs';
import { consultationSize, consultationComplete } from './turn-tools.mjs';
import { reviewReceipt } from './creative-binding.mjs';

// Compute side-effect receipts only after the durable conversation has settled.
// One snapshot supplies every verifier that needs the current workspace.
export async function durableDelivery(entry,active,completion,readCanvas) {
  let snapshot;
  const read = () => snapshot ??= Promise.resolve().then(()=>readCanvas(entry,AbortSignal.timeout(10000),active.turnId));
  const team = active.goalTeam;
  const awaitsMedia = team?.awaitingApproval || (team?.awaitingMedia &&
    (team.mediaObserved || entry.turn.proposals.some(proposal => proposal.specialist)));
  if (active.agentMode === 'super' && !completion.cancelled && !completion.error) {
    const memory = await memoryReceipt(active, read);
    if (memory) Object.assign(completion, memory);
    const pending = pendingCanvasDeliveries(active);
    const mismatch = !pending.length && await finalDeliveryIssue(active,
      read);
    const stopped = stoppedRevisionIssue(team);
    const required = consultationSize(active);
    if (required && !consultationComplete(active,required)) {
      completion.errorReason = 'goal_team_incomplete';
      completion.reply = completion.error = '本轮未收到全部专员的独立意见，画布未改动。';
    } else if (stopped) {
      completion.errorReason = 'goal_team_incomplete';
      completion.reply = completion.error = stopped;
    } else if (mismatch) {
      completion.errorReason = 'goal_delivery_incomplete';
      completion.reply = completion.error = mismatch;
    } else if (pending.length) {
      completion.errorReason = 'goal_delivery_incomplete';
      completion.error = `以下已验收稿仍缺当前稿次的画布绑定：${pending.map(task => task.title).join('、')}。`;
      completion.reply = completion.error;
    } else if (pendingGoalProposalHandoff(active, entry.turn.proposals).length) {
      completion.errorReason = 'goal_media_proposal_incomplete';
      completion.error = '本轮没有取得目标媒体的待确认生成单回执。';
      completion.reply = completion.error;
    } else if (team && team.status !== 'completed' && !awaitsMedia) {
      completion.errorReason = 'goal_team_incomplete';
      completion.error = '本目标仍有未通过自检的任务，请查看对应专员的反馈。';
    }
  }
  if (!completion.error && !completion.cancelled && active.goalProjectId && active.dispatchOpening && !completion.reply.trim()) {
    completion.reply = active.dispatchOpening;
  }

  const change=turnChange(entry.turn);
  const binding=await reviewReceipt(active,completion,change,read);
  const execution=nativeExecutionReceipt(entry,active,completion);
  return {change,...binding,
    ...(execution ? {nativeExecution:execution, ...(active.nativeReviewModel ? {nativeReviewModel:active.nativeReviewModel} : {})} : {}),
    ...(team ? {goalTeam:settleGoalTeam(team,completion.cancelled,awaitsMedia && !completion.error)} : {})};
}
