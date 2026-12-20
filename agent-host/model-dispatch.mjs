import fs from 'node:fs';
import path from 'node:path';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { createModels } from '@earendil-works/pi-ai/models';
import { isGoogleOpenAIBase, parseHostBaseUrlEnv, providerRegistration, providerUnavailableReason, resolveHostModelRequestUrl } from './canvas-turn.mjs';
import { createDurableTurnBudget } from './durable-turn-budget.mjs';
import { createDurableRequestBudget } from './durable-request-budget.mjs';
import { budgetError, spendModelRequest } from './request-budget.mjs';
import { adaptMediaRequest, needsVegaMediaCompletion, trustedMediaSources } from './media-content.mjs';
import { loadGoalMediaEvidence } from './goal-media-evidence.mjs';
import { fetchVegaMediaCompletion } from './vega-media-completion.mjs';
import { nativeSourceKey } from './native-history.mjs';
import { fetchModelWithProgressIdle } from './model-stream-idle.mjs';
import { retryGeminiOverload } from './gemini-overload.mjs';
import { createDispatchDiagnostics } from './dispatch-diagnostics.mjs';
import { resolveGoalTeamLimits } from './goal-workers.mjs';
import { GOAL_SPECIALIST_TOOL_STEPS } from './goal-specialist.mjs';
import { dispatchLocalModel } from './local-model.mjs';
import { localModelCapabilities } from './local-model-protocol.mjs';
import { reportProgress } from './turn-progress.mjs';

const PROVIDER_ID = 'catstv';

function completeToolCall(call) {
  if (!call.id || !call.name) return false;
  try {
    const args = JSON.parse(call.arguments);
    return args && typeof args === 'object' && !Array.isArray(args);
  } catch {
    return false;
  }
}

// Preserve the provider's signature with the corresponding durable tool call.
function replayGeminiSignatures(payload, context, model) {
  const signatures = new Map();
  for (const message of context.messages) {
    if (message.role !== 'assistant' || message.model !== model.id || message.provider !== model.provider) continue;
    for (const part of message.content) {
      if (part.type === 'toolCall' && typeof part.thoughtSignature === 'string' && part.thoughtSignature) {
        signatures.set(part.id, part.thoughtSignature);
      }
    }
  }
  for (const message of payload?.messages || []) {
    if (message.role !== 'assistant') continue;
    for (const tool of message.tool_calls || []) {
      const signature = signatures.get(tool.id);
      if (signature) tool.extra_content = { ...tool.extra_content,
        google: { ...tool.extra_content?.google, thought_signature: signature } };
    }
  }
  return payload;
}

// Gemini may label a streamed function response as an ordinary stop.
// Only complete, named calls advance to the SDK's normal tool validation.
function streamGeminiToolCalls(provider, fn, selected, context, options = {}) {
  const calls = new Map();
  const source = fn.call(provider, selected, context, {
    ...options,
    async onPayload(payload, model) {
      const body = (await options.onPayload?.(payload, model)) ?? payload;
      return replayGeminiSignatures(body, context, selected);
    },
    async onProviderStreamEvent(chunk, model) {
      await options.onProviderStreamEvent?.(chunk, model);
      const choice = chunk?.choices?.[0];
      if (!choice) return;
      for (const tool of choice.delta?.tool_calls || []) {
        const key = tool.index ?? 0;
        const previous = calls.get(key);
        calls.set(key, {
          id: tool.id || previous?.id,
          name: tool.function?.name || previous?.name,
          arguments: (previous?.arguments || '') + (tool.function?.arguments || ''),
          signature: tool.extra_content?.google?.thought_signature || previous?.signature,
        });
      }
      if (choice.finish_reason === 'stop' && calls.size && [...calls.values()].every(completeToolCall)) {
        choice.finish_reason = 'tool_calls';
      }
    },
  });
  const attachSignatures = message => {
    const signatures = new Map([...calls.values()].filter(call => typeof call.signature === 'string' && call.signature)
      .map(call => [call.id, call.signature]));
    for (const part of message.content) {
      if (part.type === 'toolCall' && signatures.has(part.id)) part.thoughtSignature = signatures.get(part.id);
    }
    return message;
  };
  return {
    async *[Symbol.asyncIterator]() {
      for await (const event of source) {
        if (event.type === 'done') attachSignatures(event.message);
        yield event;
      }
    },
    async result() { return attachSignatures(await source.result()); },
  };
}

