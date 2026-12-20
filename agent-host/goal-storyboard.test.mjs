import assert from 'node:assert/strict';
import test from 'node:test';
import { requireBoundStoryboards } from './goal-storyboard.mjs';
import { checkGoalDraft, normalizeGoalAcceptance } from './goal-rule-checks.mjs';
import { parseScriptGoalDraft } from './goal-delivery.mjs';
import { localStoryboardDraftFormat } from './goal-specialist.mjs';
import { createGoalExtensions } from './goal-extensions.mjs';

const rows = [{ durationSeconds: 5, plotDescription: '灯亮起', camera: '固定近景' }];
const storyboard = { id: 'storyboard', title: '分镜', deliveryKind: 'script', version: 2, output: JSON.stringify({ rows }),
  status: 'completed', reviewHistory: [{ version: 2, approved: true, source: 'reviewer' }] };
const ref = { nodeId: 'script-node', kind: 'script', revision: 2 };
const savedNode = { id: ref.nodeId, type: 'script', metadata: { storyboard: { rows } } };

test('a combined shot group is reviewed once as a single video and cannot be resubmitted through API in native mode', async () => {
  const rows = [{ durationSeconds: 2, plotDescription: '灯亮起' }, { durationSeconds: 3, plotDescription: '演员入场' }];
  const videoNodeId = 'group-video';
  const board = { ...savedNode, metadata: { storyboard: { rows: rows.map(row => ({ ...row, videoNodeId })) } } };
  const active = { turnId: 'turn', goalTeam: { tasks: [
    { ...storyboard, output: JSON.stringify({ rows }), deliveryRef: ref },
    { id: 'clip', media: { kind: 'video', nodeId: videoNodeId }, dependsOn: [storyboard.id] },
  ] } };
  const entry = { superAgent: true, turn: { turnId: 'turn', updatedNodeIds: [board.id] } };
  const goal = createGoalExtensions({ entry, canvasId: 'canvas', state: async () => ({ active }),
    update: async (_, mutate) => mutate({ active }), readCanvas: async () => ({ revision: 5, nodes: [board] }) });
  const draft = { kind: 'video', nodeIds: [videoNodeId] };
  const propose = specialist => goal.beforeCanvasWrite('canvas.generation.propose', draft, undefined, specialist);
  await assert.rejects(propose(), /goal_team_run/);
  assert.deepEqual(active.goalProposalHandoff.targets, [{ kind: 'video', nodeId: videoNodeId }]);
  assert.equal(await propose({ taskId: 'clip' }), 5);
  board.metadata.storyboard.rows[1].plotDescription = '不同的镜头';
  await assert.rejects(propose({ taskId: 'clip' }), /验收/);
  entry.input = { nativeMedia: { video: { model: 'local-video' } } };
  await goal.beforeCanvasWrite('canvas.script.prepare', { nodeId: board.id, combineVideo: true });
  await assert.rejects(goal.beforeCanvasWrite('canvas.script.prepare', { combineVideo: true, video: { model: 'api' } }), /省略 video/);
  await assert.rejects(propose({ taskId: 'clip' }), /本机渠道/);
});

test('a proposal requires the current approved version and matching rows in the current canvas', () => {
  const bound = { ...storyboard, deliveryRef: ref };
  const video = { id: 'video', media: { nodeId: 'video-node' }, dependsOn: ['storyboard'] };
  const scope = { mediaNodeIds: ['video-node'] };
  const unrelatedVideo = { id: 'other', media: { nodeId: 'other-node' }, dependsOn: [] };
  for (const item of [undefined, storyboard, { ...bound, deliveryRef: { ...ref, revision: 1 } }, { ...bound, status: 'failed' }]) {
    assert.throws(() => requireBoundStoryboards([item ?? { ...storyboard, status: 'pending' }, video], [savedNode], scope), /验收/);
  }
  for (const nodes of [[], [{ ...savedNode, metadata: { storyboard: { rows: [{ ...rows[0], camera: '手持' }] } } }]]) {
    assert.throws(() => requireBoundStoryboards([bound, video], nodes, scope), /验收/);
  }
  assert.doesNotThrow(() => requireBoundStoryboards([bound, video], [savedNode], scope));
  assert.throws(() => requireBoundStoryboards([storyboard, video, unrelatedVideo], [savedNode], { mediaNodeIds: ['video-node'] }), /验收/);
  assert.doesNotThrow(() => requireBoundStoryboards([storyboard, video, unrelatedVideo], [savedNode], { mediaNodeIds: ['other-node'] }));
});

