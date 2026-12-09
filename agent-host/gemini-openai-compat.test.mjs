import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { createModels } from '@earendil-works/pi-ai/models';
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai/utils/event-stream';
import { runGoalProjectTask } from './goal-project-worker.mjs';
import { createModelDispatch } from './model-dispatch.mjs';
import { providerRegistration } from './canvas-turn.mjs';
import { createDurableSessionStore } from './durable-session-owner.mjs';

test('official Gemini compatibility sends neither optional OpenAI field', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'beeftv-gemini-compat-'));
  const api = 'openai-completions';
  const modelId = 'gemini-3.5-flash-lite';
  const baseUrl = 'https://generativelanguage.googleapis.com/v1beta/openai';
  const payloads = [];
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.BEEFTV_AGENT_API_KEY;
  process.env.BEEFTV_AGENT_API_KEY = 'test-token';
  globalThis.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input.url;
    assert.equal(url, baseUrl + '/chat/completions');
    const body = JSON.parse(init?.body ?? await input.text());
    payloads.push(body);
    if ('prompt_cache_key' in body || 'store' in body) {
      return Response.json({ error: { message: 'Unknown OpenAI fields' } }, { status: 400 });
    }
    const content = JSON.stringify({ id:'c1',model:modelId,choices:[{index:0,delta:{role:'assistant',content:'ok'},finish_reason:null}] });
    const stop = JSON.stringify({ id:'c1',model:modelId,choices:[{index:0,delta:{},finish_reason:'stop'}] });
    return new Response(`data: ${content}\n\ndata: ${stop}\n\ndata: [DONE]\n\n`, { headers:{'content-type':'text/event-stream'} });
  };
  let store;
  try {
    const runtime = await ModelRuntime.create({ authPath: path.join(dir,'auth.json'), modelsPath: null, refreshOnCreate: false });
    runtime.registerProvider('beeftv', providerRegistration({ api, baseUrl, modelId, maxTokens: 512, contextWindow: 200000 }));
    const models = createModels();
    models.setProvider(runtime.getProvider('beeftv'));
    store = createDurableSessionStore({
      sessionRoot: path.join(dir,'sessions'),
      workspaceRoot: path.join(dir,'workspace'),
      getModels: () => models,
      getModelRef: () => ({ provider: 'beeftv', modelId }),
      buildTools: () => [],
      authorizeTurn: async () => ({ open: true, canvasId: 'c1', permissionMode:'canvas' }),
      settings: { retry: { maxRetries: 0 } },
    });
    const entry = await store.ensureSession('c1');
    const sub = await store.submit(entry,{ turnId:'t1',requestId:'r1',content:'hello',userText:'hello',revisionBefore:1 });
    await store.wait(entry, sub);
    assert.equal(payloads.length, 1);
    assert.deepEqual(Object.keys(payloads[0]).filter(key => ['prompt_cache_key','store'].includes(key)), []);
  } finally {
    await store?.disposeAll();
    globalThis.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.BEEFTV_AGENT_API_KEY;
    else process.env.BEEFTV_AGENT_API_KEY=originalKey;
    fs.rmSync(dir,{recursive:true,force:true});
  }
});

