import assert from 'node:assert/strict';
import test from 'node:test';
import { assertReviewedStoryboardCall, explicitStoryboardRules, finishedStoryboardRequest, requireBoundStoryboards, reviewedStoryboardRequest, saveReviewedStoryboards } from './goal-storyboard.mjs';
import { checkGoalDraft, normalizeGoalAcceptance } from './goal-rule-checks.mjs';
import { parseScriptGoalDraft } from './goal-delivery.mjs';
import { localStoryboardDraftFormat } from './goal-specialist.mjs';

const goal = { turnId: 'turn', agentMode: 'super', userText: '把短剧做成一张 15 秒结构化分镜表。' };
const rows = [{ durationSeconds: 5, plotDescription: '灯亮起', camera: '固定近景' }];
const storyboard = { id: 'storyboard', title: '分镜', deliveryKind: 'script', version: 2, output: JSON.stringify({ rows }),
  status: 'completed', reviewHistory: [{ version: 2, approved: true, source: 'reviewer' }] };
const ref = { nodeId: 'script-node', kind: 'script', revision: 2 };
const savedNode = { id: ref.nodeId, type: 'script', metadata: { storyboard: { rows } } };

test('only a new Super Agent storyboard request enables guided creation', () => {
  assert.equal(reviewedStoryboardRequest(goal), true);
  assert.equal(reviewedStoryboardRequest({ ...goal, userText: '先审核结构化分镜并做成视频。' }), true);
  for (const active of [{ ...goal, agentMode: 'single' }, { ...goal, goalRevision: {} }, { ...goal, permissionMode: 'read-only' },
    { ...goal, userText: '打开已有的结构化分镜表，告诉我总时长。' }, { ...goal, userText: '只做五秒的文字生成视频。' }]) {
    assert.equal(reviewedStoryboardRequest(active), false);
  }
  assert.throws(() => assertReviewedStoryboardCall('canvas.script.prepare', { script: { rows } }), /验收/);
  assert.throws(() => assertReviewedStoryboardCall('canvas.nodes.create', { nodes: [{ type: 'script' }] }), /验收/);
  assert.doesNotThrow(() => assertReviewedStoryboardCall('canvas.nodes.create', { nodes: [{ type: 'video' }] }));
});

test('a proposal requires the current approved version and matching rows in the current canvas', () => {
  const bound = { ...storyboard, deliveryRef: ref };
  const video = { id: 'video', media: { nodeId: 'video-node' }, dependsOn: ['storyboard'] };
  const unrelatedVideo = { id: 'other', media: { nodeId: 'other-node' }, dependsOn: [] };
  for (const item of [undefined, storyboard, { ...bound, deliveryRef: { ...ref, revision: 1 } }, { ...bound, status: 'failed' }]) {
    assert.throws(() => requireBoundStoryboards([item].filter(Boolean), [savedNode]), /验收/);
  }
  for (const nodes of [[], [{ ...savedNode, metadata: { storyboard: { rows: [{ ...rows[0], camera: '手持' }] } } }]]) {
    assert.throws(() => requireBoundStoryboards([bound], nodes), /验收/);
  }
  assert.doesNotThrow(() => requireBoundStoryboards([bound], [savedNode]));
  assert.throws(() => requireBoundStoryboards([storyboard, video, unrelatedVideo], [savedNode], { mediaNodeIds: ['video-node'] }), /验收/);
  assert.doesNotThrow(() => requireBoundStoryboards([storyboard, video, unrelatedVideo], [savedNode], { mediaNodeIds: ['other-node'] }));
});

test('save uses only reviewed rows and retries binding without creating a second node', async () => {
  const task = { ...storyboard };
  const rejected = { ...storyboard, id: 'rejected', status: 'failed' };
  const active = { ...goal, goalTeam: { status: 'failed', tasks: [task, rejected] } };
  const created = new Map();
  let attemptedBinds = 0;
  const options = { active, readCanvas: async () => ({ revision: created.size ? 8 : 7 }),
    record: async (id, write) => (active.goalStoryboardWrites ||= {})[id] = write,
    prepare: async (id, params) => {
      assert.equal(params.expectedRevision, 7);
      assert.deepEqual(params.script, { title: '分镜', rows });
      created.set(id, params);
      return ref.nodeId;
    },
    bind: async delivery => {
      assert.deepEqual(delivery, { taskId: task.id, ...ref });
      if (++attemptedBinds === 1) throw Error('temporarily unavailable');
      task.deliveryRef = ref;
    },
  };
  await assert.rejects(saveReviewedStoryboards(options), /temporarily unavailable/);
  await saveReviewedStoryboards(options);
  await saveReviewedStoryboards(options);
  assert.equal(created.size, 1);
  assert.equal(attemptedBinds, 2);
  assert.equal(task.deliveryRef.revision, 2);
  assert.equal(rejected.deliveryRef, undefined);
});

test('ordered durations and exact dialogue are checked even when the total duration matches', () => {
  const storyboard = explicitStoryboardRules('只用 3 镜，依次为 4、5、6 秒。第二镜对白须逐字为「先把钥匙放下。」。');
  assert.deepEqual(storyboard, { shotDurations: [4, 5, 6], exactDialogue: [{ shot: 2, text: '先把钥匙放下。' }] });
  const acceptance = normalizeGoalAcceptance({ storyboard, timecodes: { totalSeconds: 15 } });
  const rows = [{ durationSeconds: 4 }, { durationSeconds: 5, dialogue: '先把钥匙放下。' }, { durationSeconds: 6 }];
  assert.deepEqual(checkGoalDraft('', acceptance, { rows }), []);
  const swapped = [rows[1], { ...rows[0], dialogue: '先把钥匙放下' }, rows[2]];
  assert.equal(checkGoalDraft('', acceptance, { rows: swapped }).length, 3);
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

test('summarization only starts after a standalone draft is approved and bound', () => {
  const goalTeam = { status: 'completed', tasks: [{ ...storyboard, deliveryRef: ref }] };
  assert.equal(finishedStoryboardRequest({ ...goal, goalTeam }), true);
  assert.equal(finishedStoryboardRequest({ ...goal, goalTeam: { ...goalTeam, tasks: [storyboard] } }), false);
  assert.equal(finishedStoryboardRequest({ ...goal, goalTeam, userText: goal.userText + '随后生成视频。' }), false);
});
