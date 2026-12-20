import { expect, test } from 'bun:test';
import { dispatchLocalModel } from './local-model.mjs';
import { scopedSchema } from './operation-bridge.mjs';
import { createGoalTeamTool } from './goal-team-tool.mjs';
import descriptors from './operation-descriptors.fixture.json' with { type: 'json' };

const model = 'fixture';
const tool = { type: 'function', function: { name: 'canvas_get', parameters: {
  type: 'object', required: ['id'], properties: { id: { type: 'string', minLength: 1 } }, additionalProperties: false,
} } };
const request = { model, stream: true, messages: [{ role: 'user', content: '看一下这张卡' }], tools: [tool] };
const valid = '{"tool":"canvas_get","arguments":{"id":"private-card"}}';

async function infer(text, { runtime = 'codex', payload = request, deltas = [], budget = { turnId: 'turn' } } = {}) {
  const inputs = [];
  const ops = { async opsRequest(_method, _path, input, _signal, _turn, _lease, events) {
    inputs.push(input);
    for (const delta of deltas) events.onAnswerDelta(delta);
    return { text };
  } };
  const response = await dispatchLocalModel({ body: JSON.stringify(payload), runtime, model, ops, budget });
  return { response, inputs, budget };
}

test('wrapping a request, mixing it with prose, or truncating it never becomes either a tool or a successful answer', async () => {
  for (const text of [
    '\x60\x60\x60json\n' + valid + '\n\x60\x60\x60', '我先读画布。\n' + valid, valid + '\n已读取。', '[' + valid + ']',
    valid + '\n' + valid, valid.slice(0, -1), '{"arguments":{"id":"private-card"},"tool":"canvas_get","extra":0}',
    '{"tool":"canvas_get","arguments":null}', '{"tool":"canvas_get","arguments":[]}',
    '{"tool":"canvas_get","tool":"canvas_get","arguments":{"id":"private-card"}}',
    '{"tool":"canvas_get","arguments":{"id":"other","id":"private-card"}}',
  ]) {
    const { response, budget, inputs } = await infer(text);
    expect(response.status).toBe(400);
    expect(budget.failure.reason).toBe('local_model_tool_format');
    expect(budget.failure.message).toContain('未执行');
    expect(await response.text()).not.toMatch(/private-card|canvas_get|tool_calls/u);
    expect(inputs).toHaveLength(1);
  }
});

test('only the offered tool with schema-valid arguments may reach Pi, without coercion or retry', async () => {
  for (const args of [{}, { id: '' }, { id: 123 }, { id: 'private-card', admin: true }]) {
    const { response, inputs, budget } = await infer(JSON.stringify({ tool: 'canvas_get', arguments: args }), { runtime: 'antigravity' });
    expect(response.status).toBe(400);
    expect(budget.failure.reason).toBe('local_model_tool_arguments');
    expect(await response.text()).not.toMatch(/private-card|canvas_get|tool_calls/u);
    expect(inputs).toHaveLength(1);
  }
  const { response } = await infer(' \n{"arguments":{"id":"private-card"},"tool":"canvas_get"} ');
  const choices = (await response.text()).split('\n').filter(line => line.startsWith('data: {')).map(line => JSON.parse(line.slice(6)).choices[0]);
  expect(choices[0].delta.tool_calls[0].function).toEqual({ name: 'canvas_get', arguments: '{"id":"private-card"}' });
  expect(choices[1].finish_reason).toBe('tool_calls');
});

test('real canvas and goal schemas preserve numeric revisions, fractional seconds, string IDs and explicit false flags', async () => {
  const descriptor = descriptors.find(item => item.id === 'canvas.script.row.update');
  const row = { name: 'canvas_script_row_update', parameters: scopedSchema(descriptor.params, false, descriptor.id) };
  const team = createGoalTeamTool({ entry: {} });
  const cases = [
    [row, { nodeId: 'board', expectedRevision: 7, patches: [{ rowId: '0033', durationSeconds: 4.5, camera: '定机位' }] }],
    [team, { tasks: [{ id: 'storyboard', instruction: '拍钥匙交接', deliveryKind: 'script', readCanvas: false }] }],
  ];
  for (const [spec, args] of cases) {
    const payload = { ...request, tools: [{ type: 'function', function: spec }] };
    const { response } = await infer(JSON.stringify({ tool: spec.name, arguments: args }), { payload });
    expect(response.ok).toBe(true);
    const choice = JSON.parse((await response.text()).split('\n')[0].slice(6)).choices[0];
    expect(JSON.parse(choice.delta.tool_calls[0].function.arguments)).toEqual(args);
  }
  const payload = { ...request, tools: [{ type: 'function', function: row }] };
  const { budget } = await infer(JSON.stringify({ tool: row.name, arguments: { ...cases[0][1], expectedRevision: '7' } }), { payload });
  expect(budget.failure.reason).toBe('local_model_tool_arguments');
});

test('unknown tools and a disabled tool choice produce a safe failure, even for a valid envelope', async () => {
  for (const payload of [{ ...request, tools: [] }, { ...request, tool_choice: 'none' },
    { ...request, tools: [{ type: 'function', function: { name: 'different', parameters: {} } }] }]) {
    const { response, inputs, budget } = await infer(valid, { payload });
    expect(response.status).toBe(400);
    expect(budget.failure.reason).toBe('local_model_tool_unavailable');
    expect(await response.text()).not.toMatch(/private-card|canvas_get|tool_calls/u);
    expect(inputs).toHaveLength(1);
  }
});

