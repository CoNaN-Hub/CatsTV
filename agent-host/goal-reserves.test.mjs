import test from 'node:test';
import assert from 'node:assert/strict';
import { createProjectReserves } from './request-budget.mjs';
import { goalPrerequisiteTool } from './goal-project-tool.mjs';

for (const success of [true, false]) {
  test('parallel assignments share pending helper cost and settle on ' + (success ? 'commit' : 'failure'), async () => {
    const ledger = createProjectReserves();
    const [a, b] = ledger.refresh(['a', 'b'].map(taskId => ({
      lease: { goalId: 'project', taskId }, requestFloors: { a: 2, b: 2, gate: 1 },
    })));
    const first = { sharedRemaining: () => 7 };
    const second = { ...first };
    const pending = Promise.withResolvers();
    await ledger.run(a, first, () => ledger.run(b, second, async () => {
      const request = () => pending.promise;
      const helper = goalPrerequisiteTool({ budget: first, lease: a.lease, request });
      const outcome = helper.execute('one', { tasks: [{ id: 'research', kind: 'analysis' }] });
      assert.equal(second.sharedRemaining(), 2);
      const other = goalPrerequisiteTool({ budget: second, lease: b.lease, request: () => assert.fail() });
      const result = await other.execute('two', { tasks: [{ id: 'other', kind: 'analysis' }] });
      assert.match(result.content[0].text, /不足/);
      if (success) {
        pending.resolve();
        await assert.rejects(outcome, { reason: 'goal_task_requeued' });
      } else {
        pending.reject(new Error('offline'));
        await assert.rejects(outcome, /offline/);
      }
      assert.equal(second.sharedRemaining(), success ? 2 : 4);
      ledger.checkpoint(a.lease, { text: 'draft' });
      assert.equal(second.sharedRemaining(), success ? 3 : 5);
      ledger.checkpoint(a.lease, { receipt: {} });
      assert.equal(second.sharedRemaining(), success ? 4 : 6);
    }));
    assert.equal(first.sharedRemaining(), 7);
    assert.equal(second.holdHelpers, undefined);
  });
}

test('expanding to a second published draft reserves a joint review before dispatch', async () => {
  const ledger = createProjectReserves();
  const [author, sibling] = ledger.refresh(['a', 'b'].map(taskId => ({
    lease: { goalId: 'project', taskId }, requestFloors: { a: 2, b: 2 },
  })));
  let balance = 6;
  const first = { sharedRemaining: () => balance };
  const other = { ...first };
  await ledger.run(author, first, () => ledger.run(sibling, other, async () => {
    const tool = goalPrerequisiteTool({ budget: first, draftsUntilJoint: 1, lease: author.lease,
      request: async () => { assert.equal(other.sharedRemaining(), 2); } });
    const spec = { tasks: [{ id: 'copy', kind: 'text', deliverToCanvas: true }] };
    const refusal = await tool.execute('one', spec);
    assert.match(refusal.content[0].text, /不足/);
    balance++;
    await assert.rejects(tool.execute('two', spec), { reason: 'goal_task_requeued' });
    assert.equal(other.sharedRemaining(), 2);
    ledger.refresh([{ lease: author.lease, requestFloors: { a: 2, b: 2, copy: 2, joint_1: 1 } }]);
    assert.equal(other.sharedRemaining(), 2);
  }));
});

test('parallel writers cannot both spend the last optional request or borrow the joint review', async () => {
  const { spendModelRequest } = await import('./request-budget.mjs');
  const ledger = createProjectReserves();
  const claim = taskId => ({ lease: { goalId: 'p', taskId }, requestFloors: { a: 2, b: 2, joint: 1 } });
  const [a, b] = ledger.refresh([claim('a'), claim('b')]);
  let balance = 6;
  const first = { requests: 0, sharedRemaining: () => balance };
  const second = { ...first };
  const send = (budget, reserveReview) => {
    budget.reserveReview = reserveReview;
    const verdict = spendModelRequest(budget);
    if (!verdict.allowed) return false;
    budget.projectDispatched();
    balance--;
    return true;
  };
  await ledger.run(a, first, () => ledger.run(b, second, async () => {
    assert.ok(send(first, true));
    assert.ok(send(second, true));
    ledger.refresh([claim('c')]); // stale sibling counts before durable writes
    assert.equal(first.sharedRemaining(), 2);
    assert.equal(second.sharedRemaining(), 2);
    assert.ok(send(first, true));
    assert.equal(send(second, true), false);
    assert.equal(second.requests, 1);
    assert.ok(send(second, false));
    assert.equal(send(second, false), false);
    assert.ok(send(first, false));
    assert.equal(send(first, false), false);
    assert.equal(balance, 1);
  }));
  assert.equal(first.projectDispatched, undefined);
  const [joint] = ledger.refresh([{ lease: { goalId: 'p', taskId: 'joint' }, requestFloors: { joint: 1 } }]);
  await ledger.run(joint, first, async () => assert.ok(send(first, false)));
  assert.equal(balance, 0);
});

test('a reissued lease uses its fresh floor even while the old provider is settling', async () => {
  const ledger = createProjectReserves();
  const claim = (taskId, token) => ({
    lease: { goalId: 'g', taskId, token }, requestFloors: { draft: 2, sibling: 2, gate: 1 },
  });
  const [old, sibling] = ledger.refresh([claim('draft', 'old'), claim('sibling', 'peer')]);
  const budget = () => ({ sharedRemaining: () => 5 });
  const stale = budget(), peer = budget(), fresh = budget();
  await ledger.run(sibling, peer, () => ledger.run(old, stale, async () => {
    stale.projectDispatched();
    assert.equal(peer.sharedRemaining(), 3);
    const [replacement] = ledger.refresh([claim('draft', 'new')]);
    await ledger.run(replacement, fresh, async () => {
      ledger.checkpoint(old.lease, { receipt: {} });
      assert.equal(stale.sharedRemaining(), 0);
      assert.equal(peer.sharedRemaining(), 2);
      assert.equal(fresh.sharedRemaining(), 2);
    });
  }));
});
