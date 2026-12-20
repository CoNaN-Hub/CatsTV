import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { validateToolArguments } from '@earendil-works/pi-ai/utils/validation';

const singleTool = '每次只可请求一个本轮列出的工具，收到成功回执后才能报告执行结果。';
const capabilities = new Map([
  ['codex', Object.freeze({
    toolProtocol: 'json', history: true, images: true, live: true, publicUpdates: true, promptLimit: 256 * 1024,
    guidance: '[本机 Codex 只能查看实际附带的静态图片，不能直接查看连续动作或听取声音。未看到的画面请标记未核实。' + singleTool + ']',
  })],
  ['antigravity', Object.freeze({
    toolProtocol: 'json', history: true, images: false, live: true, publicUpdates: false, promptLimit: 100000,
    guidance: '[本机 Antigravity 只接收文字，无法查看实际画面或听取声音。可根据文字和素材记录工作，涉及画面与声音的判断请标记未核实。' + singleTool + ']',
  })],
  ['gemini-web', Object.freeze({
    toolProtocol: 'none', history: false, images: false, live: false, publicUpdates: false, promptLimit: 100000,
    guidance: '[Gemini 网页沿用当前项目的网页对话。仅发送本轮原文，无法读取本地对话历史、画布或图片，也不能调用画布工具。]',
  })],
]);

export function localModelCapabilities(runtime) {
  return capabilities.get(runtime);
}

export function offeredLocalTools({ tools = [], tool_choice: choice = 'auto' }, profile) {
  if (profile.toolProtocol !== 'json') return [];
  const named = choice?.type === 'function' && choice.function?.name;
  if (!named && choice !== 'auto' && choice !== 'required') return [];
  return tools.filter(tool => tool.type === 'function' && typeof tool.function?.name === 'string' &&
    (!named || tool.function.name === named)).map(tool => tool.function);
}

export class LocalToolError extends Error {
  constructor(kind = 'format', profile) {
    const messages = {
      format: '模型返回的工具请求格式不完整或混入了其他内容，该请求未执行。请让助手单独重发这一步。',
      arguments: '模型返回的工具参数不符合要求，该请求未执行。请让助手核对参数后重试这一步。',
      unavailable: profile?.toolProtocol === 'none'
        ? 'Gemini 网页仅接收当前输入的原始文字，无法使用画布工具。该请求未执行，请切换支持工具的对话渠道。'
        : '模型请求的工具不在本轮可用范围内，该请求未执行。请核对本轮任务与权限。',
    };
    super(messages[kind]);
    this.reason = 'local_model_tool_' + kind;
  }
}

// JSON.parse keeps only the last duplicate property. Reject ambiguity before
// emitting a call. Scan only already valid JSON and skip complete string values.
function hasDuplicateKeys(text) {
  const stack = [];
  for (const [token, name, colon] of text.matchAll(/("(?:[^"\\]|\\.)*")(\s*:)?|[{}]/gu)) {
    if (token === '{') stack.push(new Set());
    else if (token === '}') stack.pop();
    else if (colon) {
      const key = JSON.parse(name);
      const keys = stack.at(-1);
      if (keys.has(key)) return true;
      keys.add(key);
    }
  }
  return false;
}

// Only JSON.parse of the entire final answer can produce a call. The marker
// below can reject a wrapped/truncated envelope but never extracts one.
export function parseLocalTool(text, tools, profile) {
  let request;
  if (text.trimStart().startsWith('{')) {
    try { request = JSON.parse(text); } catch { /* Check for an incomplete request below. */ }
  }
  if (!request || !Object.hasOwn(request, 'tool')) {
    if (text.includes('{') && /[{,]\s*["']?tool(?:_calls?)?["']?\s*:/iu.test(text)) throw new LocalToolError();
    return;
  }
  const args = request.arguments;
  if (Object.keys(request).length !== 2 || !Object.hasOwn(request, 'arguments') ||
      typeof request.tool !== 'string' || !request.tool || !args || typeof args !== 'object' || Array.isArray(args) ||
      hasDuplicateKeys(text)) throw new LocalToolError();
  const matches = tools.filter(tool => tool.name === request.tool);
  if (profile.toolProtocol !== 'json' || matches.length !== 1) throw new LocalToolError('unavailable', profile);
  try {
    const validated = validateToolArguments(matches[0], { name: request.tool, arguments: args });
    const encoded = JSON.stringify(args);
    // Do not silently coerce a value or lose it while serializing for Pi.
    if (isDeepStrictEqual(validated, args) && isDeepStrictEqual(JSON.parse(encoded), args)) {
      return { index: 0, id: 'call_' + randomUUID().replaceAll('-', ''), type: 'function',
        function: { name: request.tool, arguments: encoded } };
    }
  } catch {
    // SDK diagnostics include the full arguments. Do not publish or persist them.
  }
  throw new LocalToolError('arguments');
}
