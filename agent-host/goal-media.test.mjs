import assert from 'node:assert/strict';
import { test } from 'node:test';
import { reconcileGoalMedia } from './goal-media.mjs';
import { runGoalTeam } from './goal-workers.mjs';

test('only saved, reviewed media completes a goal task, and a retry keeps successful sibling identities', () => {
  const task = (id, kind) => ({ id, version: 1, status: 'running', media: { nodeId: id, kind }, reviewHistory: [] });
  const team = { status: 'running', tasks: [task('first', 'image'), task('second', 'image'),
    { ...task('video', 'video'), dependsOn: ['second'], acceptance: { media: { durationMs: 15000 }, checks: [
      { id: 'visual', required: false, instruction: '检查画面' },
    ] } }] };
  const result = (nodeId, taskId, phase, media, quality) => ({ nodeId, taskId, kind: team.tasks.find(item => item.id === nodeId).media.kind,
    outcome: { phase }, media, quality });
  const first = result('first', 'img-1', 'ready', { width: 320, height: 180 });
  let view = reconcileGoalMedia(team, { proposals: [{ targets: [first, result('second', 'img-2', 'failed')] }] });
  assert.deepEqual(view.tasks.map(t => [t.status, t.taskId]), [['completed', 'img-1'], ['failed', 'img-2'], ['blocked', undefined]]);
  const saved = view.tasks[0];
  view = reconcileGoalMedia(view, { proposals: [{ targets: [first, result('second', 'img-retry', 'fetching')] }] });
  assert.equal(view.status, 'running');
  assert.equal(view.tasks[1].status, 'running');
  const video = result('video', 'clip-1', 'ready', { durationMs: 15000 });
  const completed = result('second', 'img-retry', 'ready', { width: 320, height: 180 });
  view = reconcileGoalMedia(view, { proposals: [{ targets: [first, completed, video] }] });
  assert.equal(view.tasks[2].status, 'running', 'a configured rule has no authoritative verdict yet');
  view = reconcileGoalMedia(view, { proposals: [{ targets: [first, completed, { ...video, quality: { verification: 'verified' } }] }] });
  assert.deepEqual(view.tasks[0], saved);
  assert.equal(view.status, 'completed');
  assert.equal(view.tasks[2].reviewHistory.at(-1).verification, 'unchecked');
  assert.equal(view.tasks[2].reviewHistory.at(-1).approved, true);
  assert.equal(view.tasks[1].version, 2);
});

test('unavailable required metadata cannot release a downstream task', () => {
  const team = { tasks: [{ id: 'voice', version: 1, status: 'running', media: { nodeId: 'voice', kind: 'audio' },
    acceptance: { media: { hasAudio: true } } }] };
  const target = { nodeId: 'voice', kind: 'audio', taskId: 'saved', outcome: { phase: 'ready' }, media: {},
    quality: { verification: 'unchecked', unchecked: [{ id: 'audioTrack', reason: '没有可核实的音轨信息' }] } };
  const actual = reconcileGoalMedia(team, { proposals: [{ targets: [target] }] });
  assert.equal(actual.tasks[0].status, 'failed');
  assert.equal(actual.tasks[0].reviewHistory[0].approved, false);
});

test('an accepted media task releases queued non-media work without running the generator again', async () => {
  const image = { id: 'image', title: '首帧', role: 'visual', instruction: '制作首帧', version: 1, status: 'running',
    media: { nodeId: 'image', kind: 'image' } };
  const caption = { id: 'caption', title: '字幕', role: 'writer', instruction: '根据首帧写字幕', status: 'pending',
    dependsOn: ['image'], version: 0, reviewHistory: [] };
  const ready = { nodeId: 'image', kind: 'image', taskId: 'stored', outcome: { phase: 'ready' }, media: { width: 320, height: 180 } };
  const synced = reconcileGoalMedia({ status: 'running', tasks: [image, caption] }, { proposals: [{ targets: [ready] }] });
  assert.equal(synced.pendingAfterMedia, true);
  const seen = [];
  const complete = await runGoalTeam({ goal: '完成首帧和字幕', previousTasks: synced.tasks, resumePending: true,
    runWorker: ({ task, dependencies }) => {
      seen.push(task.id);
      assert.equal(dependencies[0].media.taskId, 'stored');
      return '港口起雾';
    }, runReviewer: () => ({ approved: true, feedback: '通过' }) });
  assert.deepEqual(seen, ['caption']);
  assert.equal(complete.status, 'completed');
});

test('a submitted order without further admission settles unsubmitted branches', () => {
  const tasks = ['failed-image', 'good-image', 'unsubmitted-video'].map(id => ({ id, status: 'running',
    media: { nodeId: id, kind: id.endsWith('image') ? 'image' : 'video' } }));
  tasks[2].dependsOn = ['good-image'];
  const targets = [{ ...tasks[0].media, taskId: 'failed', outcome: { phase: 'failed' } },
    { ...tasks[1].media, taskId: 'saved', outcome: { phase: 'ready' }, media: { width: 320, height: 180 } }, tasks[2].media];
  const pending = reconcileGoalMedia({ tasks }, { proposals: [{ status: 'submitted', awaitingAdmission: true, targets }] });
  assert.equal(pending.tasks[2].status, 'running');
  const closed = reconcileGoalMedia(pending, { proposals: [{ status: 'submitted', awaitingAdmission: false, targets }] });
  assert.deepEqual(closed.tasks.map(t => t.status), ['failed', 'completed', 'blocked']);
  assert.equal(closed.awaitingMedia, false);
  assert.equal(closed.status, 'failed');
});
