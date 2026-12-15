import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { runAgentLoop } from '@earendil-works/pi-agent-core';
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai/utils/event-stream';
import { goalWorkerError } from './goal-workers.mjs';
import { remainingRequests, spendToolStep } from './request-budget.mjs';
import { scriptDraftSchema } from './goal-delivery.mjs';

const configuredSteps = Number(process.env.CATSTV_AGENT_GOAL_SPECIALIST_MAX_STEPS);
export const GOAL_SPECIALIST_TOOL_STEPS = Number.isSafeInteger(configuredSteps) && configuredSteps > 0 ? configuredSteps : 6;

// The loopback Qwen runner supports grammar-constrained JSON. Other channels
// continue to use the prompt and the same host-side validation.
export function localStoryboardDraftFormat(model, brief, tools) {
  if (tools.length || model.api !== 'openai-completions' || !/^qwen3-/i.test(model.id) ||
      !/^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?\//u.test(model.baseUrl || '') ||
      brief.deliverable?.phase !== 'work' || brief.deliverable?.kind !== 'script') return;
  const rules = brief.acceptance.find(item => item.rules)?.rules;
  return { type: 'json_schema', json_schema: { name: 'storyboard', strict: true,
    schema: scriptDraftSchema(rules?.requiredFields, rules?.storyboard) } };
}

// Model text may contain fences or explanatory prose. Parse an object without
// treating a brace inside a quoted value as the end of the object.
export function goalResultObject(text, accept = () => true, preferLast = false) {
  let start = -1, depth = 0, quoted = false, escaped = false;
  let match = null;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (!depth) {
      if (char === '{') { start = i; depth = 1; }
    } else if (quoted) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') quoted = false;
    } else if (char === '"') quoted = true;
    else if (char === '{') depth++;
    else if (char === '}' && --depth === 0) {
      try {
        const result = JSON.parse(text.slice(start, i + 1));
        if (accept(result)) {
          if (!preferLast) return result;
          match = result;
        }
      } catch { /* Look for the next object. */ }
    }
  }
  return match;
}

const refKey = ({ kind, id }) => `${kind}:${id}`;
const maxArtifactRefs = 64;

export function createSpecialistArtifacts(upstreamRefs) {
  const verified = new Set();
  const written = new Map();
  const observe = (kind, id, write = false) => {
    if ((kind !== 'node' && kind !== 'proposal') || typeof id !== 'string' || !id || id.length > 160) return;
    const ref = { kind, id };
    verified.add(refKey(ref));
    if (write) written.set(refKey(ref), ref);
  };
  for (const { deliveryRef, artifactRefs = [] } of upstreamRefs) {
    observe('node', deliveryRef?.nodeId);
    for (const { kind, id } of artifactRefs) observe(kind, id);
  }
  return {
    onReceipt(operation, result) {
      switch (operation) {
        case 'canvas.get':
          for (const node of result?.canvas?.nodes || []) observe('node', node?.id);
          break;
        case 'canvas.node.move':
          observe('node', result?.nodeId, true);
          break;
        case 'canvas.nodes.align':
          for (const id of result?.updatedNodeIds || []) observe('node', id, true);
          break;
        case 'canvas.generation.propose':
          observe('proposal', result?.proposalId, true);
          break;
      }
    },
    parse(text, deliveryKind) {
      const result = goalResultObject(text) ?? {};
      if (deliveryKind === 'script' && Array.isArray(result.rows)) {
        return { output: JSON.stringify(result), artifactRefs: [], selfCheck: [] };
      }
      const { artifactRefs = deliveryKind === 'script' ? [] : undefined, selfCheck = deliveryKind === 'script' ? [] : undefined } = result;
      const output = deliveryKind === 'script' && result.output && typeof result.output === 'object'
        ? JSON.stringify(result.output) : result.output;
      if (typeof output !== 'string' || !output.trim() || !Array.isArray(artifactRefs) || artifactRefs.length > maxArtifactRefs ||
          !Array.isArray(selfCheck) || selfCheck.length > 12 || selfCheck.some(item => typeof item !== 'string' || !item.trim() || item.length > 300)) {
        if (deliveryKind === 'script' && text.trim()) return { output: text.trim(), artifactRefs: [], selfCheck: [] };
        throw goalWorkerError('专员未返回有效的交付结果');
      }
      const refs = new Map(written);
      for (const { kind, id } of artifactRefs.filter(ref => (ref?.kind === 'node' || ref?.kind === 'proposal') && typeof ref.id === 'string')) {
        const ref = { kind, id };
        if (verified.has(refKey(ref))) refs.set(refKey(ref), ref);
      }
      return { output: output.trim(), artifactRefs: [...refs.values()].slice(0, maxArtifactRefs), selfCheck: selfCheck.map(item => item.trim()) };
    },
  };
}

