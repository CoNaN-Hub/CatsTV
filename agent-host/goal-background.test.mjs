import test from 'node:test';
import assert from 'node:assert/strict';
import { createGoalProjectWorker } from './goal-project-worker.mjs';

test('reclaim after a lost finish uses the saved delivery without repeating execution', async t => {
  let attempts = 0, executions = 0, checkpoint;
  const writes = [];
  const done = Promise.withResolvers();
  const timeout = setTimeout(() => done.reject(Error('no settlement')), 2000);
  const worker = createGoalProjectWorker({
    maxJobs: 1,
    claim: async () => ++attempts <= 2 ? [{ lease: { goalId: 'g', taskId: 's', revision: 1 }, task: { deliverToCanvas: true }, checkpoint }] : [],
    execute: async () => { executions++; return { nodeId: 'saved' }; },
    saveCheckpoint: async (_, value) => { writes.push(value); checkpoint = value; },
    finish: async (_, output) => {
      if (attempts === 1) throw Object.assign(Error('lost'), { reason: 'goal_lease_lost' });
      done.resolve(output);
    },
    report: done.reject,
  });
  t.after(() => { worker.stop(); clearTimeout(timeout); });
  worker.wake();
  assert.deepEqual(await done.promise, { nodeId: 'saved' });
  assert.equal(executions, 1);
  assert.deepEqual(writes.map(x => [x.presence.phase, x.receipt?.output.nodeId]), [['reading', undefined], ['layout', 'saved']]);
});

test('a hung renewal cannot overlap or settle a late response after lease expiry', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const pending = Promise.withResolvers();
  const started = Promise.withResolvers();
  let renewals = 0, finishes = 0, claims = 0;
  const worker = createGoalProjectWorker({
    maxJobs: 1,
    claim: async () => ++claims > 1 ? [] : [{ lease: { goalId: 'g', taskId: 's', revision: 1 } }],
    execute: async (_, signal) => { started.resolve(signal); return pending.promise; },
    renew: async () => { renewals++; await pending.promise; },
    finish: async () => { finishes++; },
  });
  t.after(() => worker.stop());
  worker.wake();
  t.mock.timers.tick(1);
  const signal = await started.promise;
  for (let i = 0; i < 3; i++) t.mock.timers.tick(12000);
  assert.equal(renewals, 1);
  assert.equal(signal.aborted, true);
  t.mock.timers.tick(1);
  assert.equal(claims, 2, 'next claim must not wait for the stale execution');
  pending.resolve({ text: 'late' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(finishes, 0);
});

test('offline review resumes from durable draft, bounds attempts and never replays uncertain timeouts', async t => {
  for (const [reason, expected] of [['goal_offline', 3], ['ETIMEDOUT', 1]]) {
    let checkpoint, claimed = 0;
    const end = Promise.withResolvers();
    const worker = createGoalProjectWorker({
      maxJobs: 1, claim: async () => ++claimed <= expected ? [{
        lease: { goalId: 'g', taskId: 's', revision: 1 }, task: { kind: 'text' }, checkpoint,
      }] : [],
      execute: async (job, signal, save) => {
        if (!job.checkpoint) await save({ version: 1, text: '稿件' });
        else if (job.checkpoint.text !== '稿件' || job.checkpoint.offlineRetries !== claimed - 1) end.reject(Error('lost draft'));
        throw Object.assign(Error('offline'), { reason, goalFeedback: '网络异常' });
      },
      saveCheckpoint: async (_, value) => { checkpoint = value; },
      finish: async (_, output, failure) => end.resolve([claimed, failure]),
    });
    const timer = setTimeout(() => end.reject(Error('never settled')), 2500);
    t.after(() => { clearTimeout(timer); worker.stop(); });
    worker.wake();
    assert.deepEqual(await end.promise, [expected, '网络异常']);
    worker.stop();
  }
});

for (const kind of ['text', 'script']) test('failed ' + kind + ' keeps revision material and a bounded UTF-8 receipt across lost acknowledgements', async t => {
  const done = Promise.withResolvers();
  const draft = kind === 'script' ? JSON.stringify({ rows: [{ plotDescription: '桥上响铃。', durationSeconds: 3 }] }) : '桥上响铃。';
  const feedback = '补齐雾桥钟声的时间。'.repeat(110);
  let checkpoint, executions = 0, claims = 0;
  const worker = createGoalProjectWorker({
    maxJobs: 1,
    claim: async () => ++claims <= 2 ? [{ task: { kind }, lease: { taskId: 'draft', revision: 1 }, checkpoint }] : [],
    execute: async (_, signal, save) => {
      executions++;
      await save({ version: 4, revisionDraft: { output: draft, feedback } });
      throw Object.assign(Error('unverified'), { goalFeedback: feedback });
    },
    saveCheckpoint: async (_, saved) => { checkpoint = saved; },
    finish: async (_, output, failure) => {
      if (claims === 1) throw Object.assign(Error('lease'), { reason: 'goal_lease_lost' });
      done.resolve(failure);
    },
    report: error => { if (error.goalFeedback !== feedback) done.reject(error); },
  });
  const timeout = setTimeout(() => done.reject(Error('no receipt')), 2000);
  t.after(() => { worker.stop(); clearTimeout(timeout); });
  worker.wake();
  const failure = await done.promise;
  assert.equal(executions, 1);
  assert.ok(Buffer.byteLength(failure) <= 2400 && failure.endsWith('…') && !failure.includes('�'));
  assert.deepEqual(checkpoint.revisionDraft, { output: draft, feedback });
});
