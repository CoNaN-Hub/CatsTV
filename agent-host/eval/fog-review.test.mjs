import test from 'node:test';
import assert from 'node:assert/strict';
import { reviewOpenCreation } from './fog-review.mjs';

test('conflict judge must ground synchronization in both approved cards', async () => {
  const scenario = { id: 'fog-conflict', turns: [{ message: '核对声画' }] };
  const tasks = ['空桥远景定格', '录音中脚步渐远'].map((text, nodeId) => ({ kind: 'text', output: { text, nodeId: String(nodeId) } }));
  tasks.push({ kind: 'analysis', output: { text: '内部意见' } });
  const evidence = { turns: [{ project: { tasks } }] };
  const single = { card: 0, text: '空桥远景' };
  const marks = Object.fromEntries(['camera', 'audio', 'cause', 'brief'].map(key =>
    [key, { status: 'pass', quotes: [single], reason: '远景无人时脚步仍在渐远' }]));
  const diagnostics = {};
  const judge = () => reviewOpenCreation(scenario, evidence, async (_, { prompt }) => {
    assert.doesNotMatch(prompt, /内部意见/);
    return { text: JSON.stringify(marks) };
  }, false, diagnostics);
  assert.equal(await judge(), undefined);
  assert.equal(diagnostics.syncIssue, "unlinked_cards");
  marks.brief.quotes.push({ card: 1, text: '脚步渐远' });
  assert.equal(await judge(), undefined); // Both specialties still cite just the camera card.
  marks.audio.quotes = [{ card: 1, text: '录音中脚步' }];
  assert.equal(await judge(), 'pass');
  assert.equal(diagnostics.syncIssue, undefined);
  marks.brief.status = 'unknown';
  assert.equal(await judge(), undefined);
  assert.equal(diagnostics.syncIssue, 'uncertain');
  marks.brief.status = 'pass';
  marks.brief.quotes[1].text = '伪造的引用';
  assert.equal(await judge(), undefined);
  assert.equal(diagnostics.syncIssue, 'invalid_quote');
  marks.brief.quotes[1].text = '脚步渐远';
  marks.audio.status = 'fail';
  assert.equal(await judge(), 'fail');
  marks.audio.quotes = [{ card: 1, text: '并不存在' }];
  assert.equal(await judge(), undefined);
  assert.equal(await reviewOpenCreation(scenario, evidence, async () => ({ text: 'bad json' })), undefined);
});

test('extra short film judge is opt-in and cannot approve missing motif or subtitle evidence', async () => {
  const scenario = { id: 'platform-open', turns: [{ message: '公益短片' }] };
  const tasks = [{ kind: 'text', output: { text: '雨中黄雨伞遮住空座位。谢谢你等我', nodeId: 'n' } }];
  const evidence = { turns: [{ project: { tasks } }] };
  const marks = Object.fromEntries(['camera', 'motifs', 'cause', 'brief'].map(key =>
    [key, { status: 'pass', quotes: [{ card: 0, text: '雨中黄雨伞' }], reason: '雨伞替乘客护住了座位' }]));
  const judge = () => reviewOpenCreation(scenario, evidence, async () => ({ text: JSON.stringify(marks) }), true);
  await reviewOpenCreation(scenario, evidence, assert.fail);
  assert.equal(await judge(), undefined);
  marks.brief.quotes[0].text = '谢谢你等我';
  assert.equal(await judge(), undefined);
  marks.motifs.quotes.push({ card: 0, text: '遮住空座位' });
  assert.equal(await judge(), 'pass');
  marks.cause.status = 'fail';
  assert.equal(await judge(), 'fail');
});

test('script citations must come from delivered fields and support the required sound and final line', async () => {
  const scenario = { id: 'call-open', turns: [{ message: '电话' }] };
  const rows = [{ plotDescription: '林夏望着公寓门，门口铃响', dialogue: '我一直在门外', audioEffects: '第十三次电话铃响', internal: 'private-note' }];
  const tasks = [{ kind: 'script', output: { nodeId: 'n', rows } }];
  const marks = {};
  for (const [key, text] of Object.entries({ camera: '林夏望着公寓门', audio: '第十三次电话铃响', cause: '林夏望着公寓门', brief: '我一直在门外' })) {
    marks[key] = { status: 'pass', quotes: [{ card: 0, text }], reason: '有明确视听线索铺垫' };
  }
  const diagnostics = {};
  const grade = () => reviewOpenCreation(scenario, { turns: [{ project: { tasks } }] }, async (_, { prompt }) => {
    assert.doesNotMatch(prompt, /private-note/);
    return { text: JSON.stringify(marks) };
  }, true, diagnostics);
  assert.equal(await grade(), 'pass');
  marks.camera.quotes[0].text = 'plotDescription';
  marks.audio.quotes[0].text = '门口铃响';
  rows.push({ dialogue: '还有别人在吗' });
  assert.equal(await grade(), undefined);
  assert.deepEqual(diagnostics, { camera: 'unchecked', audio: 'unchecked', cause: 'pass', brief: 'unchecked' });
});
