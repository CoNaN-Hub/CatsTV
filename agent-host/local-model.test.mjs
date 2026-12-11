import { expect, test } from 'bun:test';
import { dispatchLocalModel } from './local-model.mjs';

const payload = { model: 'gpt-example', stream: true, messages: [{ role: 'user', content: 'Summarize my canvas' }],
  tools: [{ type: 'function', function: { name: 'canvas_get', parameters: { type: 'object' } } }] };

test('local assistant inference passes the selected model and reasoning through the active turn', async () => {
  const requests = [];
  const ops = { async opsRequest(...args) {
    requests.push(args);
    return { text: '{"tool":"canvas_get","arguments":{"canvasId":"current"}}' };
  } };
  const response = await dispatchLocalModel({ body: JSON.stringify(payload), ops, runtime: 'codex',
    model: payload.model, thinkingLevel: 'high', budget: { turnId: 'test-turn' } });
  expect(requests).toHaveLength(1);
  const [method, route, input, , turnId] = requests[0];
  expect([method, route, input.provider, input.model, input.thinkingLevel, turnId]).toEqual([
    'POST', '/assistant/runtime/local-inference', 'codex', payload.model, 'high', 'test-turn',
  ]);
  expect(input.prompt).toContain('Summarize my canvas');
  const chunks = (await response.text()).split('\n').filter(line => line.startsWith('data: {')).map(line => JSON.parse(line.slice(6)));
  expect(chunks[0].choices[0].delta.tool_calls[0].function).toEqual({ name: 'canvas_get', arguments: '{"canvasId":"current"}' });
  expect(chunks[1].choices[0].finish_reason).toBe('tool_calls');
});

test('local runtime cannot invoke tools omitted from the host request', async () => {
  const ops = { async opsRequest() { return { text: '{"tool":"unknown","arguments":{}}' }; } };
  const response = await dispatchLocalModel({ body: JSON.stringify(payload), ops, runtime: 'antigravity',
    model: payload.model, budget: { turnId: 'test-turn' } });
  expect(await response.text()).not.toContain('"tool_calls"');
});

test('Gemini web receives the current user text without local tools or workspace instructions', async () => {
  const inputs = [];
  const ops = { async opsRequest(_method, _route, input) {
    inputs.push(input);
    return { text: '{"tool":"canvas_get","arguments":{}}' };
  } };
  const body = JSON.stringify({ ...payload, messages: [
    { role: 'system', content: 'Private canvas context' },
    { role: 'user', content: 'Synthesized internal request containing workspace information' },
  ] });
  const response = await dispatchLocalModel({ body, ops, runtime: 'gemini-web', model: payload.model,
    budget: { turnId: 'web-turn', browserUserText: '仅回复连接通过' } });
  expect(inputs[0].prompt).toBe('仅回复连接通过');
  expect(await response.text()).not.toContain('"tool_calls"');
});
