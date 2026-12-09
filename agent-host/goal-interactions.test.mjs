import assert from 'node:assert/strict';
import test from 'node:test';
import { validateToolArguments } from '@earendil-works/pi-ai/utils/validation';
import { clarifiedGoalRequest, createGoalClarificationTool, goalProjectTool } from './goal-project-tool.mjs';
import { createGoalProjectWorker } from './goal-project-worker.mjs';
import { publicDurableTurn } from './durable-turn-projection.mjs';

const question = {
  question: '两份方案想怎么区分？',
  options: [{ label: '不同创意', desc: '从两条故事出发' }, { label: '同题材两种拍法', desc: '保留同一故事' }],
  allowCustom: true,
};

function goalTurn() {
  const entry = { superAgent: true, turn: { turnId: 'turn' }, generation: {} };
  const doc = { active: { turnId: 'turn', userText: '给我两份方案' } };
  return { entry, doc, state: async () => doc, update: async (_entry, apply) => apply(doc) };
}

test('structured clarification terminates planning, survives history and fences conflicting dispatch', async () => {
  const state = goalTurn();
  const tool = createGoalClarificationTool(state);
  await assert.rejects(tool.execute('invalid', { questions: [] }));
  const result = await tool.execute('ask', { questions: [question] });
  assert.equal(result.control.terminate, true);
  assert.deepEqual(publicDurableTurn(state.doc.active).clarification, { questions: [question] });
  const start = goalProjectTool({ ...state, projects: { start: () => assert.fail('Unanswered requests cannot dispatch work') } });
  await assert.rejects(start.execute('start', { goal: 'two', tasks: [] }), /澄清/u);
});

test('a persisted goal uses the planner opening and does not pass presentation to the graph API', async () => {
  const state = goalTurn();
  const tasks = [{ id: 'one', title: '创意 A', dependsOn: [] }, { id: 'two', title: '创意 B', dependsOn: ['one'] }];
  const opening = '我先做创意 A，再把它交给负责创意 B 的同事。';
  const start = goalProjectTool({ ...state, projects: { async start(_entry, plan) {
    assert.deepEqual(plan, { goal: 'two', tasks, userRequest: '给我两份方案' });
    return { id: 'goal', tasks };
  } } });
  await start.execute('start', { goal: 'two', tasks, opening });
  assert.equal(publicDurableTurn(state.doc.active).dispatchOpening, opening);
});

test('dispatch drops planner-added sentence requirements from character-range cards', async () => {
  const state = goalTurn();
  state.doc.active.userText = '两张文字卡各写 250 到 400 字。';
  const tasks = [{ id: 'space', kind: 'text', title: '空间设定',
    instruction: '描写门口的暖黄灯，句数要求：12 句。',
    acceptance: { minChars: 200, maxChars: 500, sentenceCount: 12, checks: ['句数要求：12 句。', '必须提到门口的暖黄灯。'] },
  }];
  const start = goalProjectTool({ ...state, projects: { async start(_entry, plan) {
    assert.equal(plan.userRequest, state.doc.active.userText);
    assert.deepEqual(plan.tasks, [{ ...tasks[0], instruction: '描写门口的暖黄灯',
      acceptance: { minChars: 250, maxChars: 400, checks: ['必须提到门口的暖黄灯。'] },
    }]);
    return { id: 'goal', tasks: plan.tasks };
  } } });
  const plan = validateToolArguments(start, { name: start.name, arguments: { goal: '两张旧书店的文字卡', tasks } });
  await start.execute('start', plan);
});

test('presence-only checkpoints preserve the previously saved draft and publish the final anchor', async () => {
  const traces = [];
  const finished = Promise.withResolvers();
  let claimed = false;
  const worker = createGoalProjectWorker({
    claim: async () => claimed ? [] : (claimed = true, [{
      lease: { taskId: 'text', goalId: 'goal', revision: 1 },
      task: { id: 'text', kind: 'text', deliverToCanvas: true, targetNodeId: 'node-a' },
      checkpoint: { version: 2, text: 'saved draft' },
    }]),
    renew: async () => {},
    saveCheckpoint: async (_lease, value) => { traces.push(value); },
    async execute(_job, _signal, save, presence) {
      await presence('writing');
      await save({ version: 2, text: 'prepared draft' });
      await presence('polishing', 'node-b');
      return { text: 'prepared draft' };
    },
    finish: async (_lease, output) => finished.resolve(output),
    report: finished.reject,
  });
  try {
    worker.wake();
    assert.deepEqual(await finished.promise, { text: 'prepared draft' });
    assert.equal(traces[0].text, 'saved draft');
    assert.deepEqual(traces.find(item => item.presence?.phase === 'polishing'), {
      version: 2, text: 'prepared draft', presence: { phase: 'polishing', targetNodeId: 'node-b' },
    });
  } finally {
    worker.stop();
  }
});

test('clarification continuation carries the original request and only choices for its own questions', async () => {
  const turns = [{ turnId: 'source', userText: '两份 F1 赛车剧本', clarification: { questions: [question] } }];
  const answer = payload => '【澄清答复】' + JSON.stringify(payload);
  assert.match(clarifiedGoalRequest(turns, answer({
    sourceTurnId: 'source', answers: [{ question: question.question, answer: '不同创意' }],
  })), /两份 F1 赛车剧本[\s\S]*两份方案想怎么区分？[\s\S]*不同创意/u);
  assert.equal(clarifiedGoalRequest(turns, '这是另一条请求'), null);
  const state = goalTurn();
  state.doc.active.clarifiedGoal = clarifiedGoalRequest(turns, answer({
    sourceTurnId: 'source', answers: [{ question: question.question, answer: '不同创意' }],
  }));
  await assert.rejects(createGoalClarificationTool(state).execute('ask-again', { questions: [question] }), /澄清/u);
  assert.throws(() => clarifiedGoalRequest(turns, answer({
    sourceTurnId: 'another-session', answers: [{ question: question.question, answer: '不同创意' }],
  })), /澄清/u);
});
