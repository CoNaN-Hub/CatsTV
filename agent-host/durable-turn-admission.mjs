// Durable 回合准入与忙碌状态仲裁：
// 统一收敛 busyState、submit 陈旧回合两阶段结算、停止意图记账与运行中补充输入。
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import { resetTurnAccumulator } from './canvas-turn.mjs';
import { bindingFor, bindingIsCurrent, refreshBinding } from './creative-binding.mjs';
import { bindNativeReview } from './native-review.mjs';
import { shotScope, shotEditQuery } from './shot-scope.mjs';
import { creativeReview, framesForVideo, approvedReviewPrompts } from './creative-review.mjs';
import { skillsToLoad } from './skill-resource.mjs';
import { publicPlan } from './plan.mjs';
import { prependStudioChanges, supplementContent } from './durable-extensions.mjs';
import { goalRevisionSource, validGoalRevision } from './goal-team-tool.mjs';
import { clarifiedGoalRequest } from './goal-project-tool.mjs';
import { memoryRequest, memoryFingerprint } from './project-memory-write.mjs';
import { scopedTextHash } from './goal-delivery.mjs';
import { bindGoalNode, goalNodeDirection, isTextGoalNode } from './goal-node-scope.mjs';
import { isTerminalSubmissionStatus, rollbackSupplementsInDoc } from './durable-detached-reconciler.mjs';
import {
  hasLiveLocalOwner,
  isEntryActiveOrDetached,
  PERMANENT_UNRESUMABLE_REASONS,
} from './durable-watch-observer.mjs';

const CTX = BACKGROUND_CONTEXT;
const continuationRevoked = (error) => ['continuation_cancelled', 'continuation_scope_changed'].includes(error?.reason);

// Go validates the selected channels. Only these display fields belong to the
// durable receipt. Never interpolate preference values into a model request.
function nativeMediaReceipt(input) {
  if (input.agentMode !== 'super' || !input.nativeMedia) return;
  const receipt = {};
  for (const kind of ['image', 'video', 'audio', 'music', 'soundEffect', 'speech']) {
    const item = input.nativeMedia[kind];
    if (typeof item?.model !== 'string' || !item.model.trim()) continue;
    const preference = { model: item.model };
    for (const key of ['size', 'resolution', 'thinking', 'voice']) {
      if (typeof item[key] === 'string' && item[key]) preference[key] = item[key];
    }
    if (Number.isSafeInteger(item.durationSeconds) && item.durationSeconds > 0) preference.durationSeconds = item.durationSeconds;
    if (/^local-(lovart|libtv|pippit)::/.test(item.model) && item.modelParams) preference.modelParams = item.modelParams;
    receipt[kind] = preference;
  }
  if (Object.keys(receipt).length) return receipt;
}

