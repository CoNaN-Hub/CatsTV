import assert from 'node:assert/strict';
import { test } from 'node:test';
import { projectDrafts, summarizeGoalDrafts } from './super-agent-eval.mjs';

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
  assert.deepEqual(evaluateCase(scenario, evidence, { measure: () => ({}) }, 'case').failedChecks,
    ['draft:card:binding', 'draft:card:structure']);
});

test('rejects unrelated receipts and bounds waiting for an unfinished goal', async () => {
  const get = patch => async () => ({ code: 0, data: { ...receipt, ...patch } });
  for (const patch of [{ canvasId: 'other' }, { sessionId: 'other' }, { sourceTurnId: 'other' }]) {
    await assert.rejects(waitForProject(get(patch), 'canvas', turn), /eval_project_invalid/);
  }
  await assert.rejects(waitForProject(get({ status: 'running' }), 'canvas', turn, { timeout: 0, interval: 0 }), error => {
    assert.equal(error.message, 'eval_project_timeout');
    assert.equal(error.graph[0].status, 'completed');
    assert.doesNotMatch(JSON.stringify(error), /hello|saved/);
    return true;
  });
});

test('missing source binding fails the run and identifies the unexecuted revision', async () => {
  const scenario = { id: 'revision-rework', turns: [
    { id: 'draft', message: 'write' },
    { id: 'revise', revision: { sourceTurnId: 'draft', upstream: 'cue' } },
  ] };
  const evidence = { turns: [{ id: 'draft', end: { turnId: 'draft', goalTeam: { tasks: [{ id: 'cue' }] } } }, { id: 'revise' }] };
  const grade = evaluateCase(scenario, evidence, { measure: () => ({}) }, 'case');
  assert.equal(grade.status, 'fail');
  assert.equal(grade.skippedTurns, 1);
  assert.ok(grade.missing > 0);
});

test('call-open checks actual shot timing and the final line while leaving creative judgment pending', async () => {
  const { resolveSuperAgentScenarios } = await import('./super-agent-scenarios.mjs');
  const [scenario] = resolveSuperAgentScenarios('call-open');
  const rows = [
    { durationSeconds: 40, plotDescription: '林夏回头', audioEffects: '电话铃声' },
    { durationSeconds: 50, plotDescription: '陈默站起', audioEffects: '脚步', dialogue: '陈默：“我一直在门外。”' },
  ];
  const task = { id: 'scene', kind: 'script', status: 'completed', output: { review: { approved: true }, nodeId: 'a', rows } };
  const project = { status: 'completed', summaryStatus: 'completed', tasks: [task] };
  const evidence = { turns: [{ id: 'draft', project, end: { turnId: 'draft-turn' } }],
    canvas: { nodes: [{ id: 'a', type: 'script', metadata: { storyboard: { rows } } }] } };
  const grade = () => evaluateCase(scenario, evidence, { measure: () => ({}) }, 'case');
  assert.deepEqual(grade().failedChecks, []);
  assert.equal(grade().creativeReview, 'unchecked');
  const saved = evidence.canvas.nodes[0].metadata.storyboard;
  saved.rows = rows.map(row => ({ ...row, shotId: 'runtime-id' }));
  assert.deepEqual(grade().failedChecks, []);
  saved.rows[0].dialogue = '未审过的对白';
  assert.deepEqual(grade().failedChecks, ['draft:unique-cards']);
  saved.rows = rows;
  rows[0].durationSeconds--;
  assert.deepEqual(grade().failedChecks, ['draft:timing']);
  rows[0].durationSeconds++;
  rows[1].dialogue += '等等。';
  assert.deepEqual(grade().failedChecks, ['draft:motifs']);
  rows[1].dialogue = '你以为我一直在门外。';
  assert.deepEqual(grade().failedChecks, ['draft:motifs']);
});