export function createModelDispatch({ dataDir, runId, modelId, api, ops, nativePartStore, turnBudgetContext }) {
  const env = process.env;
  const { baseUrl, isRaw } = parseHostBaseUrlEnv(env.CATSTV_AGENT_BASE_URL || '');
  const apiKey = env.CATSTV_AGENT_API_KEY || '';
  const localRuntime = env.CATSTV_AGENT_LOCAL_RUNTIME || '';
  const localProfile = localModelCapabilities(localRuntime);
  const localThinking = env.CATSTV_AGENT_LOCAL_THINKING || '';
  const reviewerModelId = (env.CATSTV_AGENT_GOAL_REVIEWER_MODEL || '').trim();
  // The SDK includes thinking tokens in the model's output ceiling.
  const maxTokens = Number(env.CATSTV_AGENT_MAX_TOKENS || 16384);
  const contextWindow = Number(env.CATSTV_AGENT_CONTEXT_WINDOW || 200000);
  const maxRequests = Number(env.CATSTV_AGENT_MAX_REQUESTS_PER_TURN || 40);
  const maxToolSteps = Number(env.CATSTV_AGENT_MAX_TOOL_STEPS_PER_TURN || 40);
  const goalLimits = resolveGoalTeamLimits({
    maxTasks: env.CATSTV_AGENT_GOAL_MAX_TASKS,
    maxTotalTasks: env.CATSTV_AGENT_GOAL_MAX_TOTAL_TASKS,
    maxConcurrency: env.CATSTV_AGENT_GOAL_MAX_CONCURRENCY,
    maxAttempts: env.CATSTV_AGENT_GOAL_MAX_ATTEMPTS,
    maxOutputTokens: env.CATSTV_AGENT_GOAL_MAX_TOKENS,
  });
  const goalRequestOverride = Number(env.CATSTV_AGENT_GOAL_MAX_REQUESTS_PER_TURN);
  const maxGoalRequests = limits => Number.isSafeInteger(goalRequestOverride) && goalRequestOverride > 0
    ? goalRequestOverride : limits.maxTotalTasks * limits.maxAttempts * 3;
  const maxGoalToolSteps = limits => limits.maxTotalTasks * limits.maxAttempts * GOAL_SPECIALIST_TOOL_STEPS;
  const agentDir = path.join(dataDir, 'pi-agent');
  fs.mkdirSync(agentDir, { recursive: true });
  const diagnostics = createDispatchDiagnostics(path.join(dataDir, 'agent-requests.jsonl'), runId);
  const lifetimeBudget = createDurableRequestBudget({ limit: Number(env.CATSTV_AGENT_TOTAL_REQUEST_BUDGET || 0),
    file: path.join(dataDir, 'agent-request-budget.json') });
  const baseOrigin = baseUrl ? new URL(baseUrl).origin : '';
  const realFetch = globalThis.fetch;
  let reason = '';
  let model;
  let runtime;
  const evalRemaining = Number(env.CATSTV_AGENT_EVAL_REMAINING || Infinity);
  let dispatched = 0;
  const sharedRemaining = () => Math.min(Number.isSafeInteger(evalRemaining) ? evalRemaining - dispatched : Infinity,
    lifetimeBudget.limit > 0 ? lifetimeBudget.limit - lifetimeBudget.used : Infinity);

  let lastOutbound = null;

  async function initialize() {
    reason = providerUnavailableReason({ modelId, baseUrl, apiKey, api });
    if (reason) return;
    try {
      runtime = await ModelRuntime.create({ authPath: path.join(agentDir, 'auth.json'), modelsPath: null, refreshOnCreate: false });
      const registration = providerRegistration({ api, baseUrl, modelId, maxTokens, contextWindow });
      if (reviewerModelId && reviewerModelId !== modelId) {
        registration.models.push(...providerRegistration({ api, baseUrl, modelId: reviewerModelId, maxTokens, contextWindow }).models);
      }
      if (localProfile) {
        for (const registered of registration.models) {
          registered.localRuntime = localRuntime;
          registered.input = localProfile.images ? ['text', 'image'] : ['text'];
        }
      }
      runtime.registerProvider(PROVIDER_ID, registration);
      model = runtime.getModel(PROVIDER_ID, modelId);
      reason = model ? '' : 'model_not_configured';
    } catch (error) {
      reason = 'model_not_configured';
      console.error(`agent-host: 模型初始化失败 ${error?.message || error}`);
    }
  }

  function runWithBudget(entry, fn, scope) {
    if (!entry.budget) {
      const limits = resolveGoalTeamLimits(entry.goalTeamLimits ?? goalLimits);
      entry.budget = createDurableTurnBudget(entry, { maxRequests, maxToolSteps, maxGoalRequests: maxGoalRequests(limits), maxGoalToolSteps: maxGoalToolSteps(limits) });
    }
    const { budget } = entry;
    const goal = scope === 'goal' || turnBudgetContext.getStore() === budget.goal;
    const active = goal ? budget.goal : budget;
    if (!goal && localProfile?.live) {
      const turnId = entry.turn.turnId;
      const isCurrent = () => turnId && entry.turnProjectionTurnId === turnId && budget === entry.budget && !entry.generation?.aborted;
      active.onPublicUpdate = localProfile.publicUpdates && entry.superAgent && !entry.input?.goalSummaryId
        ? text => { if (isCurrent()) reportProgress(entry, { type: 'update', text }); }
        : undefined;
      active.onPromptPreview = active.onPublicUpdate && (draft => {
        if (isCurrent()) reportProgress(entry, { type: 'draft_prompt', ...draft });
      });
      active.onActivity = stage => {
        if (!isCurrent()) return;
        if (stage === 'pulse') return reportProgress(entry, { type: 'pulse' });
        budget.modelStages ??= [];
        if (budget.modelStages.at(-1)?.stage !== stage) {
          budget.modelStages.push({ stage, at: Date.now() });
          if (budget.modelStages.length > 40) budget.modelStages.shift();
        }
        const event = { type: 'lifecycle', phase: 'model', stage };
        entry.lifecycle = event;
        for (const listener of entry.listeners || []) listener(event);
        reportProgress(entry, event);
      };
    }
    Object.assign(active, { sessionId: entry.sessionId, nativeHistory: entry.nativeHistory, generation: entry.generation,
      goalLease: goal ? entry.goalLease : undefined, goalMediaReceipts: goal ? entry.goalMediaReceipts : undefined,
      turnId: entry.turn.turnId, canvasId: entry.canvasId, requestId: entry.input?.requestId,
      browserUserText: !goal && entry.input?.turnId === entry.turn.turnId && !entry.input?.attachments?.length
        ? entry.input?.userText : undefined });
    if (goal) {
      active.localRuntime = localRuntime;
      active.localReviewerModel = localProfile?.history && entry.reviewerModelRef?.provider === PROVIDER_ID &&
        entry.reviewerModelRef.modelId === reviewerModelId ? reviewerModelId : undefined;
      active.sharedRemaining = sharedRemaining;
      active.unpinnedSignatures = budget.unpinnedSignatures;
    }
    return turnBudgetContext.run(active, fn);
  }

  function getModels(entry) {
    entry.goalTeamLimits = resolveGoalTeamLimits(entry.goalTeamLimits ?? goalLimits);
    if (reviewerModelId) entry.reviewerModelRef ??= { provider: PROVIDER_ID, modelId: reviewerModelId };
    const models = createModels();
    const provider = runtime?.getProvider(PROVIDER_ID);
    if (provider) {
      const normalizeGemini = api === 'openai-completions' && isGoogleOpenAIBase(baseUrl);
      const budgeted = fn => (selected, context, options) => runWithBudget(entry, () => normalizeGemini
        ? streamGeminiToolCalls(provider, fn, selected, context, options)
        : fn.call(provider, selected, context, options));
      models.setProvider({ ...provider, stream: budgeted(provider.stream), streamSimple: budgeted(provider.streamSimple) });
    }
    return models;
  }

  async function authorizeMedia(source, budget, signal) {
    if (!budget?.turnId || !budget.canvasId) throw new Error('media_authorization_missing');
    if (budget.goalLease) {
      if (source.canvasId !== budget.canvasId || (source.originTurnId && source.originTurnId !== budget.turnId)) {
        throw new Error('media_source_outside_goal');
      }
      const { result } = await ops.opsRequest('POST', '/ops/media.overview', { params: { canvasId: source.canvasId,
        ...(source.nodeId ? { nodeId: source.nodeId } : { assetId: source.assetId }), resourceId: source.resourceId } },
      signal, undefined, budget.goalLease);
      return result;
    }
    if (!budget.sessionId) {
      const { result } = await ops.opsRequest('POST', '/ops/media.overview', { params: { canvasId: source.canvasId,
        ...(source.nodeId ? { nodeId: source.nodeId } : { assetId: source.assetId }), resourceId: source.resourceId } }, undefined, budget.turnId);
      return result;
    }
    const pinned = budget.nativeHistory?.origins.get(`${source.toolCallId}:${nativeSourceKey(source)}`);
    if (!pinned || (source.originTurnId && source.originTurnId !== pinned.originTurnId)) throw new Error('native_history_requires_reference');
    const { toolCallId, originTurnId, ...nativeSource } = source;
    await ops.opsRequest('POST', `/assistant/runtime/turns/${encodeURIComponent(pinned.originTurnId)}/bind-session`,
      { sessionId: budget.sessionId, historical: pinned.historical, currentTurnId: budget.turnId, source: nativeSource });
    return ops.opsRequest('POST', `/assistant/runtime/turns/${encodeURIComponent(budget.turnId)}/native-rehydrate`,
      { sessionId: budget.sessionId, originTurnId: pinned.originTurnId, source: nativeSource });
  }

  // Reserve quota at actual dispatch and retain the shared durable lifetime limit for all roles.
  globalThis.fetch = async (input, options = {}) => {
    const raw = typeof input === 'string' ? input : input.url;
    const resolvedRaw = resolveHostModelRequestUrl(raw, { baseUrl, isRaw, api });
    if (resolvedRaw !== raw) input = typeof input === 'string' ? resolvedRaw : new Request(resolvedRaw, input);
    let parsed;
    try { parsed = new URL(resolvedRaw); } catch { parsed = null; }
    if (!baseOrigin || parsed?.origin !== baseOrigin) return realFetch(input, options);
    const localRequest = localRuntime && parsed.hostname === 'catstv-local-model.invalid';
    const budget = turnBudgetContext.getStore();
    let mediaKind = '素材';
    let requestModel = null;
    const goalMediaReview = Boolean(budget?.goalMediaReceipts?.length);
    let completeVegaMedia = false;
    try {
      // The browser receives only the original composer text. Historical
      // references from another model must not cause local reads or rehydration.
      if (options.body && !(localRequest && localProfile?.history === false)) {
        const payload = JSON.parse(options.body);
        const mediaOptions = { api, modelId: payload.model || modelId, localRuntime, nativePartStore,
          unpinnedSignatures: budget?.unpinnedSignatures };
        for (const source of trustedMediaSources(payload, mediaOptions)) {
          mediaKind = source.mediaKind;
          const actual = await authorizeMedia(source, budget, options.signal);
          if (actual?.source?.version !== source.version || actual.source.resourceId !== source.resourceId) {
            throw new Error('media_content_changed');
          }
        }
        const adapted = adaptMediaRequest(payload, mediaOptions);
        if (goalMediaReview) {
          const content = await loadGoalMediaEvidence(ops, budget, options.signal, mediaOptions);
          adapted.messages = [...adapted.messages, { role: 'user', content }];
          completeVegaMedia = adapted.stream === true && needsVegaMediaCompletion(mediaOptions);
        }
        requestModel = adapted?.model || null;
        options = { ...options, body: JSON.stringify(adapted) };
      }
    } catch (error) {
      const failure = { reason: error.reason || (budget?.goalLease ? 'goal_media_unavailable' : 'native_history_unavailable'),
        message: goalMediaReview ? '部分上游原卡已变更或无法读取，未提交媒体核对。请检查原卡的素材和交付状态。'
          : budget?.goalLease ? `当前原卡的${mediaKind}已变更或任务读取权限失效，请重新读取原卡再核对。`
          : `历史${mediaKind}已不可用，请在新对话重新添加这份素材后再试。` };
      if (budget) budget.failure = failure;
      return new Response(JSON.stringify({ error: { message: failure.message, type: 'invalid_request_error', code: failure.reason } }),
        { status: 400, headers: { 'Content-Type': 'application/json' } });
    }
    const signal = options.signal ?? (input instanceof Request ? input.signal : undefined);
    const send = (retryAttempt = 0) => {
      if (budget?.generation?.aborted || signal?.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
      if (budget?.generation && !budget.generation.durable) budget.generation.modelEpoch = budget.generation.intentEpoch;
      const turn = spendModelRequest(budget);
      if (!turn.allowed) {
        budget.failure = turn;
        throw budgetError(turn);
      }
      const lifetime = lifetimeBudget.reserve();
      if (!lifetime.allowed) {
        if (budget) { budget.requests -= 1; budget.failure = lifetime; }
        throw budgetError(lifetime);
      }
      budget?.projectDispatched?.();
      lastOutbound = { at: new Date().toISOString(), dispatchIndex: ++dispatched, origin: parsed.origin, path: parsed.pathname,
        model: requestModel || modelId, turnId: budget?.turnId, canvasId: budget?.canvasId, sessionId: budget?.sessionId,
        requestId: budget?.requestId, ...(retryAttempt ? { retryAttempt, retryFromStatus: 503 } : {}) };
      diagnostics.record(lastOutbound);
      if (localRequest) {
        const expected = requestModel && requestModel === budget?.localReviewerModel ? reviewerModelId : modelId;
        return dispatchLocalModel({ body: options.body, ops, runtime: localRuntime, model: expected,
          thinkingLevel: localThinking, budget, signal });
      }
      if (completeVegaMedia) return fetchVegaMediaCompletion(input, options, realFetch);
      return fetchModelWithProgressIdle(input, options, { fetch: realFetch });
    };
    if (budget && api === 'google-generative-ai' && (options.method || input.method) === 'POST' &&
        parsed.pathname.endsWith(':streamGenerateContent') && typeof options.body === 'string') {
      return retryGeminiOverload(send, signal);
    }
    return send();
  };

  function status() {
    return { ok: !reason, reason: reason || undefined, model: model?.id || modelId, api, baseUrl: model?.baseUrl || baseUrl,
      requests: { dispatched, perTurnRequests: maxRequests, perTurnToolSteps: maxToolSteps, perTurnGoalRequests: maxGoalRequests(goalLimits),
        perTurnGoalToolSteps: maxGoalToolSteps(goalLimits),
        lifetimeBudget: lifetimeBudget.limit, lifetimeUsed: lifetimeBudget.used }, lastOutbound };
  }

  return { initialize, getModels, status, runWithBudget, sharedRemaining, get reason() { return reason; },
    getModelRef: () => ({ provider: PROVIDER_ID, modelId }) };
}