test('official Gemini executes complete tool calls and replays their thought signatures', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'beeftv-gemini-tool-stop-'));
  const baseUrl = 'https://generativelanguage.googleapis.com/v1beta/openai';
  const modelId = 'gemini-3.5-flash-lite';
  const originalFetch = globalThis.fetch;
  const previousBase = process.env.BEEFTV_AGENT_BASE_URL;
  const previousKey = process.env.BEEFTV_AGENT_API_KEY;
  process.env.BEEFTV_AGENT_BASE_URL = baseUrl;
  process.env.BEEFTV_AGENT_API_KEY = 'test-token';
  let executions = 0;
  const requests = [];
  const signature = 'provider-issued-signature';
  globalThis.fetch = async (_input, init) => {
    requests.push(JSON.parse(init.body));
    const chunks = requests.length === 1 ? [
      { index: 0, delta: { role:'assistant', tool_calls: [{ index:0,id:'call_1',type:'function',
        extra_content:{ google:{ thought_signature:signature } }, function:{ name:'fixture',arguments:'{"id":"one"}' } }] }, finish_reason: null },
      { index: 0, delta: {}, finish_reason:'stop' },
    ] : [
      { index: 0, delta: { role:'assistant',content:'Done' }, finish_reason:null },
      { index:0,delta:{},finish_reason:'stop' },
    ];
    const body = chunks.map(choice => 'data: ' + JSON.stringify({ id:'c1',model:modelId,choices:[choice] }) + '\n\n').join('');
    return new Response(body + 'data: [DONE]\n\n', { headers:{'content-type':'text/event-stream'} });
  };
  let store;
  try {
    const dispatch = createModelDispatch({ dataDir: dir, runId: 'runtime', modelId, api:'openai-completions', ops:{},
      turnBudgetContext: new AsyncLocalStorage() });
    await dispatch.initialize();
    assert.equal(dispatch.reason, '');
    store = createDurableSessionStore({
      sessionRoot: path.join(dir,'sessions'), workspaceRoot: path.join(dir,'workspace'),
      getModels: dispatch.getModels, getModelRef: dispatch.getModelRef,
      buildTools: () => [{
        name:'fixture',label:'Fixture',description:'Save one item.',
        parameters:{ type:'object',properties:{ id:{type:'string'} },required:['id'],additionalProperties:false },
        async execute(_id,{id}) {
          assert.equal(id,'one');
          executions++;
          return { content: [{type:'text',text:'Saved'}] };
        },
      }],
      authorizeTurn: async () => ({ open: true, canvasId: 'c1', permissionMode:'canvas' }),
      settings: { retry: { maxRetries: 0 } },
    });
    const entry = await store.ensureSession('c1');
    const sub = await store.submit(entry,{ turnId:'t1',requestId:'r1',content:'call fixture',userText:'call fixture',revisionBefore:1 });
    await store.wait(entry, sub);
    assert.equal(executions, 1);
    assert.equal(requests.length, 2);
    const replay = requests[1].messages.find(message => message.tool_calls?.length);
    assert.equal(replay.tool_calls[0].extra_content?.google?.thought_signature, signature);
  } finally {
    await store?.disposeAll();
    globalThis.fetch = originalFetch;
    if (previousBase === undefined) delete process.env.BEEFTV_AGENT_BASE_URL;
    else process.env.BEEFTV_AGENT_BASE_URL=previousBase;
    if (previousKey === undefined) delete process.env.BEEFTV_AGENT_API_KEY;
    else process.env.BEEFTV_AGENT_API_KEY=previousKey;
    fs.rmSync(dir,{recursive:true,force:true});
  }
});

test('a requested prerequisite is independently reviewed against its own delivery', async () => {
  const instruction = '从「系紧缆绳。」与「查看水位。」里按夜班优先级选一句，只交付原句。';
  const model = { id:'fixture', api:'openai-completions' };
  const models = { streamSimple(current, context) {
    const user = context.messages.find(message => message.role === 'user');
    const brief = JSON.parse(typeof user.content === 'string' ? user.content : user.content[0].text);
    const draft = '系紧缆绳。';
    const review = { checks: [{ id:'requirements', status: brief.goal === instruction ? 'pass' : 'fail',
      evidence: draft, ...(brief.goal === instruction ? {} : { reason:'按父任务审稿，缺少整张交班卡。' }) }] };
    const stream = createAssistantMessageEventStream();
    stream.push({ type:'done', reason:'stop', message:{ role:'assistant', ...current, provider:'fixture',
      stopReason:'stop', content:[{ type:'text', text: brief.deliverable.phase === 'review' ? JSON.stringify(review) : draft }],
      timestamp:Date.now() } });
    return stream;
  } };
  const result = await runGoalProjectTask({ runId:'goal:leaf:1', inputs:[], userRequest:'为交班卡立项、申请补料并写回画布。',
    task:{kind:'analysis',title:'提示语核定',instruction,requestedByTaskId:'parent'} },
    { models, author:model, reviewer:model });
  assert.equal(result.text,'系紧缆绳。');
  assert.equal(result.review.verification,'verified');
});
