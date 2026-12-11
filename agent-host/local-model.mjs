import { randomUUID } from 'node:crypto';

function modelError(reason, message, status = 400) {
  return Response.json({ error: { code: reason, message, type: 'invalid_request_error' } }, { status });
}

function readText(content) {
  if (typeof content === 'string' || content == null) return content;
  if (Array.isArray(content) && content.every(part => part.type === 'text' && typeof part.text === 'string')) {
    return content.map(part => part.text).join('\n');
  }
  throw new Error('此本机对话渠道目前只接收文字。请移除多媒体附件，或改用支持该素材的模型。');
}

function createPrompt(messages, tools) {
  const history = messages.map(message => ({ role: message.role, content: readText(message.content),
    ...(message.tool_calls ? { toolCalls: message.tool_calls } : {}),
    ...(message.tool_call_id ? { toolCallId: message.tool_call_id } : {}) }));
  const instructions = [
    'You are answering the current conversation on behalf of BeefTV. Follow the conversation and its system instructions.',
    'Do not access local files, execute commands, or use external tools. BeefTV may run its own authorized canvas tools for you.',
    tools.length ? 'To request one listed BeefTV canvas tool, reply only with JSON {"tool":"exact name","arguments":{}}. Wait for its tool result. To answer the user, return plain text.' : 'Reply with the answer as plain text.',
  ];
  return [...instructions, JSON.stringify({ history, ...(tools.length ? { availableBeefTVTools: tools } : {}) })].join('\n');
}

function parseTool(text, tools) {
  if (!tools.length || !text.trimStart().startsWith('{')) return;
  try {
    const request = JSON.parse(text);
    if (Object.keys(request).length === 2 && tools.some(spec => spec.name === request.tool) &&
        request.arguments && typeof request.arguments === 'object' && !Array.isArray(request.arguments)) {
      return { index: 0, id: `call_${randomUUID().replaceAll('-', '')}`, type: 'function',
        function: { name: request.tool, arguments: JSON.stringify(request.arguments) } };
    }
  } catch { /* A textual JSON example or prose is a normal reply. */ }
}

function completion(text, model, tools) {
  const call = parseTool(text, tools);
  const id = `chatcmpl_${randomUUID()}`;
  const created = Math.floor(Date.now() / 1000);
  const chunk = (delta, finish_reason = null) => `data: ${JSON.stringify({ id, object: 'chat.completion.chunk', created, model,
    choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
  const result = chunk({ role: 'assistant', ...(call ? { tool_calls: [call] } : { content: text }) }) +
    chunk({}, call ? 'tool_calls' : 'stop') + 'data: [DONE]\n\n';
  return new Response(result, { headers: { 'Content-Type': 'text/event-stream' } });
}

export async function dispatchLocalModel({ body, ops, runtime, model, thinkingLevel, budget, signal }) {
  if (!budget?.turnId) return modelError('local_model_turn_required', '本机模型需要有效的助手回合。');
  const fail = (reason, message, status) => {
    budget.failure = { reason, message };
    return modelError(reason, message, status);
  };
  let tools, prompt;
  try {
    const payload = JSON.parse(body);
    if (!Array.isArray(payload.messages) || payload.model !== model || payload.stream !== true) {
      return fail('local_model_invalid_request', '本机模型请求无效。');
    }
    tools = (payload.tool_choice === 'none' ? [] : (payload.tools || []))
      .filter(tool => tool.type === 'function' && typeof tool.function?.name === 'string')
      .map(tool => tool.function);
    if (runtime === 'gemini-web') {
      // Durable admission retains the original composer message. The runtime's
      // user-role message can also contain canvas context and internal instructions.
      tools = [];
      prompt = typeof budget.browserUserText === 'string' ? budget.browserUserText.trim() : '';
      if (!prompt) return fail('local_model_input_unsupported', 'Gemini 网页只接收当前对话的原始文字，请移除附件后重试。');
    } else {
      prompt = createPrompt(payload.messages, tools);
    }
  } catch (error) {
    return fail('local_model_input_unsupported', error.message);
  }
  if (Buffer.byteLength(prompt) > 100000) {
    return fail('local_model_context_limit', '本机渠道的当前对话过长。请新建对话，或切换可处理更长上下文的模型。');
  }
  try {
    const result = await ops.opsRequest('POST', '/assistant/runtime/local-inference',
      { provider: runtime, model, prompt, ...(thinkingLevel ? { thinkingLevel } : {}) }, signal, budget.turnId);
    return completion(result.text, model, tools);
  } catch (error) {
    if (signal?.aborted) throw error;
    return fail(error.reason || 'local_model_failed', error.message, 502);
  }
}
