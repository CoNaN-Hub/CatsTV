import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluateSuperAgentScenario, revisionDiagnostics, resolveSuperAgentScenarios, superAgentScenarios } from './super-agent-scenarios.mjs';

test('selects the configured scenarios and rejects unknown IDs', () => {
  assert.equal(superAgentScenarios.length, 13);
  assert.deepEqual(resolveSuperAgentScenarios('media-pipeline, short-drama-storyboard').map(scenario => scenario.id),
    ['media-pipeline', 'short-drama-storyboard']);
  assert.throws(() => resolveSuperAgentScenarios('short-drama-storyboard,typo'), /typo/);
});

test('scores verified shot constraints from the persisted bound node and separates creative review', () => {
  const [scenario] = resolveSuperAgentScenarios('short-drama-storyboard');
  const rows = [4, 5, 6].map(durationSeconds => ({ durationSeconds, plotDescription: '船靠岸', camera: '固定镜位' }));
  rows[1].dialogue = '先把钥匙放下。';
  const task = {
    id: 'storyboard', version: 1, status: 'completed', output: JSON.stringify({ rows }),
    reviewHistory: [{ version: 1, approved: true, verification: 'verified' }],
    deliveryRef: { nodeId: 'shots', kind: 'script', revision: 1 },
  };
  const end = { turnId: 'runtime-turn', goalTeam: { status: 'completed', tasks: [task] } };
  const canvasAfter = { nodes: [{ id: 'shots', type: 'script', metadata: { storyboard: { rows: structuredClone(rows) } } }] };
  const evidence = { turns: [{ id: 'draft', end, canvasAfter }] };
  const byId = result => Object.fromEntries(result.checks.map(check => [check.id, check.status]));
  assert.equal(byId(evaluateSuperAgentScenario(scenario, evidence))['draft:storyboard:structure'], 'pass');
  assert.equal(byId(evaluateSuperAgentScenario(scenario, evidence))['draft:creative-quality'], 'unavailable');
  canvasAfter.nodes[0].metadata.storyboard.rows[0].durationSeconds = 7;
  const drift = byId(evaluateSuperAgentScenario(scenario, evidence));
  assert.equal(drift['draft:storyboard:binding'], 'fail');
  assert.equal(drift['draft:storyboard:structure'], 'fail');
  delete evidence.turns[0].canvasAfter;
  assert.equal(byId(evaluateSuperAgentScenario(scenario, evidence))['draft:storyboard:structure'], 'unavailable');
});

test('a following heading cannot satisfy an empty required section', () => {
  const [scenario] = resolveSuperAgentScenarios('advertisement-script');
  const evaluate = content => {
    const node = { id: 'ad-node', type: 'markdown', metadata: { content } };
    const task = { id: 'ad', status: 'completed', version: 1, output: content,
      deliveryRef: { nodeId: node.id, kind: 'markdown', revision: 1 }, reviewHistory: [{ version: 1, approved: true }] };
    const end = { turnId: 'ad', goalTeam: { tasks: [task] } };
    const evidence = { turns: [{ id: 'draft', end, canvasAfter: { nodes: [node] } }] };
    return evaluateSuperAgentScenario(scenario, evidence).checks.find(check => check.id === 'draft:ad:structure').status;
  };
  assert.equal(evaluate('## 开场\n折线灯放在桌面。\n## 演示\n手折灯臂，再开暖白。\n## 收束\n桌上只留一本书。'), 'pass');
  assert.equal(evaluate('## 开场\n## 演示\n折线灯开暖白。\n## 收束\n桌上只留一本书。'), 'fail');
});

test('opening a pending media proposal does not give credit for a rendered output', () => {
  const [scenario] = resolveSuperAgentScenarios('media-pipeline');
  const targets = [{ kind: 'video', nodeId: 'video-a', referenceNodeIds: [], parameters: { seconds: '5' } }];
  const order = { status: 'pending', targets };
  const end = { turnId: 'media', proposals: [{ proposalId: 'proposal', order }] };
  const evidence = { turns: [{ id: 'draft', end }] };
  const statuses = () => Object.fromEntries(evaluateSuperAgentScenario(scenario, evidence).checks.map(check => [check.id, check.status]));
  assert.equal(statuses()['media:confirmation-plan'], 'pass');
  assert.equal(statuses()['media:rendered-output'], 'unavailable');
  order.status = 'submitted';
  assert.equal(statuses()['media:confirmation-plan'], 'fail');
});

