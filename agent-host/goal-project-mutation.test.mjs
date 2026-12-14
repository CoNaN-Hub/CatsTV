import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAssistantMessageEventStream, getCurrentTools } from '@earendil-works/pi-ai';
import { createGoalProjectRuntime } from './goal-project-runtime.mjs';
import { streamGoalSummary } from './goal-project-summary.mjs';
import { modelFixture } from './test-support/durable-model-switch-probe.mjs';

const model = { id: 'fixture', api: 'openai-completions', provider: 'fixture' };
const authorTool = 'goal_request_prerequisite';
const requestArgs = {
  reason: '缺少当地天气记录', resumeHint: '把天气记录写进口播',
  tasks: [{ id: 'weather', title: '天气记录', kind: 'analysis', instruction: '核对天气记录' }],
};

function response(content, stopReason = 'stop') {
  const stream = createAssistantMessageEventStream();
  stream.push({ type: 'done', reason: stopReason, message: { role: 'assistant', ...model, stopReason, content, timestamp: Date.now() } });
  return stream;
}

function textReply(text) {
  return response([{ type: 'text', text }]);
}

function requestMaterials() {
  return response([{ type: 'toolCall', id: 'weather-call', name: authorTool, arguments: requestArgs }], 'toolUse');
}

function job(id, revision = 1, extra = {}) {
  return { runId: `goal:${id}:${revision}`, canvasId: 'canvas', sessionId: 'session', goal: '制作口播',
    lease: { goalId: 'goal', taskId: id, token: `lease-${id}-${revision}`, revision },
    task: { id, title: id, instruction: '核对依据', kind: 'analysis', dependsOn: [] }, inputs: {}, ...extra };
}

function startRuntime(t, { serve, dispatch, durable, followTurn, readLiveCanvas, sharedRemaining }) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'beeftv-mutation-'));
  const models = { getModel: () => model, streamSimple: (_model, context) => dispatch(context) };
  const runtime = createGoalProjectRuntime({
    dataDir, readLiveCanvas, getDurable: () => durable, followTurn,
    ops: {
      buildTools: () => [],
      opsRequest: (method, route, body, signal, turnId) => {
        assert.equal(method, 'POST');
        return serve(route.replace('/assistant/runtime/', ''), body, signal, turnId);
      },
    },
    modelDispatch: {
      sharedRemaining,
      getModels: () => models, getModelRef: () => ({ provider: 'fixture', modelId: 'fixture' }),
      runWithBudget(entry, execute) { entry.budget = {}; return execute(); },
    },
  });
  t.after(() => { runtime.stop(); fs.rmSync(dataDir, { recursive: true, force: true }); });
  return runtime;
}

function review(brief, tools) {
  assert.ok(!tools.some(tool => tool.name === authorTool), 'reviewers must never receive the request tool');
  return textReply(JSON.stringify({ checks: brief.acceptance.map(({ id }) => ({ id, status: 'pass', evidence: brief.deliverable.draft })) }));
}

