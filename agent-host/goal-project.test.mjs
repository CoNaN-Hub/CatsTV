import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { modelFixture } from './test-support/durable-model-switch-probe.mjs';

test('a persisted goal releases the main chat and two specialist jobs can overlap', { timeout: 12000 }, async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'beeftv-goal-project-'));
  const started = Promise.withResolvers();
  const finishJobs = Promise.withResolvers();
  const completed = Promise.withResolvers();
  const tasks = [
    { id: 'note', kind: 'text', title: '创作便条', instruction: '写一句便条' },
    { id: 'voice', kind: 'text', title: '撰写口播', instruction: '写一句口播' },
  ];
  let fixture, worker;
  const running = [], saved = [];
  const queue = [];
  try {
    const { createGoalProjectWorker } = await import('./goal-project-worker.mjs');
    worker = createGoalProjectWorker({
      claim: async limit => queue.splice(0, limit),
      renew: async () => {},
      finish: async (lease, output) => {
        saved.push([lease.taskId, output.text]);
        if (saved.length === tasks.length) completed.resolve();
      },
      execute: async claim => {
        running.push(claim.task.id);
        if (running.length === tasks.length) started.resolve();
        await finishJobs.promise;
        return { text: claim.task.title };
      },
    });
    fixture = await modelFixture(directory, 'fixture', ['fixture'], body => {
      const lastInput = body.messages.findLast(message => message.role === 'user');
      if (JSON.stringify(lastInput).includes('交付便条和口播')) {
        return { toolCalls: [{ id: 'create', name: 'goal_project_start', args: { goal: '交付便条和口播', tasks } }] };
      }
      return { reply: '主对话可以继续。' };
    }, {
      goalProjects: {
        async start(entry, spec) {
          assert.equal(entry.turn.turnId, 'main-a');
          assert.deepEqual(spec.tasks, tasks);
          const goalId = 'goal-acceptance';
          queue.push(...tasks.map(task => ({ lease: { goalId, taskId: task.id }, task })));
          worker.wake();
          return { id: goalId, goal: spec.goal, status: 'running', tasks };
        },
      },
    });
    const entry = await fixture.store.createSession('canvas');
    const first = await fixture.store.submit(entry, {
      turnId: 'main-a', requestId: 'main-a', content: '交付便条和口播', userText: '交付便条和口播', agentMode: 'super',
    });
    const acknowledgement = await fixture.store.wait(entry, first);
    assert.equal(acknowledgement.goalProjectId, 'goal-acceptance');
    await started.promise;
    assert.deepEqual(running.sort(), ['note', 'voice']);
    assert.deepEqual(saved, []);
    const next = await fixture.store.submit(entry, {
      turnId: 'main-b', requestId: 'main-b', content: '我可以继续发消息吗？', agentMode: 'super',
    });
    assert.match((await fixture.store.wait(entry, next)).reply, /主对话可以继续/);
    finishJobs.resolve();
    await completed.promise;
    assert.deepEqual(saved.sort(), [['note', '创作便条'], ['voice', '撰写口播']]);
    assert.equal(fixture.requests.length, 2);
  } finally {
    finishJobs.resolve();
    worker?.stop();
    await fixture?.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
