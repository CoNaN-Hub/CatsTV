import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createProjectReserves } from './request-budget.mjs';
import { mediaToolResult } from './media-content.mjs';
import { createModelDispatch } from './model-dispatch.mjs';

function geminiTextDispatch(t, provider) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'gemini-text-dispatch-'));
  const originalFetch = globalThis.fetch;
  const originalBase = process.env.BEEFTV_AGENT_BASE_URL;
  const base = 'https://generativelanguage.googleapis.com/v1beta';
  t.after(() => {
    globalThis.fetch = originalFetch;
    if (originalBase === undefined) delete process.env.BEEFTV_AGENT_BASE_URL;
    else process.env.BEEFTV_AGENT_BASE_URL = originalBase;
    fs.rmSync(directory, { recursive: true, force: true });
  });
  process.env.BEEFTV_AGENT_BASE_URL = base;
  globalThis.fetch = provider;
  const dispatch = createModelDispatch({ dataDir: directory, runId: 'runtime', api: 'google-generative-ai',
    modelId: 'gemini-3.5-flash-lite', turnBudgetContext: new AsyncLocalStorage(), ops: {} });
  const entry = { turn: { turnId: 'goal:draft:1' }, budgetDirectory: directory, generation: { durable: true } };
  const send = signal => fetch(`${base}/models/gemini-3.5-flash-lite:streamGenerateContent?alt=sse`, {
    method: 'POST', body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: '写一份人物动机便条' }] }] }), signal,
  });
  const infer = signal => dispatch.runWithBudget(entry, () => send(signal), 'goal');
  const ledger = () => fs.readFileSync(path.join(directory, 'agent-requests.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
  return { dispatch, entry, infer, ledger, send };
}

const busyGemini = (seconds = '0') => Response.json({ error: { code: 503, status: 'UNAVAILABLE', message: 'Temporary provider overload' } },
  { status: 503, headers: { 'Retry-After': seconds } });

test('an explicit Gemini 503 retries the model request in the same task and charges each dispatch to its budget', async t => {
  const requests = [];
  const { entry, infer, ledger } = geminiTextDispatch(t, async (url, options) => {
    requests.push({ url, body: options.body });
    if (requests.length < 3) return busyGemini();
    return new Response('data: {"candidates":[{"finishReason":"STOP","content":{"parts":[{"text":"交付"}]}}]}\n\n',
      { headers: { 'Content-Type': 'text/event-stream' } });
  });
  const response = await infer();
  assert.equal(response.status, 200);
  assert.match(await response.text(), /交付/u);
  assert.equal(requests.length, 3);
  assert.ok(requests.every(request => request.url === requests[0].url && request.body === requests[0].body));
  assert.equal(entry.budget.goal.requests, 3);
  assert.deepEqual(ledger().map(row => [row.turnId, row.retryAttempt]), [
    ['goal:draft:1', undefined], ['goal:draft:1', 1], ['goal:draft:1', 2],
  ]);
});

test('Gemini overload retries are bounded and permanent HTTP failures are returned once', async t => {
  let status = 503, calls = 0;
  const { infer } = geminiTextDispatch(t, async () => {
    calls++;
    return status === 503 ? busyGemini() : Response.json({ error: { status: 'PERMISSION_DENIED' } }, { status });
  });
  assert.equal((await infer()).status, 503);
  assert.equal(calls, 3);
  status = 403;
  assert.equal((await infer()).status, 403);
  assert.equal(calls, 4);
});

test('aborting a Gemini retry during backoff does not send another request', async t => {
  const controller = new AbortController();
  let calls = 0;
  const { infer } = geminiTextDispatch(t, async () => {
    calls++;
    setTimeout(() => controller.abort(), 20);
    return busyGemini('5');
  });
  await assert.rejects(infer(controller.signal), { name: 'AbortError' });
  assert.equal(calls, 1);
});

test('an accepted Gemini stream is not retried if it disconnects', async t => {
  let calls = 0;
  const { infer } = geminiTextDispatch(t, async () => {
    calls++;
    return new Response(new ReadableStream({ start(controller) {
      controller.error(new Error('stream interrupted'));
    } }), { headers: { 'Content-Type': 'text/event-stream' } });
  });
  const response = await infer();
  await assert.rejects(response.text(), /stream interrupted/u);
  assert.equal(calls, 1);
});

test('Gemini transport restores the separator only for a complete trailing event', async t => {
  const complete = 'data: {"candidates":[{"finishReason":"STOP","content":{"parts":[{"text":"完成"}]}}]}';
  const truncated = complete.slice(0, -7);
  let content = complete;
  const { infer } = geminiTextDispatch(t, async () =>
    new Response(content, { headers: { 'Content-Type': 'text/event-stream' } }));
  assert.equal(await (await infer()).text(), complete + '\n\n');
  content = truncated;
  assert.equal(await (await infer()).text(), truncated);
  content = complete + '\n\n';
  assert.equal(await (await infer()).text(), content);
});

test('background native media is checked under the current task lease before inference', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'goal-native-dispatch-'));
  const originalFetch = globalThis.fetch;
  const originalBase = process.env.BEEFTV_AGENT_BASE_URL;
  const base = 'http://127.0.0.1:4444';
  const lease = { goalId: 'goal', taskId: 'review', revision: 2, token: 'lease' };
  const source = { canvasId: 'canvas', nodeId: 'original', resourceId: 'resource', version: 'a'.repeat(64), startMs: 0, endMs: 500 };
  const bytes = Buffer.from('fixture audio');
  const evidence = { type: 'media', mimeType: 'audio/wav', source, data: bytes.toString('base64'),
    sha256: createHash('sha256').update(bytes).digest('hex') };
  const dispatched = [];
  const reads = [];
  let version = source.version;
  try {
    process.env.BEEFTV_AGENT_BASE_URL = base;
    globalThis.fetch = async (_url, options) => {
      dispatched.push(JSON.parse(options.body));
      return new Response('{}', { headers: { 'Content-Type': 'application/json' } });
    };
    const modelId = 'gemini-test';
    const api = 'openai-completions';
    const dispatch = createModelDispatch({
      dataDir: directory, runId: 'runtime', api, modelId,
      turnBudgetContext: new AsyncLocalStorage(),
      ops: { async opsRequest(method, route, body, _signal, turnId, goalLease) {
        reads.push({ method, route, body, turnId, goalLease });
        return { result: { source: { ...source, version } } };
      } },
    });
    const entry = { turn: { turnId: 'goal:review:2' }, sessionId: 'canvas-chat', canvasId: source.canvasId, goalLease: lease,
      budgetDirectory: directory, generation: { durable: true } };
    const infer = (part = evidence) => dispatch.runWithBudget(entry, () => fetch(`${base}/v1/chat/completions`, {
      method: 'POST',
      body: JSON.stringify({ model: modelId, messages: [
        { role: 'assistant', tool_calls: [{ id: 'read', function: { name: 'media_inspect' } }] },
        { role: 'tool', tool_call_id: 'read', content: mediaToolResult({ result: { content: [part] } },
          'media.inspect', { api, modelId }).content.map(item => item.text).join('\n') },
      ] }),
    }), 'goal');
    assert.equal((await infer()).status, 200);
    assert.deepEqual(reads[0], { method: 'POST', route: '/ops/media.overview',
      body: { params: { canvasId: 'canvas', nodeId: 'original', resourceId: 'resource' } }, turnId: undefined, goalLease: lease });
    assert.equal(dispatched[0].messages.at(-1).content.at(-1).type, 'input_audio');
    assert.equal(entry.budget.goal.requests, 1);

    version = 'b'.repeat(64);
    const stale = await infer();
    assert.equal(stale.status, 400);
    assert.match((await stale.json()).error.message, /原卡/);
    const otherCanvas = await infer({ ...evidence, source: { ...source, canvasId: 'other-canvas' } });
    assert.equal(otherCanvas.status, 400);
    assert.equal(reads.length, 2);
    assert.equal(dispatched.length, 1);
    assert.equal(entry.budget.goal.requests, 1);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalBase === undefined) delete process.env.BEEFTV_AGENT_BASE_URL;
    else process.env.BEEFTV_AGENT_BASE_URL = originalBase;
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('media review sends bytes from the leased receipt before the model can choose a locator', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'goal-media-receipt-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const base = 'http://127.0.0.1:4444';
  const model = 'wand-vega-vl-1.0-flash';
  const lease = { goalId: 'goal', taskId: 'review', revision: 2, token: 'lease' };
  const source = { canvasId: 'canvas', nodeId: 'saved-video', resourceId: 'video-resource', version: 'a'.repeat(64) };
  const bytes = Buffer.from('fixture MP4');
  const interval = { ...source, startMs: 0, endMs: 5200 };
  const content = [{ type: 'media', mimeType: 'video/mp4', source: interval, data: bytes.toString('base64'),
    sha256: createHash('sha256').update(bytes).digest('hex') }];
  const imageSource = { ...source, nodeId: 'saved-image', resourceId: 'image-resource', startMs: 0, endMs: 0 };
  const image = { ...content[0], type: 'image', mimeType: 'image/jpeg', source: imageSource };
  const reads = [], requests = [];
  let currentResource = source.resourceId;
  const originalFetch = globalThis.fetch, previousBase = process.env.BEEFTV_AGENT_BASE_URL;
  t.after(() => {
    globalThis.fetch = originalFetch;
    if (previousBase === undefined) delete process.env.BEEFTV_AGENT_BASE_URL;
    else process.env.BEEFTV_AGENT_BASE_URL = previousBase;
  });
  process.env.BEEFTV_AGENT_BASE_URL = base;
  globalThis.fetch = async (_url, options) => {
    requests.push(JSON.parse(options.body));
    return Response.json({ id: 'completion', model, created: 1, choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '已看到港灯。' } }] });
  };
  const dispatch = createModelDispatch({ dataDir: directory, runId: 'runtime', api: 'openai-completions', modelId: model,
    turnBudgetContext: new AsyncLocalStorage(),
    ops: { async opsRequest(_method, route, { params }, _signal, turnId, goalLease) {
      reads.push({ route, params, turnId, goalLease });
      if (params.resourceId === imageSource.resourceId) return { result: {
        source: imageSource, durationMs: 0, hasVideo: true, image: { view: 'preview' }, content: [image],
      } };
      return { result: route.endsWith('overview') ? { source: { ...source, resourceId: currentResource }, durationMs: 5200, hasVideo: true }
        : { source: interval, content } };
    } },
  });
  const entry = { turn: { turnId: 'goal:review:2' }, canvasId: 'canvas', goalLease: lease, budgetDirectory: directory,
    goalMediaReceipts: [
      { id: 'light-image', nodeId: imageSource.nodeId, resourceId: imageSource.resourceId },
      { id: 'light-video', nodeId: source.nodeId, resourceId: source.resourceId },
    ] };
  const infer = () => dispatch.runWithBudget(entry, () => fetch(`${base}/v1/chat/completions`, {
    method: 'POST', body: JSON.stringify({ model, stream: true, max_tokens: 2000, messages: [{ role: 'user', content: '核对原片' }] }),
  }), 'goal');
  const response = await infer();
  assert.match(response.headers.get('content-type'), /text\/event-stream/u);
  assert.match(await response.text(), /已看到港灯/u);
  assert.deepEqual(reads, [
    { route: '/ops/media.overview', params: { canvasId: 'canvas', nodeId: imageSource.nodeId, resourceId: imageSource.resourceId }, turnId: undefined, goalLease: lease },
    { route: '/ops/media.overview', params: { canvasId: 'canvas', nodeId: source.nodeId, resourceId: source.resourceId }, turnId: undefined, goalLease: lease },
    { route: '/ops/media.inspect', params: { canvasId: 'canvas', nodeId: source.nodeId, resourceId: source.resourceId, expectedVersion: source.version, startMs: 0, endMs: 5200, mode: 'video' }, turnId: undefined, goalLease: lease },
  ]);
  assert.equal(requests[0].stream, false);
  assert.ok(requests[0].max_tokens > 2000);
  assert.deepEqual(requests[0].messages.at(-1).content.at(-1),
    { type: 'video_url', video_url: { url: `data:video/mp4;base64,${content[0].data}` } });
  currentResource = 'different';
  assert.equal((await infer()).status, 400);
  assert.equal(requests.length, 1);
});