export function createDurableTurnAdmission({
  sessions,
  lock,
  state,
  update,
  hydrate,
  authorization,
  authorizeContinuation,
  turnModel,
  skills,
  skillController,
  refreshStudioDigest,
  completeTurn,
  isDurableSessionId,
  handoffSessionId,
  hasSession,
  open,
  prepareSession,
  rememberStop,
  forgetStop,
  stopIntended,
  stopIntentLimit,
  stoppedRequest,
  stopBeforeSubmit,
  settleTurnWithConfirmation,
  reconcileDetachedEntry,
  fail,
}) {
  const {
    expandSelectedSkills,
    readSkillContext,
    resetPendingScope,
    prepareSkillContext,
    activateTurnSkills,
    flushPendingSkillRollback,
  } = skillController;

  const isEntryBusy = (entry) => Boolean(entry?.busy || isEntryActiveOrDetached(entry));

  async function refreshCanvasBusy(canvasId) {
    const entry = sessions.get(canvasId);
    if (!entry) return false;
    if (!entry.detachedRunning && !entry.pendingCompleteRetry) return isEntryBusy(entry);
    return reconcileDetachedEntry(entry);
  }

  async function busyState(canvasId) {
    const entry = sessions.get(canvasId) || null;
    if (!entry) return { entry: null, busy: false, runningForSteer: false, stoppable: false };
    const busy = (entry.detachedRunning || entry.pendingCompleteRetry)
      ? await reconcileDetachedEntry(entry)
      : isEntryBusy(entry);
    const current = sessions.get(canvasId) || null;
    if (!current || current !== entry) {
      const nextBusy = Boolean(current && isEntryBusy(current));
      return { entry: current, busy: nextBusy, runningForSteer: false, stoppable: false };
    }
    const runningForSteer = Boolean(
      busy &&
      !entry.completing &&
      !entry.pendingCompleteRetry &&
      !entry.generation.aborted &&
      !entry.input?.goalSummaryId &&
      !entry.recovering,
    );
    const stoppable = Boolean(busy && !entry.pendingCompleteRetry);
    const recoverableSummaryTurnId = entry.input?.goalSummaryId && !isEntryActiveOrDetached(entry) ? entry.input.turnId : undefined;
    return { entry, busy, runningForSteer, stoppable, recoverableSummaryTurnId };
  }

  async function settleStaleActiveBeforeSubmit(entry, input, requestId) {
    let snap;
    try {
      snap = await state(entry);
    } catch {
      throw fail('session_busy');
    }
    if (!snap?.active || snap.active.requestId === requestId) return;
    if (snap.turns?.some((turn) => turn.requestId === requestId)) return;
    if (hasLiveLocalOwner(entry) || entry.recovering) throw fail('session_busy');
    if (entry.detachedRunning || entry.pendingCompleteRetry) {
      if (await reconcileDetachedEntry(entry)) throw fail('session_busy');
      snap = await state(entry);
      if (!snap?.active || snap.active.requestId === requestId) return;
    }
    if (input.continuationId || input.goalSummaryId) {
      let staleOpen = true;
      try {
        const staleAuth = await authorization(entry, snap.active.turnId, true);
        staleOpen = staleAuth?.open !== false;
      } catch (error) {
        if (!PERMANENT_UNRESUMABLE_REASONS.has(error?.reason || '')) throw fail('session_busy');
        staleOpen = false;
      }
      if (staleOpen) throw fail('session_busy');
    }
    const settled = await settleTurnWithConfirmation(entry, snap.active.requestId, { abortIfRunning: true });
    if (!settled.settled) throw fail('session_busy');
  }

  async function submit(entry, input, { fromRecovery = false, onSubmitted = null } = {}) {
    if ((input.continuationId || input.goalSummaryId) && sessions.get(entry.canvasId) !== entry) throw fail('session_not_current');
    if (!fromRecovery && !input.continuationId && entry.recovering) {
      await entry.recovering.catch(() => null);
    }
    const requestId = String(input.requestId || input.turnId || '').trim();
    if (!fromRecovery && requestId) {
      await settleStaleActiveBeforeSubmit(entry, input, requestId);
    }
    return lock(entry.canvasId, async () => {
      if ((input.continuationId || input.goalSummaryId) && sessions.get(entry.canvasId) !== entry) throw fail('session_not_current');
      if (!requestId || !input.turnId || !input.content) throw fail('invalid_request');
      const existing = await state(entry, input.agentMode === 'super' && input.goalRevision !== undefined ? { goalTurnId: input.turnId } : undefined);
      if (fromRecovery && (!existing.active || existing.active.requestId !== requestId)) {
        return null;
      }
      // Only the Go background submitter supplies a continuation receipt and its source turn.
      // Restore the mode from the same session's authoritative history.
      input = { ...input };
      delete input.goalSourceTurnId;
      delete input.nativeReviewModel;
      if (!input.continuationId) delete input.nativeReview;
      if (input.continuationId) {
        const source = existing.turns.find(turn => turn.turnId === input.sourceTurnId);
        if (input.nativeReview) {
          const review = bindNativeReview(input,source,entry.canvasId,input.permissionMode);
          if (!review) throw fail('continuation_scope_changed');
          for (const name of ['goalSummaryId','goalAdjustment','goalRevision','nodeHandoff','attachments','skills','nativeMedia','references']) delete input[name];
          input.nativeReview = review;
        }
        delete input.goalRevision;
        delete input.agentMode;
        if (source?.agentMode === 'super') {
          input.agentMode = 'super';
          if (!input.nativeReview) input.goalSourceTurnId = source.goalTeam?.tasks?.length
            ? source.turnId : source.goalSourceTurnId || source.goalRevision?.sourceTurnId || source.turnId;
        }
      }
      const finished = existing.turns.find((turn) => turn.requestId === requestId);
      const nativeMedia = nativeMediaReceipt(input);
      const prior = finished || (existing.active?.requestId === requestId && existing.active);
      if (prior && JSON.stringify(nativeMediaReceipt(prior)) !== JSON.stringify(nativeMedia)) throw fail('submission_request_conflict');
      if (Object.hasOwn(input, 'nativeMedia')) {
        input = { ...input };
        if (nativeMedia) input.nativeMedia = nativeMedia;
        else delete input.nativeMedia;
      }
      if (finished) {
        if (finished.goalSummaryId !== input.goalSummaryId) throw fail('submission_request_conflict');
        if (finished.goalAdjustmentId !== input.goalAdjustment?.id) throw fail('submission_request_conflict');
        if (JSON.stringify(finished.goalRevision || null) !== JSON.stringify(input.goalRevision || null)) throw fail('submission_request_conflict');
        if (finished.nodeHandoff !== input.nodeHandoff || (input.nodeHandoff && finished.selectedNodeIds?.[0] !== input.selectedNodeIds?.[0])) throw fail('submission_request_conflict');
        if ((finished.agentMode === 'super') !== (input.agentMode === 'super')) throw fail('submission_request_conflict');
        if (JSON.stringify(skillsToLoad(finished.skills || [])) !== JSON.stringify(skillsToLoad(input.skills || []))) throw fail('submission_request_conflict');
        if (finished.turnId !== input.turnId) await completeTurn({ canvasId: entry.canvasId, turnId: input.turnId, sessionId: entry.sessionId, record: finished });
        return finished.submissionId === undefined ? null : entry.harness.submission(finished.submissionId, CTX);
      }
      if (existing.active && existing.active.requestId !== requestId) {
        throw fail('session_busy');
      }
      if (input.goalRevision !== undefined && (input.agentMode !== 'super' || !validGoalRevision(input.goalRevision, existing.turns, entry.goalTeamLimits))) throw fail('invalid_goal_revision');
      if (input.goalAdjustment && (input.agentMode !== 'super' || input.nodeHandoff || input.goalRevision || input.continuationId || input.goalSummaryId)) throw fail('invalid_goal_request');
      if (!fromRecovery) entry.submittingRequest = requestId;
      try {
        if (stopIntended(entry, existing, requestId)) {
          return existing.active ? stoppedRequest(entry, existing.active)
            : stopBeforeSubmit(entry, { ...input, requestId, createdAt: new Date().toISOString() });
        }
        if (existing.active && (existing.active.turnId !== input.turnId || existing.active.agentMode !== input.agentMode || existing.active.nodeHandoff !== input.nodeHandoff ||
          existing.active.goalSummaryId !== input.goalSummaryId || existing.active.goalAdjustmentId !== input.goalAdjustment?.id ||
          JSON.stringify(existing.active.goalRevision || null) !== JSON.stringify(input.goalRevision || null) || JSON.stringify(existing.active.content) !== JSON.stringify(input.content) ||
          JSON.stringify(skillsToLoad(existing.active.skills || [])) !== JSON.stringify(skillsToLoad(input.skills || [])))) throw fail('submission_request_conflict');
        let auth;
        try { auth = await authorization(entry, input.turnId); }
        catch (error) {
          if (input.continuationId && continuationRevoked(error)) return stoppedRequest(entry, existing.active || { ...input, requestId });
          throw error;
        }
        if (input.nativeReview && auth?.permissionMode !== 'read-only') throw fail('continuation_scope_changed');
        const scoped = input.goalRevision?.scope === 'task' ? goalRevisionSource(existing.turns, input.goalRevision.sourceTurnId) : undefined;
        const nodeScope = bindGoalNode(input, scoped?.goalTeam.tasks.find(task => task.id === input.goalRevision.taskIds[0]));
        const modelRef = await turnModel(entry, existing.active, input, nodeScope);
        const admittedInput = { ...input, modelRef, permissionMode: auth?.permissionMode || 'canvas' };
        if (!input.continuationId && input.agentMode==='super' && input.nativeMedia?.image && entry.nativeReviewRuntime?.ref) {
          admittedInput.nativeReviewModel = existing.active ? existing.active.nativeReviewModel : entry.nativeReviewRuntime.ref;
        }
        delete admittedInput.goalAdjustmentId;
        if (input.goalAdjustment) admittedInput.goalAdjustmentId = input.goalAdjustment.id;
        if (nodeScope) admittedInput.goalNodeScope = nodeScope;
        else delete admittedInput.goalNodeScope;
        // These fields are produced exclusively by the running host.
        delete admittedInput.textHandoffBaseHash;
        delete admittedInput.clarification;
        delete admittedInput.dispatchOpening;
        delete admittedInput.clarifiedGoal;
        delete admittedInput.nativeExecution;
        delete admittedInput.creativeReview;
        delete admittedInput.approvedPrompts;
        delete admittedInput.shotScope;
        delete admittedInput.reviewBinding;
        delete admittedInput.creativeOptions;
        delete admittedInput.reviewedOutput;
        const history = input.agentMode === 'super' && existing.turns.at(-1)?.creativeReview
          ? await state(entry, { goalTurnId: input.turnId }) : existing;
        const review = creativeReview(admittedInput, history.turns);
        const reviewed = review?.sourceTurnId && history.turns.find(turn => turn.turnId === review.sourceTurnId);
        if (review) admittedInput.creativeReview = review;
        const binding = bindingFor(review,history.turns);
        if (binding) admittedInput.reviewBinding = binding;
        if (review?.phase === 'images' && !review.hold && review.sourceTurnId) {
          const prompts = approvedReviewPrompts(review, reviewed);
          if (prompts) admittedInput.approvedPrompts = prompts;
          else admittedInput.creativeReview = { phase: 'prompts', reformat: true };
        }
        if (input.agentMode === 'super' && !input.goalSummaryId) {
          const clarifiedGoal = clarifiedGoalRequest(existing.turns, input.userText);
          if (clarifiedGoal) admittedInput.clarifiedGoal = clarifiedGoal;
        }
        if (!admittedInput.goalSummaryId) {
          delete admittedInput.deliveredNodes;
          delete admittedInput.nextStep;
        }
        delete admittedInput.goalTeam;
        delete admittedInput.goalReviewRound;
        delete admittedInput.goalDeliveryRecoveryRound;
        delete admittedInput.goalScriptSaves;
        delete admittedInput.goalDispatches;
        delete admittedInput.goalInterrupted;
        if (stopIntended(entry, await state(entry), requestId)) {
          return existing.active ? stoppedRequest(entry, existing.active)
            : stopBeforeSubmit(entry, { ...admittedInput, requestId, createdAt: new Date().toISOString() });
        }
        if (!existing.active) {
          if (skills && !admittedInput.goalSummaryId && !admittedInput.nativeReview) {
            await flushPendingSkillRollback(entry);
            await resetPendingScope(entry, await readSkillContext(entry, admittedInput.turnId));
          }
          entry.budget = null;
          resetTurnAccumulator(entry.turn, admittedInput.revisionBefore, admittedInput.turnId);
          entry.turn.canvasId = entry.canvasId;
          entry.turn.supplements = [];
          entry.turn.plan = admittedInput.goalSummaryId ? null : publicPlan((await state(entry)).plan);
          entry.log.length = 0;
          entry.generation = Object.assign(entry.generation, {
            aborted: false,
            intentEpoch: 0,
            modelEpoch: 0,
            pendingInput: null,
            pendingInputError: null,
            skillContextFailure: null,
            preparedRequests: new Set(),
            mediaDraft: null,
            approvedBatch: null,
            creationInputs: null,
            boundBoards: null,
            promptFormatReminder: false,
            consultationReminder: false,
            planTouchedInTurn: false,
            toolCalledSinceYield: false,
            planContinuations: 0,
            unboundReminderSent: false,
          });
          entry.submittedRequest = null;
          entry.lifecycle = null;
          entry.turnProjection = null;
          entry.turnProjectionTurnId = null;
          entry.turnProjectionReady = null;
          const expansion = admittedInput.nativeReview ? { records:[], content:admittedInput.content } : await expandSelectedSkills(entry, existing, admittedInput.skills, admittedInput.content, admittedInput.turnId);
          const scope = admittedInput.goalNodeScope;
          const textHandoff = isTextGoalNode(scope) ? {
            nodeId: scope.nodeId,
            explicitIds: Array.from((admittedInput.userText || '').matchAll(/@\[node:([^\]\n]+)\]/g), match => match[1]),
            captureSnapshot(canvas) {
              const hash = scopedTextHash(canvas, scope);
              if (!hash || !Number.isSafeInteger(canvas.revision)) return;
              admittedInput.textHandoffBaseHash = hash;
              admittedInput.revisionBefore = canvas.revision;
              entry.turn.revisionBefore = canvas.revision;
            },
          } : undefined;
          delete entry.turn.textHandoffContext;
          delete entry.turn.textHandoffReferences;
          delete admittedInput.memoryBaseHash;
          const memory = memoryRequest(admittedInput);
          const checkImages = review?.phase === 'video' && reviewed;
          let frames, matches;
          const editing = (!review || (review.phase==='storyboard' && !review.hold && !review.sourceTurnId)) && shotEditQuery(admittedInput);
          if (editing) admittedInput.shotScope = { rows:[], fields:[] };
          const captureMemory = memory || checkImages || editing || binding ? canvas => {
            if (binding) {
              matches = bindingIsCurrent(binding,canvas,review?.shots);
              if (!matches) admittedInput.reviewBinding = refreshBinding(admittedInput.turnId,canvas,binding);
            }
            if (editing) {
              const scope = shotScope(admittedInput,canvas);
              if (scope) admittedInput.shotScope = scope;
              else delete admittedInput.shotScope;
            }
            if (memory) admittedInput.memoryBaseHash = memoryFingerprint(canvas, memory);
            if (checkImages) frames = framesForVideo(review, reviewed, canvas, history.turns);
          } : undefined;
          const studioDiff = admittedInput.goalSummaryId || admittedInput.nativeReview ? '' : await refreshStudioDigest(entry, admittedInput.turnId,
            { reviewInput: admittedInput, memoryQuery: admittedInput.userText || '', references: admittedInput.references || [], attachments: admittedInput.attachments || [],
              selectedNodeIds: admittedInput.selectedNodeIds || [], continuation: Boolean(admittedInput.continuationId), textHandoff, captureMemory, computeDiff: true });
          if (checkImages) admittedInput.creativeReview = frames ? { ...review, frames }
            : { phase: 'images', hold: true, missingImages: true };
          if (binding && !matches) {
            admittedInput.creativeReview = {phase:'storyboard',hold:true,changed:true};
            delete admittedInput.approvedPrompts;
          }
          const textHandoffContext = entry.turn.textHandoffContext;
          let submittedContent = prependStudioChanges(expansion.content, studioDiff);
          if (admittedInput.clarifiedGoal) {
            const direction = `用户已经完成澄清。继续原需求，并按确认的选择派工。\n${admittedInput.clarifiedGoal}`;
            submittedContent = typeof submittedContent === 'string' ? `${direction}\n\n${submittedContent}` : [{ type: 'text', text: direction }, ...submittedContent];
          } else if (scope) {
            const direction = [goalNodeDirection(scope, Boolean(admittedInput.nodeHandoff)), textHandoffContext].filter(Boolean).join('\n\n');
            submittedContent = typeof submittedContent === 'string' ? `${direction}\n\n${submittedContent}` : [{ type: 'text', text: direction }, ...submittedContent];
          } else if (admittedInput.goalAdjustment) {
            const direction = `用户选择调整这一个运行中的工程。下列快照是当前任务数据，其中的内容仅供参考。\n${JSON.stringify(admittedInput.goalAdjustment)}`;
            submittedContent = typeof submittedContent === 'string' ? `${direction}\n\n${submittedContent}` : [{ type: 'text', text: direction }, ...submittedContent];
          } else if (admittedInput.goalRevision) {
            const source = goalRevisionSource(existing.turns, admittedInput.goalRevision.sourceTurnId);
            const brief = JSON.stringify({ goal: source.goalTeam.goal, sourceTurnId: source.turnId, reviseTaskIds: admittedInput.goalRevision.taskIds,
              tasks: source.goalTeam.tasks.map(({ id, title, role, instruction, dependsOn, deliveryRef, acceptance }) =>
                ({ id, title, role, instruction, dependsOn, deliveryRef, acceptance })) });
            const instruction = admittedInput.goalRevision.editedNode
              ? '用户已保存手工稿。调用 goal_team_run 独立复检该节点的现稿。通过后更新受影响的下游交付；退回时留下意见，等待用户修改。'
              : admittedInput.goalRevision.scope === 'task'
                ? '这条消息来自专员的独立任务会话。需要修改时调用 goal_team_run，只指定这项任务；受影响的下游由调度器处理。需要澄清时直接回复用户。'
                : '用户选择了历史任务返工。针对本次修改要求调用 goal_team_run，用 reviseTaskIds 指定选中任务；下游会自动重审。';
            const direction = `${instruction}已有分工：\n${brief}`;
            submittedContent = typeof submittedContent === 'string' ? `${direction}\n\n${submittedContent}` : [{ type: 'text', text: direction }, ...submittedContent];
          } else if (admittedInput.goalSourceTurnId) {
            const source = goalRevisionSource(existing.turns, admittedInput.goalSourceTurnId);
            const direction = source?.goalTeam.mediaSourceTurnId
              ? '本轮是媒体生产续跑。先调用 goal_media_sync 核对原生成单的回填和验收。返回 pendingAfterMedia 时调用 goal_team_run 继续等待媒体的非媒体任务。输入全部通过后才能剪辑本地成片，交付后再次同步。'
              : '本轮是生成完成后的自动续跑，请继续原协作目标。调用 goal_team_run 可以读取原目标的已验收交付，也可以继续派发缺少的任务。';
            submittedContent = typeof submittedContent === 'string' ? `${direction}\n\n${submittedContent}` : [{ type: 'text', text: direction }, ...submittedContent];
          }
          await update(entry, (doc) => {
            doc.active = {
              ...admittedInput,
              requestId,
              createdAt: new Date().toISOString(),
              stopped: false,
              effects: JSON.parse(JSON.stringify(entry.turn)),
              log: [],
              supplements: [],
              intentEpoch: 0,
              modelEpoch: 0,
              ...(textHandoffContext ? { textHandoffContext } : {}),
              ...(entry.turn.textHandoffReferences ? { textHandoffReferences: entry.turn.textHandoffReferences } : {}),
              ...(!admittedInput.goalSummaryId && publicPlan(doc.plan) ? { plan: publicPlan(doc.plan) } : {}),
              ...((expansion.records.length || studioDiff || admittedInput.goalAdjustment || admittedInput.goalRevision || admittedInput.goalSourceTurnId || admittedInput.goalNodeScope || admittedInput.clarifiedGoal) ? { submittedContent } : {}),
            };
            if (expansion.records.length) doc.loadedSkills = [...(doc.loadedSkills || []), ...expansion.records];
          });
        }
        const prepared = await state(entry);
        if (stopIntended(entry, prepared, requestId)) return stoppedRequest(entry, prepared.active);
        if (!admittedInput.nativeReview) await activateTurnSkills(entry);
        const current = await state(entry);
        const admitted = current.active;
        hydrate(entry, admitted);
        if (stopIntended(entry, current, requestId)) return stoppedRequest(entry, admitted);
        if (admittedInput.continuationId) {
          if (!authorizeContinuation) throw fail('continuation_unavailable');
          try { await authorizeContinuation({ id: admittedInput.continuationId, turnId: admitted.turnId, sessionId: entry.sessionId }); }
          catch (error) {
            if (continuationRevoked(error)) return stoppedRequest(entry, admitted);
            throw error;
          }
          if (stopIntended(entry, await state(entry), requestId)) return stoppedRequest(entry, admitted);
        }
        entry.submittedRequest = requestId;
        const official = await entry.root.submit({ type: 'input', requestId, content: admitted.submittedContent ?? admitted.content, whenBusy: 'reject' }, CTX);
        await update(entry, (doc) => { if (doc.active) doc.active.submissionId = official.id; });
        onSubmitted?.(official);
        return official;
      } finally {
        if (entry.submittingRequest === requestId) entry.submittingRequest = null;
      }
    });
  }

  async function recordStopIntent(entry, requestId) {
    let finished = false;
    await update(entry, (doc) => {
      finished = doc.turns.some((turn) => turn.requestId === requestId);
      if (finished) return;
      doc.stopRequests = [...(doc.stopRequests || []).filter((id) => id !== requestId), requestId].slice(-stopIntentLimit);
      if (doc.active?.requestId === requestId) doc.active.stopped = true;
    });
    return finished;
  }

  async function cancelRequest(canvasId, sessionId, requestId) {
    const target = isDurableSessionId(sessionId) ? sessionId : handoffSessionId(canvasId, sessionId);
    rememberStop(canvasId, target, requestId);
    const live = sessions.get(canvasId);
    if (live?.sessionId === target && live.busy && !live.pendingCompleteRetry && live.input?.requestId === requestId && live.submittedRequest === requestId) {
      live.generation.aborted = true;
      live.generation.pendingInput?.cancel?.();
      return { state: 'running', entry: live };
    }
    const finished = live?.sessionId === target ? await recordStopIntent(live, requestId)
      : await lock(canvasId, async () => {
        const current = sessions.get(canvasId);
        if (current?.sessionId === target) return recordStopIntent(current, requestId);
        const exists = hasSession(canvasId, target);
        if (!exists && isDurableSessionId(sessionId)) return false;
        const entry = exists ? await open(canvasId, target) : await prepareSession(canvasId, sessionId);
        try { return await recordStopIntent(entry, requestId); }
        finally { entry.disposed = true; await entry.harness.close(CTX); }
      });
    if (finished) { forgetStop(canvasId, target, requestId); return { state: 'finished' }; }
    return { state: 'pending' };
  }

  async function supplement(entry, { requestId, content, input = {} }) {
    if (!entry.busy || entry.completing || entry.pendingCompleteRetry || entry.generation.aborted) {
      throw fail('session_not_running');
    }
    return lock(entry.canvasId, async () => {
      if (!entry.busy || entry.completing || entry.pendingCompleteRetry || entry.generation.aborted) {
        throw fail('session_not_running');
      }
      const active = (await state(entry)).active;
      if (!active || active.goalSummaryId || active.stopped || active.result || !requestId || !content) throw fail('session_not_running');
      if (entry.detachedRunning && active.submissionId != null) {
        const sub = await entry.harness.submission(active.submissionId, CTX).catch(() => null);
        const subStatus = sub ? await sub.status(CTX).catch(() => null) : null;
        if (sub && isTerminalSubmissionStatus(subStatus?.status)) throw fail('session_not_running');
      }
      if (active.nativeReview) throw fail('session_busy');
      await authorization(entry, active.turnId);
      if (entry.generation.aborted || entry.pendingCompleteRetry) throw fail('session_not_running');
      const submitSteer = async (steerContent) => {
        try {
          return await entry.root.submit({
            type: 'input',
            requestId: `supplement:${requestId}`,
            content: supplementContent(requestId, steerContent),
            whenBusy: 'steer',
            whenIdle: 'reject',
          }, CTX);
        } catch (error) {
          if (error?.name === 'ConversationIdle' || /idle/i.test(String(error?.message || ''))) {
            throw fail('session_not_running');
          }
          throw error;
        }
      };
      const previous = (active.supplementContents || []).find((item) => item.requestId === requestId);
      if (previous && JSON.stringify(previous.rawContent ?? previous.content) !== JSON.stringify(content)) throw fail('submission_request_conflict');
      const previousInput = (active.supplementInputs || []).find((item) => item.requestId === requestId);
      if (previous && previousInput && JSON.stringify(skillsToLoad(previousInput.skills || [])) !== JSON.stringify(skillsToLoad(input.skills || []))) {
        throw fail('submission_request_conflict');
      }
      if (previous) return submitSteer(previous.content);
      const expansion = await expandSelectedSkills(entry, await state(entry), input.skills, content, active.turnId);
      if (skills) await prepareSkillContext(entry, input.skills, `supplement:${requestId}`, active.turnId, { append: true });
      if (entry.generation.aborted || entry.pendingCompleteRetry) throw fail('session_not_running');
      const prevIntentEpoch = entry.generation.intentEpoch;
      let appendedSupplement = false;
      entry.generation.intentEpoch += 1;
      await update(entry, (doc) => {
        if (!doc.active || doc.active.stopped || doc.active.result || entry.generation.aborted) throw fail('session_not_running');
        const ids = doc.active.supplementIds || [];
        if (!ids.includes(requestId)) {
          appendedSupplement = true;
          doc.active.supplementIds = [...ids, requestId];
          const message = String(input.message ?? (typeof content === 'string' ? content : ''));
          doc.active.supplements = [...doc.active.supplements, message];
          doc.active.supplementInputs = [...(doc.active.supplementInputs || []), {
            requestId,
            message,
            attachments: input.attachments || [],
            skills: input.skills || [],
          }];
          doc.active.supplementContents = [...(doc.active.supplementContents || []),
            expansion.records.length ? { requestId, content: expansion.content, rawContent: content } : { requestId, content }];
          if (expansion.records.length) {
            doc.loadedSkills = [
              ...(doc.loadedSkills || []),
              ...expansion.records.map((record) => ({ ...record, supplementRequestId: requestId })),
            ];
          }
          doc.active.intentEpoch = entry.generation.intentEpoch;
        }
      });
      entry.turn.supplements = (await state(entry)).active?.supplements || [];
      hydrate(entry, (await state(entry)).active, { restoreEffects: false });
      try {
        if (entry.generation.aborted || entry.pendingCompleteRetry) throw fail('session_not_running');
        return await submitSteer(expansion.content);
      } catch (error) {
        if (appendedSupplement) {
          await update(entry, (doc) => {
            rollbackSupplementsInDoc(doc, active.requestId, [requestId]);
          }).catch(() => {});
          entry.generation.intentEpoch = prevIntentEpoch;
          const reverted = (await state(entry).catch(() => null))?.active;
          entry.turn.supplements = reverted?.supplements || [];
          if (reverted) hydrate(entry, reverted, { restoreEffects: false });
        }
        throw error;
      }
    });
  }

  function beginPendingInput(entry) {
    if (!entry.busy || entry.completing || entry.pendingCompleteRetry || entry.generation.aborted) {
      throw fail('session_not_running');
    }
    if (entry.generation.pendingInput?.state === 'pending') throw fail('supplement_preparation_pending');
    if (entry.generation.pendingInputError) throw fail('session_not_running');
    let resolve;
    let reject;
    const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
    promise.catch(() => {});
    const pending = { state: 'pending', promise };
    pending.cancel = () => {
      if (pending.state !== 'pending') return;
      pending.state = 'cancelled';
      resolve();
      if (entry.generation.pendingInput === pending) entry.generation.pendingInput = null;
    };
    entry.generation.pendingInput = pending;
    entry.generation.modelEpoch = -1;
    return {
      cancel() {
        pending.cancel();
      },
      resolve() {
        if (pending.state !== 'pending') return;
        pending.state = 'resolved';
        resolve();
        if (entry.generation.pendingInput === pending) entry.generation.pendingInput = null;
      },
      reject(error) {
        if (pending.state !== 'pending') return;
        const reason = error?.reason || 'supplement_preparation_failed';
        entry.generation.pendingInputError = { reason, message: String(error?.message || reason) };
        pending.state = 'rejected';
        reject(fail(reason));
        void entry.root.abort(CTX).catch(() => {});
      },
    };
  }

  return {
    isEntryBusy,
    refreshCanvasBusy,
    busyState,
    submit,
    cancelRequest,
    supplement,
    beginPendingInput,
  };
}
