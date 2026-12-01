import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { mediaToolResult } from './media-content.mjs';
import { createModelDispatch } from './model-dispatch.mjs';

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
