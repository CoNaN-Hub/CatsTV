import assert from 'node:assert/strict';
import test from 'node:test';
import { createGoalDeliveryTool, pendingCanvasDeliveries } from './goal-delivery.mjs';

const text = '同一段交付文字';
const script = { rows: [{ durationSeconds: 2, plotDescription: '停船', mustHave: ['潮铃'] },
  { durationSeconds: 4.5, plotDescription: '开灯' }] };
const task = (id, output = text, version = 1, approved = true) => ({ id, output, version,
  status: approved ? 'completed' : 'failed', reviewHistory: [{ version, approved }] });
const node = (id, type = 'text', content = text) => ({ id, type, metadata: type === 'script'
  ? { storyboard: { rows: content } } : { content } });

function fixture(tasks, nodes) {
  const doc = { active: { turnId: 'turn', agentMode: 'super', goalTeam: { status: 'completed', tasks } }, turns: [] };
  const entry = { canvasId: 'canvas', turn: { turnId: 'turn' }, generation: {} };
  const progress = [];
  const tool = createGoalDeliveryTool({ entry, state: async () => doc, update: async (_, mutate) => mutate(doc),
    readCanvas: async () => ({ nodes }), authorization: async (_, turnId) => assert.equal(turnId, 'turn') });
  const bind = (...deliveries) => tool.execute('bind', { deliveries }, undefined, { reportProgress: item => progress.push(item) });
  return { bind, doc, progress };
}

test('explicit IDs distinguish identically worded deliverables and support all three node kinds', async () => {
  const rows = script.rows.map((row, index) => ({ id: `row-${index}`, shotNumber: index + 1, dialogue: '', ...row }));
  const tasks = [task('a'), task('b'), { ...task('shots', JSON.stringify(script)), deliveryKind: 'script' }];
  const { bind, progress } = fixture(tasks, [node('text-a'), node('markdown-b', 'markdown'), node('shots', 'script', rows)]);
  const bindings = [{ taskId: 'a', nodeId: 'text-a', kind: 'text', revision: 1 },
    { taskId: 'b', nodeId: 'markdown-b', kind: 'markdown', revision: 1 },
    { taskId: 'shots', nodeId: 'shots', kind: 'script', revision: 1 }];
  await bind(...bindings);
  await bind(...bindings);
  const refs = bindings.map(({ taskId, ...ref }) => ref);
  assert.deepEqual(tasks.map(item => item.deliveryRef), refs);
  assert.deepEqual(progress.at(-1).goalTeam.tasks.map(item => item.deliveryRef), refs);
});

test('stale, unapproved, mismatched and missing nodes cannot partially bind a batch', async () => {
  const tasks = [task('a'), task('b', text, 2), task('c', text, 1, false),
    { ...task('shots', JSON.stringify(script)), deliveryKind: 'script' }];
  const { bind } = fixture(tasks, [node('first'), node('second', 'text', '编辑后的稿'),
    node('shots', 'script', [...script.rows].reverse())]);
  const valid = { taskId: 'a', nodeId: 'first', kind: 'text', revision: 1 };
  for (const bad of [
    { ...valid, taskId: 'b', nodeId: 'second' },
    { ...valid, taskId: 'b', nodeId: 'second', revision: 2 },
    { ...valid, taskId: 'b', nodeId: 'missing', revision: 2 },
    { ...valid, taskId: 'c', nodeId: 'second' },
    { ...valid, taskId: 'shots', nodeId: 'shots', kind: 'script' },
    { ...valid, taskId: 'b', revision: 2 },
  ]) await assert.rejects(bind(valid, bad));
  assert.ok(tasks.every(item => !item.deliveryRef));
});

test('a revised approved deliverable rebinds its original node without changing independent refs', async () => {
  const prior = { nodeId: 'first', kind: 'text', revision: 1 };
  const independent = { nodeId: 'other', kind: 'text', revision: 1 };
  const tasks = [{ ...task('a', text, 2), deliveryRef: prior }, { ...task('color'), deliveryRef: independent }];
  const { bind } = fixture(tasks, [node('first'), node('other'), node('unused')]);
  const actual = { taskId: 'a', nodeId: 'first', revision: 2, kind: 'text' };
  await assert.rejects(bind({ ...actual, nodeId: 'other' }));
  await assert.rejects(bind({ ...actual, nodeId: 'unused' }));
  await bind(actual);
  assert.deepEqual(tasks[0].deliveryRef, { ...prior, revision: 2 });
  assert.equal(tasks[1].deliveryRef, independent);
});

test('a saved script with unreviewed values in omitted draft fields cannot bind', async () => {
  const approved = { ...task('shots', JSON.stringify(script)), deliveryKind: 'script' };
  const { bind } = fixture([approved], [node('shots', 'script', [{ ...script.rows[0], dialogue: '多写的台词' }, script.rows[1]])]);
  await assert.rejects(bind({ taskId: 'shots', nodeId: 'shots', kind: 'script', revision: 1 }), /不一致/);
  assert.equal(approved.deliveryRef, undefined);
});

test('settlement distinguishes approved work from an outstanding canvas binding', async () => {
  const required = { ...task('shots', text, 2), deliveryKind: 'text', deliveryRef: { nodeId: 'shots', kind: 'text', revision: 1 } };
  const other = task('text-only');
  const { doc, bind } = fixture([required, other], [node('shots')]);
  assert.deepEqual(pendingCanvasDeliveries(doc.active).map(item => item.id), ['shots']);
  assert.deepEqual(pendingCanvasDeliveries({ ...doc.active, permissionMode: 'read-only' }), []);
  await bind({ taskId: 'shots', nodeId: 'shots', kind: 'text', revision: 2 });
  assert.deepEqual(pendingCanvasDeliveries(doc.active), []);
});