test('joins manual ground truth to the exact saved text and new revision only', () => {
  const [scenario] = resolveSuperAgentScenarios('manual-edit-recheck');
  const binding = { nodeId: 'notice-node', kind: 'text', revision: 1 };
  const exactCanvas = content => ({ nodes: [{ id: 'notice-node', type: 'text', metadata: { content } }] });
  const first = { id: 'draft', end: { turnId: 'r-initial', goalTeam: { tasks: [{ id: 'notice', version: 1, deliveryRef: binding }] } } };
  const [badFormat, wrongFact, corrected] = scenario.turns.slice(1);
  const history = [];
  const reviewed = (spec, version, source, approved, overrideContent) => {
    const content = overrideContent ?? spec.manualEdit.content;
    history.push({ version, source, approved, verification: approved ? 'verified' : 'failed' });
    const previous = version === 2 ? 'r-initial' : `r-${version - 1}`;
    const end = { turnId: `r-${version}`, goalRevision: { sourceTurnId: previous, taskIds: ['notice'],
      editedNode: { nodeId: 'notice-node', taskId: 'notice' } }, goalTeam: { sourceTurnId: previous, tasks: [{ id: 'notice',
      status: approved ? 'completed' : 'failed', version, manualDraftNeedsReview: !approved,
      deliveryRef: { ...binding, revision: approved ? version : 1 }, reviewHistory: [...history], ...(approved ? { output: content } : {}),
    }] } };
    return { id: spec.id, end, canvasBefore: exactCanvas(content), canvasAfter: exactCanvas(content) };
  };
  const turns = [first, reviewed(badFormat, 2, 'rules', false), reviewed(wrongFact, 3, 'reviewer', false),
    reviewed(corrected, 4, 'reviewer', true)];
  const evaluated = evaluateSuperAgentScenario(scenario, { turns });
  assert.deepEqual(evaluated.prechecks.map(({ eligible, intercepted }) => [eligible, intercepted]), [[true, true], [true, false], [true, false]]);
  assert.deepEqual(evaluated.qa.map(({ humanVerdict, qaVerdict }) => [humanVerdict, qaVerdict]),
    [['fail', null], ['fail', 'fail'], ['pass', 'pass']]);

  turns[3].canvasBefore = exactCanvas(`${corrected.manualEdit.content}（未核对的额外文字）`);
  const mismatch = evaluateSuperAgentScenario(scenario, { turns });
  assert.deepEqual(mismatch.qa.map(({ humanVerdict, qaVerdict }) => [humanVerdict, qaVerdict]).at(-1), [null, null]);
  assert.equal(mismatch.checks.find(check => check.id === `${corrected.id}:manual-review`).status, 'fail');
});

test('revision diagnostics isolate stale timing without publishing user content or node IDs', () => {
  const [scenario] = resolveSuperAgentScenarios('revision-rework');
  const turns = scenario.turns.map(({ id }, i) => ({
    id, end: { goalTeam: { tasks: [{ id: 'cue', version: i + 1, deliveryRef: { nodeId: 'private-id', revision: 1 } }] } },
    canvasAfter: { nodes: [{ id: 'private-id', metadata: { content: '首响：第 8 秒 private-content' } }] },
  }));
  const diagnostic = revisionDiagnostics(scenario, { turns });
  assert.deepEqual(diagnostic[0].tasks[0].literals, [true]);
  assert.deepEqual(diagnostic[1].tasks[0].literals, [false]);
  assert.equal(diagnostic[1].tasks[0].originalNode, true);
  assert.equal(diagnostic[1].tasks[0].bound, 1);
  assert.doesNotMatch(JSON.stringify(diagnostic), /private-/);
  turns[0].canvasAfter.nodes[0].metadata.content = '首响：第18秒，另有0.8秒延时';
  assert.deepEqual(revisionDiagnostics(scenario, { turns })[0].tasks[0].literals, [false]);
});

