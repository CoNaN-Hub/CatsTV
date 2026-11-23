import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createGoalTeamTool, goalRevisionSource, settleGoalTeam, updateGoalTextBindings, validGoalRevision } from './goal-team-tool.mjs';

const tasks = [
  { id: 'story', role: 'writer', instruction: '写一句故事前提' },
  { id: 'shots', role: 'director', instruction: '把前提拆成分镜', dependsOn: ['story'] },
];

function fixture(mode, review = () => '{"approved":true,"feedback":"符合要求"}', nodes = []) {
  const active = { agentMode: mode, turnId: 'turn', userText: '创作一段悬疑短片',
    modelRef: { provider: 'test', modelId: 'current' } };
  const doc = { active, turns: [] };
  const entry = { turn: { turnId: 'turn' }, generation: {}, log: [] };
  const calls = [], progress = [];
  const models = {
    getModel: (provider, id) => provider === 'test' && id === 'current' ? { id, maxTokens: 500 } : undefined,
    completeSimple: async (model, context, options) => {
      const request = JSON.parse(context.messages[0].content);
      calls.push({ request, model, context, options });
      return { stopReason: 'stop', content: [{ type: 'text', text: request.kind === 'review' ? review(request) : `${request.task.id} 的交付物` }] };
    },
  };
  const tool = createGoalTeamTool({ entry, getModels: () => models, state: async () => doc, readCanvas: async () => ({ nodes }),
    update: async (_, mutate) => mutate(doc), authorization: async (_entry, id) => assert.equal(id, 'turn') });
  const execute = (id = '1', args = { context: '故事发生在车站', tasks }) => tool.execute(id, args, new AbortController().signal,
    { reportProgress: async event => progress.push(event) });
  return { execute, active, doc, calls, progress };
}

test('专员使用本轮模型和有限上下文，同轮再次调用复用真实结果', async () => {
  const f = fixture('super');
  const reply = await f.execute();
  assert.deepEqual(f.calls.map(x => [x.request.kind, x.request.task.id]), [['work', 'story'], ['review', 'story'], ['work', 'shots'], ['review', 'shots']]);
  for (const call of f.calls) {
    assert.equal(call.context.tools, undefined);
    assert.equal(call.context.messages.length, 1);
    assert.equal(call.model.id, 'current');
    assert.equal(call.options.maxTokens, 500);
    assert.equal(call.options.maxRetries, 0);
    assert.ok(call.options.signal instanceof AbortSignal);
    assert.equal(call.request.goal, f.active.userText);
    assert.equal(call.request.context, '故事发生在车站');
  }
  assert.equal(f.calls[2].request.dependencies[0].output, 'story 的交付物');
  assert.equal(f.progress.at(-1).goalTeam.status, 'completed');
  assert.deepEqual(JSON.parse(reply.content[0].text), f.active.goalTeam);
  assert.deepEqual(await f.execute(), reply);
  assert.deepEqual(await f.execute('same-plan-new-call'), reply);
  assert.equal(f.calls.length, 4);
  await f.execute('third-batch', { tasks: [{ id: 'sound', role: 'sound', instruction: '补齐声音设计', dependsOn: ['shots'] }] });
  assert.equal(f.calls.at(-2).request.dependencies[0].output, 'shots 的交付物');
  assert.deepEqual(f.active.goalTeam.tasks.map(t => t.id), ['story', 'shots', 'sound']);
});

test('独立审核可退回作者；无有效 JSON 的审核不放行下游', async () => {
  const feedback = '补上故事结尾';
  const f = fixture('super', r => JSON.stringify({ approved: r.task.id !== 'story' || r.task.version > 1, feedback }));
  await f.execute();
  const story = f.calls.filter(c => c.request.task.id === 'story');
  assert.deepEqual(story.map(c => c.request.kind), ['work', 'review', 'work', 'review']);
  assert.equal(story[2].request.revision.feedback, feedback);
  assert.deepEqual(f.active.goalTeam.tasks[0].reviewHistory.map(x => x.approved), [false, true]);
  const broken = fixture('super', () => '这稿非常好');
  await broken.execute();
  assert.equal(broken.active.goalTeam.status, 'failed');
  assert.deepEqual(broken.active.goalTeam.tasks.map(t => t.status), ['failed', 'blocked']);
  assert.ok(!broken.active.goalTeam.tasks[0].output);
});