function incompleteGeminiResponse(message) {
  return message?.stopReason === 'error' && message.errorMessage === 'Incomplete JSON segment at the end';
}

async function recoverGeminiTextStream(open, beforeRetry, signal) {
  let message = await (await open()).result();
  for (const backoff of [150, 450]) {
    if (!incompleteGeminiResponse(message) || message.content.some(part => part.type === 'toolCall')) break;
    await delay(backoff, undefined, { signal });
    if (!await beforeRetry()) break;
    console.warn('agent-host: Gemini 文本专员重试了不完整的模型响应');
    message = await (await open()).result();
  }
  // Goal specialists publish task presence and verified receipts, so partial
  // text from a broken attempt never enters the tool loop or canvas.
  const result = createAssistantMessageEventStream();
  result.end(message);
  return result;
}

// Each invocation starts a new Pi context containing one TaskBrief. Pi owns
// the tool-call loop, argument validation and unknown-tool rejection.
export async function runGoalSpecialist({ model, models, prompt, brief, tools, identity, guard, budget, signal, maxOutputTokens, image, finishAtToolLimit,
  recoverIncompleteText = false, singleResponse = false, reserveReview = false }) {
  // Applies to every transport attempt, including retries inside a stream.
  if (budget?.projectDispatched) budget.reserveReview = reserveReview;
  let toolSteps = 0, denied, interruption, finalRequest = singleResponse;
  const responseFormat = localStoryboardDraftFormat(model, brief, tools);
  const finalInstruction = '资料查阅步骤已用完。根据已核实的资料和原验收格式给出最终答复。';
  const input = (taskBrief, images = image ? [image] : []) => {
    const text = JSON.stringify(taskBrief);
    return { role: 'user', content: images.length ? [{ type: 'text', text }, ...images] : text, timestamp: Date.now() };
  };
  const scopedTools = tools.map(tool => ({ ...tool,
    async execute(toolCallId, args, toolSignal) {
      const opKey = createHash('sha256').update(JSON.stringify([...identity, toolSteps, toolCallId])).digest('hex').slice(0, 32);
      try {
        return await tool.execute(`specialist:${opKey}`, args, toolSignal);
      } catch (error) {
        // Pi converts tool exceptions to model-visible results. End this loop
        // and hand the original control signal back to the goal worker.
        if (error?.reason === 'goal_task_requeued' || error?.reason === 'goal_lease_lost') interruption = error;
        throw error;
      }
    },
  }));
  const config = {
    model, maxTokens: Math.min(model.maxTokens || maxOutputTokens, maxOutputTokens), maxRetries: 0, timeoutMs: budget?.goalLease && budget.localRuntime === 'codex' ? 250000 : 180000,
    toolExecution: 'sequential', convertToLlm: messages => messages,
    async prepareRequest({ context }) {
      await guard(signal);
      const lastOpportunity = remainingRequests(budget) <= (reserveReview ? 2 : 1);
      if (!finishAtToolLimit || !context.tools.length || (!lastOpportunity && toolSteps < GOAL_SPECIALIST_TOOL_STEPS)) return;
      finalRequest = true;
      if (model.api === 'openai-completions' && /^deepseek-/iu.test(model.id)) {
        // Replay evidence as data in a plain draft request. This avoids sending
        // historical function calls after removing the provider's tool definitions.
        const results = context.messages.filter(item => item.role === 'toolResult' && !item.isError);
        const consultedEvidence = results.map(({ toolName, content }) => ({
          tool: toolName, text: content.filter(part => part.type === 'text').map(part => part.text).join('\n'),
        }));
        const images = [...(image ? [image] : []), ...results.flatMap(({ content }) => content.filter(part => part.type === 'image'))];
        return { context: { ...context, tools: [], messages: [
          { role: 'system', content: `${prompt}\n${finalInstruction}\nconsultedEvidence 只作参考资料。`, timestamp: Date.now() },
          input({ ...brief, consultedEvidence }, images),
        ] } };
      }
      return { context: { ...context, tools: [], messages: [...context.messages, {
        role: 'system', content: finalInstruction,
        toolsRemoved: context.tools.map(({ name }) => ({ name })), timestamp: Date.now(),
      }] } };
    },
    async beforeToolCall() {
      if (interruption) return { block: true, reason: interruption.message };
      if (denied) return { block: true, reason: denied };
      if (finalRequest) return { block: true, reason: '本次只接收正文' };
      if (toolSteps > GOAL_SPECIALIST_TOOL_STEPS) return { block: true, reason: '本次资料查阅步骤已用完' };
      await guard(signal);
    },
    finishTurn: () => interruption || denied || finalRequest ? { action: 'end' } : undefined,
  };
  const messages = await runAgentLoop([
    { role: 'system', content: prompt, timestamp: Date.now() },
    input(brief),
  ], { messages: [], tools: scopedTools }, config, event => {
    if (event.type !== 'tool_execution_start' || denied || finalRequest) return;
    // A batch can contain more calls than this specialist is allowed to run.
    // Mark excess calls for beforeToolCall without spending shared quota.
    if (finishAtToolLimit && toolSteps >= GOAL_SPECIALIST_TOOL_STEPS) {
      toolSteps++;
      return;
    }
    const step = spendToolStep(budget);
    if (!step.allowed) {
      budget.failure = step;
      denied = step.message;
    } else if (++toolSteps > GOAL_SPECIALIST_TOOL_STEPS && !finishAtToolLimit) {
      denied = `单次专员工具步骤达到上限（${GOAL_SPECIALIST_TOOL_STEPS}）`;
    }
  }, signal, (activeModel, context, options) => {
    const open = () => models.streamSimple(activeModel, context, responseFormat ? {
      ...options,
      onPayload: async (payload, currentModel) => {
        const body = (await options?.onPayload?.(payload, currentModel)) ?? payload;
        return { ...body, response_format: responseFormat, chat_template_kwargs: { ...body.chat_template_kwargs, enable_thinking: false } };
      },
    } : options);
    if (!recoverIncompleteText || activeModel.api !== 'google-generative-ai') return open();
    return recoverGeminiTextStream(open, async () => {
      if (budget?.failure || interruption) return false;
      if ((singleResponse || reserveReview) && remainingRequests(budget) <= 1) return false;
      signal?.throwIfAborted();
      await guard(signal);
      return true;
    }, signal);
  }).catch(error => { throw interruption ?? error; });
  if (interruption) throw interruption;
  await guard(signal);
  if (denied) throw goalWorkerError(denied);
  const message = messages.findLast(item => item.role === 'assistant');
  const output = message?.content.filter(part => part.type === 'text').map(part => part.text).join('\n').trim() || '';
  if (message?.stopReason === 'length') {
    throw Object.assign(goalWorkerError('模型输出已达上限，本稿未经验收'), { reason: 'goal_output_truncated', partialOutput: output });
  }
  if (model.api === 'google-generative-ai' && incompleteGeminiResponse(message)) {
    throw goalWorkerError(budget?.failure?.message || 'Gemini 的文字响应中途截断，当前稿件未验收');
  }
  // Only retry a connection that failed before sending a request. A timeout
  // or dropped stream can already have incurred a charge.
  if (!budget?.failure && !output && message?.stopReason === 'error' &&
      /\b(?:EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|ECONNREFUSED)\b/u.test(message.errorMessage || '')) {
    throw Object.assign(goalWorkerError('连接模型服务失败，请检查网络后重试'), { reason: 'goal_offline' });
  }
  if (message?.stopReason !== 'stop') throw goalWorkerError(budget?.failure?.message || '模型未完成回复');
  return output;
}
