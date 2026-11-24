import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createAssistantMessageEventStream, getCurrentTools } from '@earendil-works/pi-ai';
import { createGoalTeamTool, goalRevisionSource, settleGoalTeam, validGoalRevision } from './goal-team-tool.mjs';
import { createGoalDeliveryTool } from './goal-delivery.mjs';

const tasks = [
  { id: 'story', role: 'writer', instruction: '写一句故事前提' },
  { id: 'shots', role: 'director', instruction: '把前提拆成分镜', dependsOn: ['story'] },
];
const verdict = (pass = true, reason = '符合要求', unchecked = []) => JSON.stringify({ pass, reasons: [reason], unchecked });

function fixture(mode, review = verdict.bind(null, true, '符合要求', []), nodes = [], onWork) {
  const active = { agentMode: mode, turnId: 'turn', userText: '创作一段悬疑短片',
    modelRef: { provider: 'test', modelId: 'current' } };
  const doc = { active, turns: [] };
  const entry = { turn: { turnId: 'turn' }, generation: {}, log: [] };
  const calls = [], progress = [], operations = [];
  const toolNames = ['canvas_get', 'canvas_generation_propose', 'canvas_node_move', 'canvas_nodes_align', 'canvas_nodes_create'];
  const models = {
    getModel: (provider, id) => provider === 'test' && ['current', 'review-only'].includes(id) ? { id, maxTokens: 500 } : undefined,
    streamSimple: (model, context, options) => {
      const brief = JSON.parse(context.messages.find(message => message.role === 'user').content);
      const { phase: kind, taskId: id, revision: version, revisionDraft, draft: output, ...task } = brief.deliverable;
      const request = { kind, task: { ...task, id, version }, output, revision: revisionDraft,
        dependencies: brief.upstreamRefs, checklist: brief.acceptance, goal: brief.goal, context: task.context, userUpdates: task.userUpdates };
      const call = { request, model, context, options, brief, tools: getCurrentTools(context.messages) };
      calls.push({ ...call, context: structuredClone(context) });
      const content = kind === 'review' ? review(request) : onWork?.(call) ?? JSON.stringify({ output: `${id} 的交付物`, artifactRefs: [], selfCheck: [] });
      const stream = createAssistantMessageEventStream();
      const message = { role: 'assistant', model: model.id, provider: 'test', api: 'openai-completions', timestamp: Date.now(),
        stopReason: typeof content === 'string' ? 'stop' : 'toolUse', content: typeof content === 'string' ? [{ type: 'text', text: content }] : content };
      stream.push({ type: 'done', reason: message.stopReason, message });
      return stream;
    },
  };
  const tool = createGoalTeamTool({ entry, getModels: () => models, state: async () => doc, readCanvas: async () => ({ nodes }),
    specialistTools: (_actor, onReceipt) => toolNames.map(name => ({ name, description: name, parameters: { type: 'object', properties: {} },
      execute: async (callId, args) => {
        operations.push({ name, callId, args });
        if (name === 'canvas_get') onReceipt('canvas.get', { canvas: { nodes } });
        if (name === 'canvas_node_move') onReceipt('canvas.node.move', { nodeId: 'moved' });
        return { content: [{ type: 'text', text: name }] };
      } })),
    update: async (_, mutate) => mutate(doc), authorization: async (_entry, id) => assert.equal(id, 'turn') });
  const execute = (id = '1', args = { context: '故事发生在车站', tasks }) => tool.execute(id, args, new AbortController().signal,
    { reportProgress: async event => progress.push(event) });
  return { execute, active, doc, calls, progress, entry, operations };
}