test('历史返工沿用原目标并更新下游，普通新目标独立', async () => {
  const source = fixture('super'); await source.execute();
  const original = structuredClone(source.active);
  const next = fixture('super');
  next.doc.turns.push(original);
  next.active.goalRevision = { sourceTurnId: original.turnId, taskIds: ['story'] };
  next.active.userText = '把结局改为重逢';
  assert.ok(validGoalRevision(next.active.goalRevision, next.doc.turns));
  assert.equal(validGoalRevision({ sourceTurnId: 'other', taskIds: ['story'] }, next.doc.turns), false);
  await next.execute('revision', { tasks: [] });
  assert.equal(next.active.goalTeam.goal, original.userText);
  assert.deepEqual(next.active.goalTeam.tasks.map(t => t.version), [2, 2]);
  assert.ok(next.calls.every(c => c.request.userUpdates.includes(next.active.userText)));
  assert.deepEqual(original.goalTeam.tasks.map(t => t.version), [1, 1]);
  const fresh = fixture('super'); fresh.doc.turns.push(original);
  await fresh.execute('independent', { tasks: [tasks[0]] });
  assert.deepEqual(fresh.active.goalTeam.tasks.map(t => t.version), [1]);
  assert.equal(fresh.active.goalTeam.sourceTurnId, undefined);
});

test('普通回合拒绝派工，中断后只交付成功结果', async () => {
  const f = fixture(undefined);
  await assert.rejects(f.execute, /未开启目标协作/);
  assert.equal(f.calls.length, 0);
  const team = { goal: '短片', status: 'running', tasks: [
    { id: 'a', status: 'completed', output: '已写完' }, { id: 'b', status: 'running' }, { id: 'c', status: 'pending' },
  ] };
  assert.deepEqual(settleGoalTeam(team).tasks.map(t => t.status), ['completed', 'failed', 'blocked']);
  assert.deepEqual(settleGoalTeam(team, true).tasks.map(t => t.status), ['completed', 'cancelled', 'cancelled']);
  f.active.agentMode = 'super';
  f.active.goalTeam = team;
  assert.equal(JSON.parse((await f.execute()).content[0].text).status, 'failed');
  assert.equal(f.calls.length, 0);
});

test('从旧卡返工只接续同一目标最新进度，保留后续新增任务', async () => {
  const start = fixture('super'); await start.execute();
  const first = { ...structuredClone(start.active), turnId: 't1' };
  const extended = fixture('super'); extended.doc.turns.push(first);
  await extended.execute('extend', { previousGoalTurnId: 't1', tasks: [{ id: 'look', role: 'visual', instruction: '独立色彩设计' }] });
  const second = { ...structuredClone(extended.active), turnId: 't2' };
  const unrelated = { ...structuredClone(first), turnId: 'other' };
  const next = fixture('super'); next.doc.turns.push(first, second, unrelated);
  next.active.goalRevision = { sourceTurnId: 't1', taskIds: ['story'] };
  await next.execute('rewrite', {});
  assert.equal(goalRevisionSource(next.doc.turns, 't1').turnId, 't2');
  assert.equal(next.active.goalTeam.sourceTurnId, 't2');
  assert.deepEqual(next.active.goalTeam.tasks.map(t => [t.id, t.version]), [['story', 2], ['shots', 2], ['look', 1]]);
});

test('已绑定的手工稿由宿主读取并直接自检，随机节点不能替换交付物', async () => {
  const start = fixture('super'); await start.execute();
  const first = { ...structuredClone(start.active), turnId: 't1' };
  const task = first.goalTeam.tasks[0];
  updateGoalTextBindings(first.goalTeam, 'canvas.nodes.create', { nodes: [{ type: 'text', prompt: task.output }] },
    { created: [{ id: 'node-a', type: 'text' }] });
  const savedText = '  用户在画布上保存的实际文本\n';
  const next = fixture('super', undefined, [{ id: 'node-a', type: 'text', metadata: { content: savedText } }]);
  next.doc.turns.push(first);
  const revision = { sourceTurnId: 't1', taskIds: ['story'], editedNode: { taskId: 'story', nodeId: 'node-a' } };
  assert.ok(validGoalRevision(revision, next.doc.turns));
  assert.equal(validGoalRevision({ ...revision, editedNode: { ...revision.editedNode, nodeId: 'other' } }, next.doc.turns), false);
  assert.equal(validGoalRevision(revision, [first, { turnId: 'ordinary', change: { updatedNodeIds: ['node-a'] } }]), false);
  next.active.goalRevision = revision;
  await next.execute('edit', {});
  assert.equal(next.calls[0].request.kind, 'review');
  assert.equal(next.calls[0].request.output, savedText);
  assert.equal(next.calls[1].request.dependencies[0].output, next.calls[0].request.output);
  assert.deepEqual(next.active.goalTeam.nodeBindings, [{ taskId: 'story', nodeId: 'node-a', version: 2 }]);
});