test('open diagnostics distinguish a returned answer from a blocked review without exporting private content', async () => {
  const { openTaskGraph } = await import('./super-agent-eval.mjs');
  const tasks = [
    { id: 'private-author', status: 'completed', dependsOn: ['private-answer'], kind: 'script',
      output: { rows: [{ dialogue: 'private-line' }], review: { draftNumber: 2 } } },
    { id: 'private-answer', requestedByTaskId: 'private-author', status: 'completed', kind: 'analysis',
      acceptance: { checks: ['private-rule'] }, output: { review: { approved: true }, text: 'private' } },
    { id: 'private-gate', qualityGate: 'joint-repair', status: 'blocked', failure: 'private-reason' },
    { id: 'private-other', status: 'private-status', qualityGate: 'private-gate', revision: 'private-revision' },
  ];
  const graph = openTaskGraph({ project: { tasks } });
  assert.equal(graph[0].shots, 1);
  assert.equal(graph[0].draft, 2);
  assert.equal(graph[1].returned, true);
  assert.equal(graph[1].criteria, 1);
  assert.equal(graph[2].status, 'blocked');
  assert.equal(graph[2].gate, 'joint-repair');
  assert.doesNotMatch(JSON.stringify(graph), /private/);
});

test('joint diagnostics require full coverage and identify terminal sibling analysis without retaining its content', async () => {
  const { openTaskGraph } = await import('./super-agent-eval.mjs');
  const ids = ['private-one', 'private-two'];
  const output = { missing: [], findings: ids.map(id => ({ id, status: 'pass', quote: 'private-line' })) };
  const tasks = [...ids.map(id => ({ id })), { id: 'private-other', kind: 'analysis', dependsOn: [...ids].reverse(), instruction: 'private' },
    { id: 'private-review', qualityGate: 'joint-repair', dependsOn: ids, status: 'completed', output }];
  const review = () => openTaskGraph({ project: { tasks } })[3];
  assert.equal(review().reviewed, true);
  assert.deepEqual(review().parallelAnalysis, [2]);
  assert.doesNotMatch(JSON.stringify(review()), /private/);
  output.missing.push('private-draft');
  assert.equal(review().missing, 1);
  assert.equal(review().reviewed, false);
  output.missing = [];
  output.findings[1].id = ids[0];
  assert.equal(review().reviewed, false);
});

test('an interrupted or ungrounded judge preserves objective evidence and charges only one attempt', async () => {
  const { reviewEvaluatedCase } = await import('./super-agent-eval.mjs');
  const scenario = { id: 'fog-open', turns: [{ message: '开场' }] };
  const evidence = { turns: [{ project: receipt }] };
  const row = { status: 'unchecked', creativeReview: 'unchecked', checks: { pass: 4, unavailable: 1 }, requestCount: 7 };
  for (const broken of [false, true]) {
    let calls = 7;
    const request = async () => {
      calls++;
      if (broken) throw Error('eval_route_failed');
      return { text: 'invalid' };
    };
    const meter = { drain: async () => {}, measure: () => ({ requestCount: calls }) };
    const result = await reviewEvaluatedCase(row, scenario, evidence, request, meter, 'case', false);
    assert.deepEqual(result.checks, row.checks);
    assert.equal(result.status, 'unchecked');
    assert.equal(result.requestCount, 8);
    assert.equal(result.reasonCode, broken ? 'eval_route_failed' : 'eval_review_incomplete');
    assert.equal(result.creativeChecks.camera, 'unchecked');
  }
});

test('background draft numbers reflect final receipts only, independent of lease revision', () => {
  const task = (draftNumber, extra = {}) => ({ status: 'completed', revision: 9,
    output: { text: 'private', review: { approved: true, draftNumber }, ...extra } });
  const snapshot = tasks => ({ project: { id: 'project', tasks } });
  const last = snapshot([task(1), task(2, { text: undefined, rows: [{}] }), task(1, { canvasEdit: true }),
    task('2'), { ...task(3), qualityGate: 'joint-review' }]);
  assert.deepEqual(projectDrafts([snapshot([task(2)]), last, last]), { first: 1, revised: 1, edited: 1, unknown: 1 });
});

test('lost or regressing CLI counters after review never report the earlier balance', async () => {
  const { codexMeter } = await import('./super-agent-eval.mjs');
  const { summarizeSuperAgentRuns } = await import('./super-agent-report.mjs');
  for (const after of [undefined, 6, 25]) {
    const readings = [7, after];
    const meter = codexMeter(async () => {
      const calls = readings.shift();
      if (calls === undefined) throw new Error('offline');
      return { calls };
    }, 24);
    await meter.drain();
    assert.equal(meter.measure().requestCount, 7);
    await meter.drain();
    assert.equal(meter.stopReason, 'eval_route_failed');
    assert.equal(summarizeSuperAgentRuns([meter.measure()]).requestCount, null);
  }
});