test('ordered durations and exact dialogue are checked even when the total duration matches', () => {
  const storyboard = { shotDurations: [4, 5, 6], exactDialogue: [{ shot: 2, text: '先把钥匙放下。' }] };
  const acceptance = normalizeGoalAcceptance({ storyboard, timecodes: { totalSeconds: 15 } });
  const rows = [{ durationSeconds: 4 }, { durationSeconds: 5, dialogue: '先把钥匙放下。' }, { durationSeconds: 6 }];
  assert.deepEqual(checkGoalDraft('', acceptance, { rows }), []);
  const swapped = [rows[1], { ...rows[0], dialogue: '先把钥匙放下' }, rows[2]];
  assert.equal(checkGoalDraft('', acceptance, { rows: swapped }).length, 3);
});

test('structured storyboard length counts authored characters, excluding serialized field names and punctuation', () => {
  const text = JSON.stringify({ rows });
  assert.deepEqual(checkGoalDraft(text, { minChars: 7, maxChars: 7 }, { rows }), []);
  assert.match(checkGoalDraft(text, { maxChars: 6 }, { rows })[0], /7 个字符/);
});

test('canvas generates its own shot numbers and row IDs without trusting asset IDs in draft rows', () => {
  const numbered = { ...rows[0], id: 'generated-by-model', shotNumber: 99 };
  assert.deepEqual(parseScriptGoalDraft(JSON.stringify({ rows: [numbered] })), rows);
  assert.throws(() => parseScriptGoalDraft(JSON.stringify({ rows: [{ ...numbered, videoNodeId: 'another-node' }] })), /videoNodeId/);
});

test('local structured mode uses the shot count and required fields without constraining unrelated channels', () => {
  const model = { api: 'openai-completions', id: 'qwen3-local', baseUrl: 'http://127.0.0.1:8081/v1' };
  const brief = { deliverable: { phase: 'work', kind: 'script' }, acceptance: [{ rules: {
    requiredFields: ['camera'], storyboard: { shotDurations: [4, 5, 6] },
  } }] };
  const schema = localStoryboardDraftFormat(model, brief, []).json_schema.schema.properties.rows;
  assert.equal(schema.minItems, 3);
  assert.equal(schema.maxItems, 3);
  assert.ok(schema.prefixItems[0].required.includes('camera'));
  assert.equal(schema.prefixItems[0].additionalProperties, false);
  assert.equal(localStoryboardDraftFormat({ ...model, baseUrl: 'https://api.example.test/v1' }, brief, []), undefined);
});

test('local structured mode constrains only the exact shot requirements supplied by the user', () => {
  const model = { api: 'openai-completions', id: 'qwen3-local', baseUrl: 'http://127.0.0.1:8081/v1' };
  const brief = { deliverable: { phase: 'work', kind: 'script' }, acceptance: [{ rules: {
    requiredFields: ['camera'], storyboard: { shotDurations: [4, 5, 6], exactDialogue: [{ shot: 2, text: '先把钥匙放下。' }] },
  } }] };
  const { prefixItems } = localStoryboardDraftFormat(model, brief, []).json_schema.schema.properties.rows;
  assert.deepEqual(prefixItems.map(item => item.properties.durationSeconds.const), [4, 5, 6]);
  assert.equal(prefixItems[1].properties.dialogue.const, '先把钥匙放下。');
  assert.ok(prefixItems[1].required.includes('dialogue'));
  assert.equal(prefixItems[0].properties.dialogue.const, undefined);
  assert.ok(prefixItems.every(item => item.required.includes('camera') && !item.properties.plotDescription.const));
});