test('a named tool choice narrows both the advertised and accepted functions', async () => {
  const chosen = { type: 'function', function: { name: 'read_one', parameters: { type: 'object' } } };
  const payload = { ...request, tools: [tool, chosen], tool_choice: { type: 'function', function: { name: 'read_one' } } };
  const { response, inputs, budget } = await infer(valid, { payload });
  expect(JSON.parse(inputs[0].prompt.split('\n').at(-1)).availableCatsTVTools).toEqual([chosen.function]);
  expect(response.status).toBe(400);
  expect(budget.failure.reason).toBe('local_model_tool_unavailable');
});

test('a stripped final answer cannot turn a streamed example into an action', async () => {
  for (const deltas of [['\x60\x60\x60json\n', valid, '\n\x60\x60\x60'], ['示例\n' + valid], [valid.replace('private-card', 'different')]]) {
    const { response, inputs, budget } = await infer(valid, { deltas });
    expect(response.status).toBe(400);
    expect(budget.failure.reason).toBe('local_model_tool_format');
    expect(await response.text()).not.toContain('private-card');
    expect(inputs).toHaveLength(1);
  }
});

test('after an ordinary streamed prefix a tool-like suffix cannot leak through deltas or end with a success marker', async () => {
  for (const runtime of ['codex', 'antigravity']) {
    const prefix = '准备检查画面。\n';
    const sent = [];
    let finish;
    const end = new Promise(resolve => { finish = resolve; });
    const budget = { turnId: 'turn' };
    const ops = { async opsRequest(_method, _path, _input, _signal, _turn, _lease, events) {
      events.onAnswerDelta(prefix);
      for (const delta of valid) events.onAnswerDelta(delta);
      await end;
      return { text: prefix + valid };
    } };
    const response = await dispatchLocalModel({ body: JSON.stringify(request), runtime, model, ops, budget });
    const reader = response.body.getReader();
    sent.push(new TextDecoder().decode((await reader.read()).value));
    expect(sent[0]).toContain('准备检查画面。');
    finish();
    let failure;
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        sent.push(new TextDecoder().decode(value));
      }
    } catch (error) { failure = error; }
    expect(failure?.message).toContain('未执行');
    expect(budget.failure.reason).toBe('local_model_tool_format');
    const visible = sent.join('').split('\n').filter(line => line.startsWith('data: {'))
      .map(line => JSON.parse(line.slice(6)).choices[0].delta.content).join('');
    expect(visible.trim()).toBe(prefix.trim());
    expect(sent.join('')).not.toContain('[DONE]');
  }
});

test('ordinary creative JSON, Markdown, and text with braces are still delivered verbatim', async () => {
  for (const text of ['{"shots":[{"id":"1","prompt":"a cat"}]}', '\x60\x60\x60text\n猫在云中\n\x60\x60\x60',
    '镜头 1 [近景]，使用 {主体}。', 'Medium: ink, tool: brush.']) {
    const { response } = await infer(text, { deltas: [...text] });
    const chunks = (await response.text()).split('\n').filter(line => line.startsWith('data: {')).map(line => JSON.parse(line.slice(6)).choices[0]);
    expect(chunks.at(-1).finish_reason).toBe('stop');
    expect(chunks.map(item => item.delta.content).join('')).toBe(text);
  }
});

test('the runtime, not a model name, defines the local prompt and access to media', async () => {
  const { inputs: text } = await infer('明白', { runtime: 'antigravity' });
  expect(text[0].prompt).toMatch(/无法查看.*画面/u);
  expect(text[0].prompt).toContain('未核实');
  const { inputs: noImage } = await infer('明白');
  expect(noImage[0].prompt).toContain('未提供图片');
  const url = 'data:image/png;base64,YWJj';
  const payload = { ...request, messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url } }] }] };
  const { inputs: withImage } = await infer('明白', { payload });
  expect(withImage[0].prompt).not.toContain('未提供图片');
  expect(withImage[0].images).toEqual([url]);
  const unknown = await infer('明白', { runtime: 'other' });
  expect(unknown.response.ok).toBe(false);
  expect(unknown.inputs).toHaveLength(0);
});

test('Gemini web never receives a tool, history, image or correction, even if the reply resembles a request', async () => {
  const budget = { turnId: 'web-turn', browserUserText: '继续' };
  const { inputs, response } = await infer(valid, { runtime: 'gemini-web', budget });
  expect(inputs).toEqual([{ provider: 'gemini-web', model, prompt: '继续' }]);
  expect(response.status).toBe(400);
  expect(budget.failure.reason).toBe('local_model_tool_unavailable');
  expect(budget.failure.message).toContain('Gemini 网页');
  expect(await response.text()).not.toMatch(/private-card|canvas_get|tool_calls/u);
});

test('a background lease cannot be reused as a Gemini web composer turn', async () => {
  const budget = { turnId: 'task', browserUserText: 'private', goalLease: { goalId: 'job', token: 'lease' } };
  const { inputs, response } = await infer('收到', { runtime: 'gemini-web', budget });
  expect(response.status).toBe(400);
  expect(inputs).toHaveLength(0);
});