test('专员使用本轮模型和有限上下文，同轮再次调用复用真实结果', async () => {
  const f = fixture('super');
  const reply = await f.execute();
  assert.deepEqual(f.calls.map(x => [x.request.kind, x.request.task.id]), [['work', 'story'], ['review', 'story'], ['work', 'shots'], ['review', 'shots']]);
  for (const call of f.calls) {
    assert.deepEqual(call.context.messages.map(message => message.role), ['system', 'user']);
    assert.deepEqual(Object.keys(call.brief).sort(), ['acceptance', 'deliverable', 'goal', 'tools', 'upstreamRefs']);
    assert.deepEqual(call.tools.map(tool => tool.name), ['canvas_get']);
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

const toolCall = (name, id = 'reused-id') => ({ type: 'toolCall', name, id, arguments: {} });

test('an operational goal can use a generalist and the same independent review', async () => {
  const result = JSON.stringify({ output: 'BK-108 和 BK-110 待跟进，负责人未提供。', artifactRefs: [], selfCheck: [] });
  const f = fixture('super', undefined, [], () => result);
  f.active.userText = '整理待跟进的客服工单。';
  await f.execute('support-tickets', { tasks: [{ id: 'tickets', role: 'generalist', instruction: '整理工单并保留编号' }] });
  assert.equal(f.active.goalTeam.status, 'completed');
  assert.deepEqual(f.calls.map(call => call.request.kind), ['work', 'review']);
  assert.deepEqual(f.calls[0].tools.map(tool => tool.name), ['canvas_get']);
  assert.equal(f.active.goalTeam.tasks[0].reviewHistory[0].approved, true);
});

test('Pi executes only role tools and hands downstream only verified artifacts, without the main conversation', async () => {
  const result = refs => JSON.stringify({ output: '布置完成', artifactRefs: refs, selfCheck: ['节点位置已检查'] });
  const f = fixture('super', undefined, [], ({ context, request }) => {
    if (request.task.id === 'shots') return result([]);
    const receipts = context.messages.filter(message => message.role === 'toolResult');
    if (!receipts.length) return [toolCall('canvas_nodes_create'), toolCall('canvas_node_move', 'allowed')];
    assert.equal(receipts[0].isError, true);
    assert.equal(receipts[1].isError, false);
    return result([{ kind: 'node', id: 'made-up' }, { kind: 'node', id: 'moved' }]);
  });
  f.doc.turns.push({ userText: 'MAIN_HISTORY_ONLY' });
  await f.execute('layout', { tasks: [{ ...tasks[0], role: 'layout' }, tasks[1]] });
  assert.equal(f.active.goalTeam.status, 'completed');
  assert.deepEqual(f.operations.map(call => call.name), ['canvas_node_move']);
  assert.deepEqual(f.active.goalTeam.tasks[0].artifactRefs, [{ kind: 'node', id: 'moved' }]);
  assert.deepEqual(f.active.goalTeam.tasks[0].selfCheck, ['节点位置已检查']);
  assert.deepEqual(f.calls[0].tools.map(tool => tool.name), ['canvas_get', 'canvas_node_move', 'canvas_nodes_align']);
  assert.deepEqual(f.calls.find(call => call.request.task.id === 'shots').brief.upstreamRefs[0].artifactRefs, [{ kind: 'node', id: 'moved' }]);
  assert.ok(f.calls.every(call => !JSON.stringify(call.context).includes('MAIN_HISTORY_ONLY')));
  assert.ok(f.calls.filter(call => call.request.kind === 'review').every(call => call.tools.length === 1 && call.tools[0].name === 'canvas_get'));
});

test('forbidden calls consume the goal tool budget before further tools can run', async () => {
  const f = fixture('super', undefined, [], () => [toolCall('canvas_nodes_create'), toolCall('canvas_node_move', 'allowed')]);
  f.entry.budget = { goal: { scope: 'goal', toolSteps: 0, maxToolSteps: 1 } };
  await f.execute('budget', { tasks: [{ ...tasks[0], role: 'layout' }] });
  assert.equal(f.entry.budget.goal.toolSteps, 1);
  assert.equal(f.entry.budget.goal.failure.reason, 'goal_tool_step_budget_exhausted');
  assert.equal(f.active.goalTeam.tasks[0].status, 'failed');
  assert.match(f.active.goalTeam.tasks[0].error, /工具步骤达到上限/);
  assert.deepEqual(f.operations, []);
});

test('独立审核可退回作者；无有效 JSON 的审核不放行下游', async () => {
  const feedback = '补上故事结尾';
  const f = fixture('super', r => verdict(r.task.id !== 'story' || r.task.version > 1, feedback));
  await f.execute();
  const story = f.calls.filter(c => c.request.task.id === 'story');
  assert.deepEqual(story.map(c => c.request.kind), ['work', 'review', 'work', 'review']);
  assert.equal(story[2].request.revision.feedback, feedback);
  assert.deepEqual(f.active.goalTeam.tasks[0].reviewHistory.map(x => x.approved), [false, true]);
  const broken = fixture('super', () => '这稿非常好');
  await broken.execute();
  assert.equal(broken.active.goalTeam.status, 'failed');
  assert.deepEqual(broken.active.goalTeam.tasks.map(t => t.status), ['failed', 'blocked']);
  assert.deepEqual(broken.active.goalTeam.tasks[0].reviewHistory.map(review => [review.version, review.approved]), [[1, false], [2, false], [3, false]]);
  assert.ok(!broken.active.goalTeam.tasks[0].output);
});

test('质检接受带代码围栏或前后说明的 JSON，保留意见内的引号和花括号', async () => {
  const feedback = '第三镜满足「保留 {原文}」和 "潮铃" 的要求';
  const response = verdict(true, feedback);
  const f = fixture('super', query => query.task.id === 'story'
    ? '```json\n' + response + '\n```' : '说明 {请看结论}。验收如下：\n' + response + '\n以上。');
  await f.execute();
  assert.deepEqual(f.active.goalTeam.tasks.map(t => [t.status, t.reviewHistory[0].feedback]),
    [['completed', feedback], ['completed', feedback]]);
  assert.equal(f.calls.length, 4);
});

test('导演直接交付结构化镜头，独立质检后保留可写入画布的稿件', async () => {
  const row = { durationSeconds: 5, plotDescription: '灯亮起。', camera: '固定机位' };
  const f = fixture('super', review => {
    assert.equal(JSON.parse(review.output).rows[0].camera, '固定机位');
    return verdict();
  }, [], () => JSON.stringify({ output: { rows: [row] }, artifactRefs: [], selfCheck: [] }));
  await f.execute('structured', { tasks: [{ ...tasks[1], dependsOn: [], deliveryKind: 'script', acceptance: {
    requiredFields: ['camera'], timecodes: { totalSeconds: 5 },
  } }] });
  const [result] = f.active.goalTeam.tasks;
  assert.equal(result.status, 'completed');
  assert.deepEqual(f.calls.map(c => c.request.kind), ['work', 'review']);
  assert.equal(JSON.parse(result.output).rows[0].durationSeconds, 5);
});

test('同一种分镜格式错误连续出现时停下，同一回合重新派工也不重启该任务', async () => {
  const f = fixture('super', undefined, [], ({ request }) => JSON.stringify({
    output: request.task.id === 'shots' ? '镜一 0–5 秒，起雾。' : '潮声', artifactRefs: [], selfCheck: [],
  }));
  const shots = { ...tasks[1], deliveryKind: 'script' };
  await f.execute('broken-script', { tasks: [tasks[0], shots] });
  const shotCalls = () => f.calls.filter(c => c.request.task.id === 'shots');
  const shotTask = () => f.active.goalTeam.tasks.find(t => t.id === 'shots');
  assert.deepEqual(shotCalls().map(c => [c.request.kind, c.request.task.version]), [['work', 1], ['work', 2]]);
  assert.match(shotTask().error, /连续/);
  const feedback = shotTask().error;
  await f.execute('changed-context', { context: '再次尝试', reviseTaskIds: ['shots'],
    tasks: [{ id: 'sound', role: 'sound', instruction: '独立提供声音说明' }] });
  assert.equal(shotCalls().length, 2);
  assert.equal(shotTask().error, feedback);
  assert.equal(f.active.goalTeam.tasks.find(t => t.id === 'sound').status, 'completed');
  await f.execute('changed-upstream', { reviseTaskIds: ['story'] });
  assert.equal(f.active.goalTeam.tasks.find(t => t.id === 'story').version, 2);
  assert.equal(shotCalls().length, 2);
  assert.equal(shotTask().error, feedback);
  const next = fixture('super', undefined, [], () => JSON.stringify({
    output: { rows: [{ durationSeconds: 5, plotDescription: '港口起雾。' }] }, artifactRefs: [], selfCheck: [],
  }));
  next.doc.turns.push({ turnId: 'prior-turn', agentMode: 'super', goalTeam: f.active.goalTeam });
  await next.execute('user-revision', { previousGoalTurnId: 'prior-turn', reviseTaskIds: ['shots'] });
  assert.equal(next.active.goalTeam.tasks.find(t => t.id === 'shots').status, 'completed');
});

test('质检格式无效时复核同一稿一次，成功后才交给下游', async () => {
  let reviews = 0;
  const f = fixture('super', query => query.task.id === 'story' && ++reviews === 1
    ? '{"pass":"true"}' : verdict());
  await f.execute();
  const calls = f.calls.map(({ request }) => [request.kind, request.task.id, request.task.version]);
  assert.deepEqual(calls, [['work', 'story', 1], ['review', 'story', 1], ['review', 'story', 1], ['work', 'shots', 1], ['review', 'shots', 1]]);
  assert.equal(f.active.goalTeam.tasks[0].reviewHistory.length, 1);
});

test('两次格式错误只退回当前稿一次，下游随后使用已审核的第二稿', async () => {
  const f = fixture('super', query => query.task.id === 'story' && query.task.version === 1
    ? '生成了说明，缺少质检结论' : verdict());
  await f.execute();
  assert.deepEqual(f.active.goalTeam.tasks[0].reviewHistory.map(review => [review.version, review.approved]), [[1, false], [2, true]]);
  assert.equal(f.calls.filter(({ request }) => request.kind === 'review' && request.task.id === 'story' && request.task.version === 1).length, 2);
  assert.equal(f.active.goalTeam.tasks[1].dependencyVersions.story, 2);
});

test('必验项未核实暂缓交付，可选项未核实则保留证据并交给下游', async () => {
  for (const required of [true, false]) {
    const unchecked = [{ id: 'reference', reason: '未提供参考素材' }];
    const f = fixture('super', query => query.task.id === 'story' ? verdict(true, '已审阅正文', unchecked) : verdict());
    f.entry.reviewerModelRef = { provider: 'test', modelId: 'review-only' };
    const check = { id: 'reference', instruction: '与参考素材核对', required };
    await f.execute('checklist', { tasks: [{ ...tasks[0], acceptance: { checks: [check] } }, tasks[1]] });
    const [story, shots] = f.active.goalTeam.tasks;
    assert.equal(story.status, required ? 'failed' : 'completed');
    assert.equal(shots.status, required ? 'blocked' : 'completed');
    assert.equal(story.reviewHistory.length, 1);
    assert.equal(story.reviewHistory[0].verification, 'unchecked');
    assert.deepEqual(story.reviewHistory[0].unchecked, unchecked);
    assert.equal(story.reviewHistory[0].approved, !required);
    assert.ok(f.calls[1].request.checklist[0].required);
    assert.deepEqual(f.calls[1].request.checklist[1], check);
    assert.deepEqual(f.calls.map(call => call.model.id), required ? ['current', 'review-only'] : ['current', 'review-only', 'current', 'review-only']);
  }
});

test('配置的质检模型不可用时保留未核实状态，仍先执行确定规则', async () => {
  const f = fixture('super');
  f.entry.reviewerModelRef = { provider: 'test', modelId: 'missing' };
  await f.execute('review-unavailable', { tasks: [tasks[0], { ...tasks[1], id: 'empty', dependsOn: [], acceptance: { minChars: 50 } }] });
  const [story, invalid] = f.active.goalTeam.tasks;
  assert.match(story.error, /质检模型不可用/);
  assert.equal(story.reviewHistory.at(-1).verification, 'unchecked');
  assert.equal(invalid.reviewHistory.at(-1).source, 'rules');
  assert.ok(f.calls.every(call => call.request.kind === 'work'));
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

test('自动续跑沿用已绑定的目标，即使有另一个更新的目标', async () => {
  const original = fixture('super'); await original.execute();
  const source = { ...structuredClone(original.active), turnId: 'origin' };
  const other = { ...structuredClone(source), turnId: 'other' };
  other.goalTeam.goal = '另一个目标';
  const resumed = fixture('super');
  resumed.doc.turns.push(source, other);
  resumed.active.continuationId = 'receipt';
  resumed.active.goalSourceTurnId = source.turnId;
  resumed.active.userText = '【自动继续】';
  const reply = await resumed.execute('resume', { previousGoalTurnId: 'latest' });
  assert.equal(JSON.parse(reply.content[0].text).goal, source.goalTeam.goal);
  assert.equal(resumed.calls.length, 0);
});

test('已绑定的手工稿由宿主读取并直接自检，随机节点不能替换交付物', async () => {
  const start = fixture('super'); await start.execute();
  const first = { ...structuredClone(start.active), turnId: 't1' };
  first.goalTeam.tasks[0].deliveryRef = { nodeId: 'node-a', kind: 'text', revision: 1 };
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
  assert.deepEqual(next.active.goalTeam.tasks[0].deliveryRef, { nodeId: 'node-a', kind: 'text', revision: 2 });
});

for (const [scenario, review] of [
  ['质检退回', () => verdict(false, '补上结尾')],
  ['质检请求中断', () => { throw new Error('scripted interruption'); }],
]) {
  test(`手工稿${scenario}后停在本轮，用户再次保存后可复检同一个节点`, async () => {
    const start = fixture('super'); await start.execute();
    const first = { ...structuredClone(start.active), turnId: 't1' };
    first.goalTeam.nodeBindings = [{ taskId: 'story', nodeId: 'node-a', version: 1 }];
    const edit = { taskId: 'story', nodeId: 'node-a' };
    const next = fixture('super', review,
      [{ id: edit.nodeId, type: 'text', metadata: { content: '第一次手改' } }]);
    next.doc.turns.push(first);
    next.active.goalRevision = { sourceTurnId: first.turnId, taskIds: [edit.taskId], editedNode: edit };
    const rejected = await next.execute('reject', {});
    assert.deepEqual(await next.execute('auto-rewrite', { reviseTaskIds: [edit.taskId] }), rejected);
    assert.deepEqual(next.calls.map(({ request }) => request.kind), ['review']);

    const failed = { ...structuredClone(next.active), turnId: 't2' };
    assert.equal(failed.goalTeam.nodeBindings[0].version, 1);
    const retry = fixture('super', undefined, [{ id: edit.nodeId, type: 'text', metadata: { content: '修正结尾后保存' } }]);
    retry.doc.turns.push(first, failed);
    retry.active.goalRevision = { sourceTurnId: failed.turnId, taskIds: [edit.taskId], editedNode: edit };
    assert.equal(validGoalRevision(retry.active.goalRevision, retry.doc.turns), true);
    await retry.execute('explicit-edit', {});
    assert.equal(retry.calls[0].request.output, '修正结尾后保存');
    assert.equal(retry.active.goalTeam.tasks[0].status, 'completed');
    assert.equal(retry.active.goalTeam.tasks[0].version, 3);
  });
}

test('manual re-review keeps the earlier receipt until the saved draft passes and uses the original acceptance plan', async () => {
  const start = fixture('super');
  await start.execute('begin', { tasks: [{ ...tasks[0], acceptance: { minChars: 6 } }, tasks[1],
    { id: 'look', role: 'visual', instruction: '独立的色彩卡' }] });
  const first = { ...structuredClone(start.active), turnId: 't1' };
  first.goalTeam.tasks[0].deliveryRef = { nodeId: 'node-a', kind: 'text', revision: 1 };
  const edit = { taskId: 'story', nodeId: 'node-a' };
  const node = { id: edit.nodeId, type: 'text', metadata: { content: '短稿' } };
  const next = fixture('super', undefined, [node]);
  next.doc.turns.push(first);
  next.active.goalRevision = { sourceTurnId: first.turnId, taskIds: [edit.taskId], editedNode: edit };
  await next.execute('edit', { tasks: [{ ...tasks[0], acceptance: {} }], reviseTaskIds: ['look'] });
  const [failed, blocked, look] = next.active.goalTeam.tasks;
  assert.deepEqual(next.calls, []);
  assert.equal(failed.deliveryRef.revision, 1);
  assert.equal(failed.reviewHistory.at(-1).source, 'rules');
  assert.equal(blocked.status, 'blocked');
  assert.deepEqual(look, first.goalTeam.tasks[2]);
});

test('an edit made during review defers binding and downstream model calls until the newest saved draft is read', async () => {
  const start = fixture('super'); await start.execute();
  const first = { ...structuredClone(start.active), turnId: 't1' };
  first.goalTeam.tasks[0].deliveryRef = { nodeId: 'node-a', kind: 'text', revision: 1 };
  const edit = { taskId: 'story', nodeId: 'node-a' };
  const node = { id: edit.nodeId, type: 'text', metadata: { content: '第一次保存' } };
  const next = fixture('super', () => {
    node.metadata.content = '第二次保存';
    return verdict();
  }, [node]);
  next.doc.turns.push(first);
  next.active.goalRevision = { sourceTurnId: first.turnId, taskIds: [edit.taskId], editedNode: edit };
  await next.execute('edit', {});
  const failed = { ...structuredClone(next.active), turnId: 't2' };
  assert.equal(failed.goalTeam.tasks[0].reviewHistory.at(-1).verification, 'unchecked');
  assert.equal(failed.goalTeam.tasks[0].deliveryRef.revision, 1);
  assert.deepEqual(next.calls.map(({ request }) => request.kind), ['review']);
  const retry = fixture('super', undefined, [node]);
  retry.doc.turns.push(first, failed);
  retry.active.goalRevision = { ...next.active.goalRevision, sourceTurnId: failed.turnId };
  await retry.execute('retry', {});
  assert.equal(retry.active.goalTeam.tasks[0].deliveryRef.revision, 3);
  assert.equal(retry.active.goalTeam.tasks[0].output, '第二次保存');
});

test('undo restores the earlier goal binding as the active source for a hand edit', async () => {
  const start = fixture('super'); await start.execute();
  const first = { ...structuredClone(start.active), turnId: 't1' };
  first.goalTeam.tasks[0].deliveryRef = { nodeId: 'node-a', kind: 'text', revision: 1 };
  const newer = { ...structuredClone(first), turnId: 't2', undone: true, change: { updatedNodeIds: ['node-a'] } };
  newer.goalTeam.sourceTurnId = 't1';
  newer.goalTeam.tasks[0].version = 2;
  newer.goalTeam.tasks[0].deliveryRef.revision = 2;
  const edit = { taskId: 'story', nodeId: 'node-a' };
  const revision = { sourceTurnId: 't1', taskIds: [edit.taskId], editedNode: edit };
  const node = { id: edit.nodeId, type: 'text', metadata: { content: '在恢复的节点上手工修改' } };
  const next = fixture('super', undefined, [node]);
  next.doc.turns.push(first, newer);
  assert.equal(goalRevisionSource(next.doc.turns, 'latest')?.turnId, 't1');
  assert.equal(validGoalRevision(revision, next.doc.turns), true);
  next.active.goalRevision = revision;
  await next.execute('edit-restored', {});
  assert.equal(next.active.goalTeam.tasks[0].output, node.metadata.content);
  assert.equal(next.active.goalTeam.sourceTurnId, 't1');
});

test('binding a preexisting node creates a new review source without rewriting the node', async () => {
  const f = fixture('super'); await f.execute();
  const task = f.active.goalTeam.tasks[0];
  const node = { id: 'existing', type: 'text', metadata: { content: task.output } };
  const tool = createGoalDeliveryTool({ entry: f.entry, state: async () => f.doc, readCanvas: async () => ({ nodes: [node] }),
    update: async (_, mutate) => mutate(f.doc), authorization: async () => {} });
  await tool.execute('binding', { deliveries: [{ taskId: task.id, nodeId: node.id, kind: 'text', revision: task.version }] }, undefined,
    { reportProgress: async () => {} });
  const turn = { ...f.active, toolCalls: f.entry.log };
  const turns = [{ turnId: 'normal', change: { createdNodeIds: [node.id] } }, turn];
  assert.equal(validGoalRevision({ sourceTurnId: turn.turnId, taskIds: [task.id], editedNode: { taskId: task.id, nodeId: node.id } }, turns), true);
});
