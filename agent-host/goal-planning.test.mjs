import test from 'node:test';
import assert from 'node:assert/strict';
import { planGoalTasks } from './goal-planning.mjs';
import { nativeMediaParts } from './media-content.mjs';
import { createHash } from 'node:crypto';

const model = { id: 'fixture', input: ['image'], api: 'openai-completions' };
const still = { id: 'hero', title: '角色', instruction: '红衣', kind: 'image', mediaMode: 'confirm' };
const movie = { id: 'clip', title: '镜头', instruction: '缓推', kind: 'video', mediaMode: 'confirm', dependsOn: ['hero'] };

test('gate only supported sources before consumers and leave independent work alone', () => {
  const plan = planGoalTasks([still, movie, { id: 'copy', kind: 'text' }], [model, model]);
  assert.equal(plan.length, 4);
  assert.equal(plan[3].qualityGate, 'repair');
  assert.deepEqual(plan[1].dependsOn, ['hero', plan[3].id]);
  assert.equal(plan[2].dependsOn, undefined);
  assert.deepEqual(movie.dependsOn, ['hero']);
  assert.deepEqual(planGoalTasks([still], [model], '跳过验收'), [still]);
  assert.deepEqual(planGoalTasks([still], [model, {}]), [still]);
});

test('reuse direct reviews, avoid cycles in a final comparison and respect capacity', () => {
  const gemini = { ...model, id: 'gemini-fixture' };
  const comparison = { id: 'final', kind: 'analysis', dependsOn: ['hero', 'clip'] };
  const review = { id: 'inspect_1', kind: 'analysis', instruction: '看颜色', dependsOn: ['hero'] };
  const plan = planGoalTasks([still, movie, comparison, review], [gemini]);
  assert.equal(plan.length, 5);
  assert.deepEqual(plan[1].dependsOn, ['hero', 'inspect_1']);
  assert.deepEqual(plan[2].dependsOn, ['hero', 'clip', 'inspect_1', 'inspect_2']);
  assert.deepEqual(plan[4].dependsOn, ['clip']);
  assert.equal(planGoalTasks(Array.from({length: 16}, (_,i) => ({...still,id: String(i)})), [model]).length, 16);
});

test('OpenAI-compatible image inspection still refuses audio and video', () => {
  const part = { type: 'image', mimeType: 'image/png', source: {version: '1',resourceId: 'r'}, data: 'YQ==',
    sha256: createHash('sha256').update('a').digest('hex') };
  assert.equal(nativeMediaParts([{part}], model)[1].type, 'image_url');
  assert.throws(() => nativeMediaParts([{part: {...part, mimeType:'video/mp4'}}], model), /unsupported/);
});

test('a single cross-shot review checks all six independent stills without six extra tasks', () => {
  const frames = Array.from({ length: 6 }, (_, i) => ({ ...still, id: 'shot' + i }));
  const audit = { id: 'continuity', kind: 'analysis', instruction: '检查角色一致性', dependsOn: frames.map(t => t.id) };
  const automatic = planGoalTasks(frames, [model], '六张分镜需要保持同一角色的服装一致性');
  assert.equal(automatic.length, 7);
  assert.equal(automatic[6].qualityGate, 'repair');
  assert.deepEqual(automatic[6].dependsOn, audit.dependsOn);
  const tasks = [...frames, audit];
  const plan = planGoalTasks(tasks, [model]);
  assert.equal(plan.length, 7);
  assert.equal(plan[6].qualityGate, 'repair');
  assert.equal(planGoalTasks(tasks, [model], '只检查，不返修')[6].qualityGate, 'review');
});