test('a transport retry cannot consume the shared slots of the reviewer and joint gate', async t => {
  const previous = process.env.BEEFTV_AGENT_EVAL_REMAINING;
  t.after(() => {
    if (previous === undefined) delete process.env.BEEFTV_AGENT_EVAL_REMAINING;
    else process.env.BEEFTV_AGENT_EVAL_REMAINING = previous;
  });
  process.env.BEEFTV_AGENT_EVAL_REMAINING = '4';
  let calls = 0;
  const { dispatch, entry, ledger, send } = geminiTextDispatch(t, async () => {
    calls++;
    return busyGemini();
  });
  const reserves = createProjectReserves();
  const [draft] = reserves.refresh([{ lease: { goalId: 'g', taskId: 'a' }, requestFloors: { a: 2, gate: 1 } }]);
  await dispatch.runWithBudget(entry, () => reserves.run(draft, entry.budget.goal, async () => {
    entry.budget.goal.reserveReview = true;
    await assert.rejects(send(), { reason: 'goal_request_budget_exhausted' });
    assert.equal(entry.budget.goal.sharedRemaining(), 1);
  }), 'goal');
  assert.equal(calls, 2);
  assert.equal(dispatch.sharedRemaining(), 2);
  assert.equal(entry.budget.goal.requests, 2);
  assert.equal(ledger().length, 2);
});