test('background recovery distinguishes a group frame from duplicate cards and unverified replay', () => {
  const [scenario] = resolveSuperAgentScenarios('fog-background');
  const tasks = ['light', 'sound', 'recap'].map(id => ({ id, output: { nodeId: id } }));
  const nodes = tasks.map(({ id }) => ({ id, type: 'text', parentId: 'group' }));
  nodes.push({ id: 'group', type: 'frame' });
  const score = resumed => {
    const turn = { id: 'draft', project: { tasks }, resumed, canvasAfter: { nodes } };
    const { checks } = evaluateSuperAgentScenario(scenario, { turns: [turn] });
    return Object.fromEntries(checks.map(item => [item.id, item.status]));
  };
  assert.equal(score(true)['draft:unique-cards'], 'pass');
  assert.equal(score(false)['draft:recovery'], 'fail');
  nodes.push({ id: 'duplicate', type: 'text' });
  assert.equal(score(true)['draft:unique-cards'], 'fail');
});

test('open collaboration requires actual returned help and current reviewed content', () => {
  const [scenario] = resolveSuperAgentScenarios('fog-gap');
  const output = { text: '回声', review: { approved: true } };
  const helper = { id: 'expert_' + 'a'.repeat(20), kind: 'analysis', status: 'completed', requestedByTaskId: 'writer', output };
  const writer = { id: 'writer', kind: 'text', status: 'completed', dependsOn: [helper.id], output: { ...output, nodeId: 'n' } };
  const card = { id: 'n', type: 'text', metadata: { content: output.text } };
  const turn = { id: 'draft', project: { tasks: [writer, helper] }, canvasAfter: { nodes: [card] } };
  const score = () => Object.fromEntries(evaluateSuperAgentScenario(scenario, { turns: [turn] }).checks.map(c => [c.id, c.status]));
  assert.equal(score()['draft:dependencies'], 'pass');
  assert.equal(score()['draft:unique-cards'], 'pass');
  helper.id = 'verify_' + 'a'.repeat(20);
  writer.dependsOn = [helper.id];
  card.metadata.content = '旧稿';
  assert.equal(score()['draft:dependencies'], 'fail');
  assert.equal(score()['draft:unique-cards'], 'fail');
});

test('open fog evaluation uses only current reviewed work and keeps creative judgment pending', () => {
  const run = (id, texts, drift = false) => {
    const [scenario] = resolveSuperAgentScenarios(id);
    const tasks = texts.map((text, i) => ({ kind: 'text', status: 'completed',
      output: { text, nodeId: String(i), review: { approved: true } } }));
    const nodes = tasks.map(({ output }) => ({ id: output.nodeId, type: 'text', metadata: { content: output.text } }));
    if (drift) nodes.at(-1).metadata.content = '已改动';
    tasks.push({ kind: 'analysis', output: { text: '镜头和声音' } });
    const result = evaluateSuperAgentScenario(scenario, { turns: [{ id: 'draft', project: { tasks }, canvasAfter: { nodes } }] });
    return Object.fromEntries(result.checks.map(c => [c.id, c.status]));
  };
  const texts = ['远景中桥上无人。', '录音中脚步渐远。'];
  assert.equal(run('fog-open', texts)['draft:visual-sound'], 'pass');
  assert.equal(run('fog-open', texts)['draft:creative-quality'], 'unavailable');
  assert.equal(run('fog-open', texts, true)['draft:visual-sound'], 'fail');
  assert.equal(run('fog-conflict', texts)['draft:separate-plans'], 'pass');
  assert.equal(run('fog-conflict', texts)['draft:dependencies'], 'fail');
  assert.equal(run('fog-conflict', [texts.join(''), '# ' + texts.join('')])['draft:separate-plans'], 'fail');
  assert.equal(run('fog-conflict', [texts.join('')])['draft:separate-plans'], 'fail');
});