test('author requests prerequisite through Pi, releases its slot, then resumes with accepted inputs and a fresh receipt', { timeout: 6000 }, async t => {
  t.mock.method(console, 'error', () => {});
  const ready = [job('caller'), job('parallel')];
  const events = [], finished = new Map();
  const done = Promise.withResolvers();
  const siblingStarted = Promise.withResolvers();
  const releaseSibling = Promise.withResolvers();
  let summaryClaimed = false, attempts = 0, firstRequestKey, summaryReply;
  const weather = '天候记录为小雨。';
  const sibling = '并行资料已核对。';
  const reunited = '口播按小雨天气设置。';
  const runtime = startRuntime(t, {
    readLiveCanvas: async entry => {
      const revision = entry.turn.turnId === 'goal:caller:2' ? 2 : 1;
      return { revision, nodes: [
        { id: 'voice', type: 'text', title: '项目记忆：口播', metadata: { content: revision === 1 ? '语气：轻快' : '语气：严肃' } },
        { id: 'unused', type: 'text', title: '项目记忆：餐桌', metadata: { content: '材质：木头' } },
      ] };
    },
    async serve(route, body) {
      switch (route) {
        case 'goals/claim':
          return ready.splice(0, body.limit);
        case 'goals/request-prerequisite':
          assert.deepEqual(body.lease, job('caller').lease);
          assert.equal(body.reason, requestArgs.reason);
          assert.equal(body.resumeHint, requestArgs.resumeHint);
          assert.deepEqual(body.tasks, [{ ...requestArgs.tasks[0], deliverToCanvas: false }]);
          await siblingStarted.promise;
          if (++attempts === 1) {
            firstRequestKey = body.idempotencyKey;
            ready.push(job('weather'));
            throw new TypeError('lost response after committing graph');
          }
          assert.equal(body.idempotencyKey, firstRequestKey);
          events.push('requeued');
          return { id: 'goal' };
        case 'goals/checkpoint':
          assert.notEqual(body.lease.token, 'lease-caller-1');
          return {};
        case 'goals/finish': {
          const { lease, output, failure } = body;
          assert.notEqual(lease.token, 'lease-caller-1');
          assert.equal(failure, undefined);
          finished.set(lease.taskId, { ...output });
          events.push(`finish:${lease.taskId}`);
          if (lease.taskId === 'weather') {
            ready.push(job('caller', 2, {
              inputs: { weather: output, earlier: { text: '已验收的上游。' } },
              checkpoint: { resumeHint: requestArgs.resumeHint, prerequisiteIds: ['weather'] },
            }));
            releaseSibling.resolve();
          }
          return {};
        }
        case 'goals/summary/claim':
          if (summaryClaimed || finished.size !== 3) return [];
          summaryClaimed = true;
          return [{ id: 'goal', canvasId: 'canvas', sessionId: 'session', summaryTurnId: '0123456789abcdef', summaryClaimedAt: 'now',
            tasks: [...finished].map(([id, output]) => ({ id, title: id, status: 'completed', output })) }];
        case 'goals/summary/verify':
        case 'turns':
          return {};
        case 'goals/summary/complete':
          assert.equal(body.failed, false);
          assert.equal(body.deferred, undefined);
          done.resolve();
          return {};
        default: assert.fail(`unexpected ${route}`);
      }
    },
    dispatch({ messages }) {
      const brief = JSON.parse(messages.find(message => message.role === 'user').content);
      if (brief.deliverable.title === 'caller') {
        assert.match(brief.projectMemory.memory, brief.resumeContext ? /严肃/ : /轻快/);
        assert.doesNotMatch(brief.projectMemory.memory, /木头/);
      }
      const tools = getCurrentTools(messages);
      if (brief.deliverable.phase === 'review') return review(brief, tools);
      assert.ok(tools.some(tool => tool.name === authorTool));
      switch (brief.deliverable.title) {
        case 'weather':
          assert.deepEqual(events, ['requeued']);
          return textReply(weather);
        case 'parallel':
          siblingStarted.resolve();
          // A live sibling can await its own external work while the freed
          // worker slot is reused by the prerequisite.
          return releaseSibling.promise.then(() => textReply(sibling));
        case 'caller':
          assert.ok(!messages.some(message => message.role === 'toolResult'), 'successful request should end this Pi run');
          if (!brief.resumeContext) return requestMaterials();
          assert.deepEqual(brief.resumeContext, { resumeHint: requestArgs.resumeHint, prerequisiteIds: ['weather'] });
          assert.equal(brief.upstreamRefs.weather.text, weather);
          assert.equal(brief.upstreamRefs.earlier.text, '已验收的上游。');
          assert.ok(events.includes('finish:weather'));
          return textReply(reunited);
        default: assert.fail('unexpected specialist');
      }
    },
    durable: {
      busyState: async () => ({ busy: false }), history: async () => ({ turns: [] }),
      activateSession: async () => ({}),
      submit: async (_entry, payload) => {
        const stream = streamGoalSummary(model, { messages: [{ role: 'user', content: payload.content }] });
        const result = await stream.result();
        summaryReply = result.content[0].text;
        return {};
      },
    },
    followTurn: async () => ({ reply: summaryReply }),
  });
  runtime.wake();
  await done.promise;
  assert.equal(attempts, 2);
  assert.equal(finished.get('parallel').text, sibling);
  assert.equal(finished.get('caller').text, reunited);
  for (const output of [weather, sibling, reunited]) assert.ok(summaryReply.includes(output));
  assert.equal(console.error.mock.callCount(), 0);
});

