import { AsyncLocalStorage } from 'node:async_hooks';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from 'bun:test';
import { createModelDispatch } from './model-dispatch.mjs';
import { canInspect } from './goal-planning.mjs';

const base = 'https://catstv-local-model.invalid/v1';
const modelId = 'gemini-fixture';

async function withRuntime(runtime, run, answer = () => '收到') {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'local-dispatch-'));
  const env = { CATSTV_AGENT_BASE_URL: base, CATSTV_AGENT_API_KEY: 'fixture', CATSTV_AGENT_LOCAL_RUNTIME: runtime,
    CATSTV_AGENT_GOAL_REVIEWER_MODEL: 'reviewer-fixture' };
  const original = Object.keys(env).map(key => [key, process.env[key]]);
  const originalFetch = globalThis.fetch;
  try {
    Object.assign(process.env, env);
    const requests = [];
    const entry = { sessionId: 'session', canvasId: 'canvas', budgetDirectory: dataDir,
      turn: { turnId: 'active' }, generation: { durable: true }, input: { turnId: 'active', userText: '原始文字' } };
    globalThis.fetch = async () => { throw new Error('unexpected external request'); };
    const dispatch = createModelDispatch({ dataDir, modelId, runId: 'fixture', api: 'openai-completions',
      turnBudgetContext: new AsyncLocalStorage(), ops: { async opsRequest(...args) {
        requests.push(args);
        return { text: answer(args[6]) };
      } } });
    await dispatch.initialize();
    expect(dispatch.reason).toBe('');
    const models = dispatch.getModels(entry);
    const send = (extraMessages = []) => dispatch.runWithBudget(entry, () => fetch(base + '/chat/completions', {
      method: 'POST', body: JSON.stringify({ model: modelId, stream: true, messages: [
        { role: 'system', content: 'private' }, ...extraMessages, { role: 'user', content: 'augmented' },
      ] }),
    }));
    await run({ models, entry, requests, send, dispatch });
  } finally {
    globalThis.fetch = originalFetch;
    for (const [key, value] of original) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}

test('both Pi models use the actual local input capabilities, even when the model catalogue defaults to images', async () => {
  for (const [runtime, accepted] of [['antigravity', ['text']], ['gemini-web', ['text']], ['codex', ['text', 'image']]]) {
    await withRuntime(runtime, async ({ models, entry }) => {
      for (const id of [modelId, entry.reviewerModelRef.modelId]) {
        const selected = models.getModel('catstv', id);
        expect(selected.input).toEqual(accepted);
        expect(canInspect(selected, 'image')).toBe(runtime === 'codex');
        expect(canInspect(selected, 'video')).toBe(false);
        expect(canInspect(selected, 'audio')).toBe(false);
      }
    });
  }
});

test('only goal work can use the explicitly registered local reviewer', async () => {
  for (const runtime of ['codex', 'antigravity']) {
    await withRuntime(runtime, async ({ models, entry, requests, dispatch }) => {
      const reviewer = models.getModel('catstv', entry.reviewerModelRef.modelId);
      const context = { messages: [{ role: 'user', content: '独立检查这段文案', timestamp: 1 }] };
      const review = () => models.streamSimple(reviewer, context, { maxRetries: 0 }).result();
      expect((await review()).stopReason).toBe('error');
      expect(requests).toHaveLength(0);
      const result = await dispatch.runWithBudget(entry, review, 'goal');
      expect(result.stopReason).toBe('stop');
      expect(requests).toHaveLength(1);
      expect(requests[0][2]).toMatchObject({ model: 'reviewer-fixture', provider: runtime });
      const wrong = await dispatch.runWithBudget(entry, () => fetch(base + '/chat/completions', {
        method: 'POST', body: JSON.stringify({ model: 'unknown', messages: context.messages, stream: true }),
      }), 'goal');
      expect(wrong.ok).toBe(false);
      expect(requests).toHaveLength(1);
    });
  }
});

test('the browser channel only uses an attachment-free composer message belonging to the active turn', async () => {
  await withRuntime('gemini-web', async ({ entry, requests, send }) => {
    expect((await send()).ok).toBe(true);
    expect(requests[0][2]).toEqual({ provider: 'gemini-web', model: modelId, prompt: '原始文字' });
    expect(requests[0][4]).toEqual(entry.turn.turnId);
    expect(requests[0][5]).toBeUndefined();
    entry.input.turnId = 'different';
    expect((await send()).ok).toBe(false);
    entry.input.turnId = 'active';
    entry.input.attachments = [{ type: 'image' }];
    expect((await send()).ok).toBe(false);
    expect(requests).toHaveLength(1);
  });
});

test('a switch to the browser channel never tries to authorize or restore previous media', async () => {
  await withRuntime('gemini-web', async ({ requests, send }) => {
    const response = await send([
      { role: 'assistant', tool_calls: [{ id: 'previous', function: { name: 'media_inspect' } }] },
      { role: 'tool', tool_call_id: 'previous', content: 'CATSTV_MEDIA_REF_V1:{"file":"private"}' },
    ]);
    expect(response.ok).toBe(true);
    expect(requests).toHaveLength(1);
    expect(requests[0][1]).toBe('/assistant/runtime/local-inference');
    expect(requests[0][2]).toEqual({ provider: 'gemini-web', model: modelId, prompt: '原始文字' });
  });
});

test('the actual Pi stream cannot restore a removed tool, nor replay it after a protocol failure', async () => {
  const tool = name => ({ name, description: 'fixture', parameters: { type: 'object', properties: {} } });
  const context = { messages: [
    { role: 'system', content: 'settings', toolsAdded: [tool('canvas_get'), tool('canvas_write')], timestamp: 1 },
    { role: 'system', content: 'read only', toolsRemoved: [{ name: 'canvas_write' }], timestamp: 2 },
    { role: 'user', content: '检查画布', timestamp: 3 },
  ] };
  const removed = '{"tool":"canvas_write","arguments":{"text":"private-argument"}}';
  for (const reply of [removed, '尝试读取画布。\n' + removed]) {
    await withRuntime('codex', async ({ models, requests, entry, dispatch }) => {
      const selected = models.getModel('catstv', modelId);
      const message = await models.streamSimple(selected, context, { maxRetries: 0 }).result();
      expect(requests).toHaveLength(1);
      const { availableCatsTVTools } = JSON.parse(requests[0][2].prompt.split('\n').at(-1));
      expect(availableCatsTVTools.map(spec => spec.name)).toEqual(['canvas_get']);
      expect(message.stopReason).toBe('error');
      expect(message.content.some(part => part.type === 'toolCall')).toBe(false);
      expect(JSON.stringify(message)).not.toContain('private-argument');
      expect(entry.budget.failure.reason).toBe(reply === removed ? 'local_model_tool_unavailable' : 'local_model_tool_format');
      expect(entry.budget.requests).toBe(1);
      expect(dispatch.status().requests.dispatched).toBe(1);
    }, events => {
      for (const part of reply.split('\n')) events.onAnswerDelta(part);
      return reply;
    });
  }
});
