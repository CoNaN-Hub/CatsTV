import assert from 'node:assert/strict';
import { test } from 'node:test';
import { summarizeGoalDrafts } from './super-agent-eval.mjs';

test('draft accounting deduplicates carried history and keeps manual edits out of author attempts', () => {
  const drafts = [{ version: 1, approved: false }, { version: 2, approved: true }];
  const original = { id: 'story', version: 2, status: 'completed', reviewHistory: drafts };
  const edited = { ...original, version: 3, reviewHistory: [...drafts, { version: 3, approved: true }] };
  const end = (tasks, goalRevision) => ({ end: { goalTeam: { tasks }, goalRevision } });
  assert.deepEqual(summarizeGoalDrafts([end([original]), end([original]), end([edited, {
    id: 'video', version: 1, status: 'completed', media: { kind: 'video' },
  }], { editedNode: { taskId: 'story' } }), end([edited])]),
  { firstPass: false, draftAttempts: 2, reworkCount: 1 });
  assert.deepEqual(summarizeGoalDrafts([]), { firstPass: null, draftAttempts: null, reworkCount: null });
});

import { runScenario, waitForProject, evaluateCase } from './super-agent-eval.mjs';

const turn = { turnId: 'start', sessionId: 'session', goalProjectId: 'goal' };
const receipt = { id: 'goal', canvasId: 'canvas', sessionId: 'session', sourceTurnId: 'start', planVersion: 1,
  status: 'completed', summaryStatus: 'completed', tasks: [{ id: 'card', kind: 'text', status: 'completed',
    output: { text: 'hello', nodeId: 'saved', review: { approved: true } } }] };

test('waits for actual project and summary before checking saved version and qualitative review', async () => {
  const scenario = { id: 'test', turns: [{ id: 'draft', message: 'hello', qualitative: '自然',
    deliveries: [{ id: 'card', kind: 'text', labels: [], literals: ['hello'] }] }] };
  let polls = 0;
  const evidence = await runScenario(async (route, body) => {
    if (body?.create) return { nodes: [] };
    if (route.endsWith('/chat')) return JSON.stringify({ type: 'turn_end', ...turn });
    if (route.endsWith('/goals/goal')) {
      polls++;
      return { code: 0, data: { ...receipt, summaryStatus: polls === 1 ? 'pending' : 'completed' } };
    }
    assert.equal(polls, 2);
    return { nodes: [{ id: 'saved', type: 'text', metadata: { content: 'hello' } }] };
  }, scenario, 'canvas', {});
  const grade = () => evaluateCase(scenario, evidence, { measure: () => ({}) }, 'case').status;
  assert.equal(grade(), 'unchecked');
  delete scenario.turns[0].qualitative;
  assert.equal(grade(), 'pass');
  evidence.canvas.nodes[0].metadata.content = 'changed';
  assert.equal(grade(), 'fail');
});

test('rejects unrelated receipts and bounds waiting for an unfinished goal', async () => {
  const get = patch => async () => ({ code: 0, data: { ...receipt, ...patch } });
  for (const patch of [{ canvasId: 'other' }, { sessionId: 'other' }, { sourceTurnId: 'other' }]) {
    await assert.rejects(waitForProject(get(patch), 'canvas', turn), /eval_project_invalid/);
  }
  await assert.rejects(waitForProject(get({ status: 'running' }), 'canvas', turn, { timeout: 0, interval: 0 }), /eval_project_timeout/);
});
