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
    model: payload.model, thinkingLevel: 'persistent', budget: { turnId: 'test-turn' } });
  expect(requests).toHaveLength(1);
  const [method, route, input, , turnId] = requests[0];
  expect([method, route, input.provider, input.model, input.thinkingLevel, turnId]).toEqual([
    'POST', '/assistant/runtime/local-inference', 'codex', payload.model, 'persistent', 'test-turn',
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

test('Codex preserves image positions and sends only inlined images separately', async () => {
  const urls = ['data:image/png;base64,aW1hZ2Ux', 'data:image/jpeg;base64,aW1hZ2Uy'];
  const body = JSON.stringify({ ...payload, messages: [
    { role: 'user', content: [{ type: 'text', text: '左边' }, { type: 'image_url', image_url: { url: urls[0] } },
      { type: 'text', text: '右边' }] },
    { role: 'tool', tool_call_id: 'tool1', content: [{ type: 'image_url', image_url: { url: urls[1] } }] },
  ] });
  let request;
  const ops = { async opsRequest(_method, _route, input) { request = input; return { text: '好' }; } };
  const response = await dispatchLocalModel({ body, ops, runtime: 'codex', model: payload.model, budget: { turnId: 'turn' } });
  expect(response.ok).toBe(true);
  expect(request.images).toEqual(urls);
  expect(request.prompt).not.toContain('base64');
  expect(JSON.parse(request.prompt.split('\n').at(-1)).history).toEqual([
    { role: 'user', content: '左边\n[Image #1]\n右边' },
    { role: 'tool', toolCallId: 'tool1', content: '[Image #2]' },
  ]);
});

test('local image input rejects external locations, invalid encodings, unsupported channels and excess images', async () => {
  const url = 'data:image/png;base64,YWJj';
  let calls = 0;
  const ops = { async opsRequest() { calls++; return { text: 'unexpected' }; } };
  for (const [runtime, urls] of [
    ['codex', ['https://example.invalid/example.png']], ['codex', ['file:///tmp/private.png']],
    ['codex', ['data:image/png;base64,not!base64']], ['codex', Array(9).fill(url)],
    ['codex', ['data:image/png;base64,' + 'A'.repeat(12 << 20)]], ['antigravity', [url]],
  ]) {
    const content = urls.map(url => ({ type: 'image_url', image_url: { url } }));
    const body = JSON.stringify({ ...payload, messages: [{ role: 'user', content }] });
    const response = await dispatchLocalModel({ body, ops, runtime, model: payload.model, budget: { turnId: 'turn' } });
    expect(response.status).toBe(400);
    expect(await response.text()).not.toContain(urls[0]);
  }
  expect(calls).toBe(0);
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

test('background inference sends only the lease as authority and keeps it out of the model prompt', async () => {
  const goalLease = { goalId: 'g', taskId: 'recap', revision: 1, token: 'fixture-secret' };
  const requests = [];
  const ops = { async opsRequest(...args) { requests.push(args); return { text: 'done' }; } };
  await dispatchLocalModel({ body: JSON.stringify(payload), ops, runtime: 'codex',
    model: payload.model, budget: { turnId: 'task-run', goalLease } });
  expect(requests).toHaveLength(1);
  const [, , input, , turn, lease] = requests[0];
  expect(turn).toBeUndefined();
  expect(lease).toEqual(goalLease);
  expect(JSON.stringify(input)).not.toContain(goalLease.token);
});

test('Codex can carry skill tool results past 100 KB while retaining a bounded prompt', async () => {
  const ops = { async opsRequest() { return { text: 'ok' }; } };
  const run = (runtime, size) => dispatchLocalModel({ ops, runtime, model: payload.model, budget: { turnId: 'test-turn' },
    body: JSON.stringify({ ...payload, messages: [...payload.messages, { role: 'tool', content: 'x'.repeat(size) }] }) });
  expect((await run('codex', 110000)).ok).toBe(true);
  expect((await run('antigravity', 110000)).ok).toBe(false);
  expect((await run('codex', 262144)).ok).toBe(false);
});