test('a rejected prerequisite returns the backend reason to the author and allows the same lease to finish', { timeout: 6000 }, async t => {
  const ready = [job('caller')];
  const done = Promise.withResolvers();
  const refusal = 'goal_spawn_depth_exceeded: 补料任务已达到 2 层派生上限';
  let requests = 0;
  const runtime = startRuntime(t, {
    async serve(route, body) {
      switch (route) {
        case 'goals/claim': return ready.splice(0, body.limit);
        case 'goals/summary/claim': return [];
        case 'goals/request-prerequisite':
          requests++;
          throw Object.assign(new Error(refusal), { reason: 'goal_spawn_depth_exceeded' });
        case 'goals/checkpoint': return {};
        case 'goals/finish':
          done.resolve(body);
          return {};
        default: assert.fail(`unexpected ${route}`);
      }
    },
    dispatch({ messages }) {
      const brief = JSON.parse(messages.find(message => message.role === 'user').content);
      const tools = getCurrentTools(messages);
      if (brief.deliverable.phase === 'review') return review(brief, tools);
      const result = messages.findLast(message => message.role === 'toolResult');
      if (!result) return requestMaterials();
      assert.equal(result.isError, false);
      assert.equal(result.content[0].text, refusal);
      return textReply('现有资料可支撑交付，天气仍未核实。');
    },
  });
  runtime.wake();
  const receipt = await done.promise;
  assert.equal(requests, 1);
  assert.deepEqual(receipt.lease, job('caller').lease);
  assert.equal(receipt.failure, undefined);
  assert.equal(receipt.output.text, '现有资料可支撑交付，天气仍未核实。');
});

test('Super Agent calls dynamic mutation in the originating turn and saves the goal reference', { timeout: 6000 }, async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'beeftv-mutate-tool-'));
  let fixture;
  const mutationCalls = [];
  try {
    fixture = await modelFixture(directory, 'fixture', ['fixture'], body => {
      const offered = body.tools?.map(tool => tool.function.name) || [];
      const input = body.messages.findLast(message => message.role === 'user');
      if (!JSON.stringify(input).includes('更新目标工程')) {
        assert.ok(!offered.includes('goal_project_mutate'));
        return { reply: '这是普通会话。' };
      }
      assert.ok(offered.includes('goal_project_mutate'));
      assert.ok(!offered.includes(authorTool));
      return { toolCalls: [{ id: 'mutate', name: 'goal_project_mutate', args: {
        goalId: 'goal', reason: '补入新资料', addTasks: requestArgs.tasks,
        rewireDeps: [{ taskId: 'caller', addDependsOn: ['weather'], removeDependsOn: ['old-weather'] }],
      } }] };
    }, {
      goalProjects: {
        async mutate(entry, spec) {
          mutationCalls.push({ turnId: entry.turn.turnId, spec });
          return { id: spec.goalId, tasks: [{ id: 'caller', kind: 'analysis', title: '口播', revision: 2 }] };
        },
      },
    });
    const entry = await fixture.store.createSession('canvas');
    const regular = await fixture.store.submit(entry, { turnId: 'ordinary', requestId: 'ordinary', content: '看看这张画布' });
    assert.match((await fixture.store.wait(entry, regular)).reply, /普通会话/);
    const request = await fixture.store.submit(entry, {
      turnId: 'mutate-turn', requestId: 'mutate-turn', content: '更新目标工程', userText: '更新目标工程', agentMode: 'super',
    });
    assert.equal((await fixture.store.wait(entry, request)).goalProjectId, 'goal');
    assert.equal(mutationCalls.length, 1);
    assert.equal(mutationCalls[0].turnId, 'mutate-turn');
    assert.match(mutationCalls[0].spec.idempotencyKey, /^[0-9a-f]{64}$/u);
    assert.deepEqual(mutationCalls[0].spec.addTasks, [{ ...requestArgs.tasks[0], deliverToCanvas: false }]);
    assert.deepEqual(mutationCalls[0].spec.rewireDeps, [{ taskId: 'caller', addDependsOn: ['weather'], removeDependsOn: ['old-weather'] }]);
  } finally {
    await fixture?.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('a running project adjustment receives the current task graph and can only mutate the selected project once', { timeout: 6000 }, async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'beeftv-goal-adjust-'));
  let fixture;
  const mutations = [];
  const task = { id: 'script', title: '开场分镜', instruction: '两镜', kind: 'script', status: 'running', dependsOn: ['line'] };
  try {
    fixture = await modelFixture(directory, 'fixture', ['fixture'], body => {
      assert.deepEqual(body.tools?.map(tool => tool.function.name), ['goal_project_mutate']);
      assert.match(JSON.stringify(body.messages), /开场分镜/);
      assert.match(JSON.stringify(body.messages), /两镜/);
      assert.equal(mutations.length, 0);
      return { toolCalls: [{ id: 'adjust', name: 'goal_project_mutate', args: {
        goalId: 'model-chosen-other-goal', reason: '用户改时长', amendTasks: [{ taskId: 'script', instruction: '两镜，每镜 6 秒' }],
      } }] };
    }, { goalProjects: { async mutate(entry, spec) {
      mutations.push(spec);
      return { id: spec.goalId, planVersion: 2, tasks: [task] };
    } } });
    const entry = await fixture.store.createSession('canvas');
    const input = { turnId: 'adjust-turn', requestId: 'adjust-turn', content: '每镜改成 6 秒', userText: '每镜改成 6 秒', agentMode: 'super',
      goalAdjustment: { id: 'selected-goal', goal: '短片', planVersion: 1, tasks: [task] } };
    const result = await fixture.store.wait(entry, await fixture.store.submit(entry, input));
    assert.equal(result.goalProjectId, 'selected-goal');
    assert.equal(result.goalAdjustmentId, 'selected-goal');
    assert.equal((await fixture.store.wait(entry, await fixture.store.submit(entry, input))).goalProjectId, 'selected-goal');
    assert.deepEqual(mutations.map(({ goalId }) => goalId), ['selected-goal']);
    await assert.rejects(fixture.store.submit(entry, { ...input, goalAdjustment: { ...input.goalAdjustment, id: 'another-goal' } }), /submission_request_conflict/);
  } finally {
    await fixture?.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('dispatch checks the current balance after compiling the joint review and preserves exact-fit plans', async t => {
  let remaining = 4;
  const posted = [];
  const runtime = startRuntime(t, { sharedRemaining: () => remaining, serve(route, body) {
    if (route === 'goals/claim') return [];
    posted.push(body);
    return { id: 'g', tasks: body.tasks };
  } });
  const start = () => runtime.projects.start({ turn: { turnId: 't' } }, {
    goal: '分别制作声画方案', tasks: ['摄影', '声音'].map((title, i) => ({ id: 'd' + i, title, kind: 'text', instruction: '成稿' })),
  });
  await assert.rejects(start(), /至少需要 5 次.*剩余 4 次/);
  assert.equal(posted.length, 0);
  remaining++;
  await start();
  assert.equal(posted[0].tasks[2].qualityGate, 'joint-repair');
});

test('a terminal cross-draft brief fits the five-call budget without duplicating review or losing checks', async t => {
  const posted = [];
  const runtime = startRuntime(t, { sharedRemaining: () => 5, serve(route, body) {
    if (route === 'goals/claim') return [];
    posted.push(body);
    return { id: 'g', tasks: body.tasks };
  } });
  const drafts = ['摄影', '拟音'].map((title, i) => ({ id: 'd' + i, title, kind: 'text', instruction: '成稿' }));
  const audit = { id: 'verify', title: '合拍把关', kind: 'analysis', dependsOn: ['d0', 'd1'],
    instruction: '连续性监制。核对两稿的时间线与声画同步。', acceptance: { checks: ['脚步声先出现', '空桥时声音停止'] } };
  const start = extra => runtime.projects.start({ turn: { turnId: 't' } }, {
    goal: '分别制作声画方案', tasks: [...drafts, { ...audit, ...extra }],
  });
  await start({});
  assert.equal(posted[0].tasks.length, 3);
  assert.deepEqual(posted[0].tasks[2], { ...audit, deliverToCanvas: false, qualityGate: 'joint-repair' });
  for (const extra of [{ instruction: '核对两稿后另写一份排期' }, { title: '终审后补写报告' },
    { instruction: '梳理对白「核对两稿的时间线」' }, { instruction: '审查原始素材' }]) {
    await assert.rejects(start(extra), /至少需要 7 次/);
  }
  assert.equal(posted.length, 1);
});
