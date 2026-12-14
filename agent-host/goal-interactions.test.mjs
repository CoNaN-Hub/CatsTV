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

test('project tool rejects missing output then assigns shared help before posting a clean graph', async () => {
  const state = goalTurn();
  state.doc.active.userText = '交付2张文本卡。';
  const posted = [];
  const start = goalProjectTool({ ...state, projects: { async start(_entry, spec) {
    posted.push(spec);
    return { id: 'project', tasks: spec.tasks };
  } } });
  const tasks = ['甲', '乙'].map((title, i) => ({ id: 't' + i, title, kind: 'text', instruction: '写人物简介',
    assistance: [{ specialty: 'facts', question: '核对两位主角的人物关系' }] }));
  await assert.rejects(start.execute('bad', {goal:'人物',tasks:tasks.slice(0,1)}), /2张/);
  const plan = validateToolArguments(start, {name:start.name,arguments:{goal:'人物',tasks}});
  await start.execute('plan', plan);
  assert.equal(posted.length,1);
  const [helper,a,b] = posted[0].tasks;
  assert.equal(helper.kind,'analysis');
  assert.deepEqual(a.dependsOn,[helper.id]);
  assert.deepEqual(b.dependsOn,[helper.id]);
  assert.equal('assistance' in a,false);
});

test('coordinator fills a scoped missing draft once, connects every cited source and rejects inferred cycles', async () => {
  const state = goalTurn();
  state.doc.active.userText = '新建文字卡：《场记》、《人物设定》和《旁白》\n《旁白》：根据《场记》和《人物设定》写一段旁白';
  const tasks = [{ id: 'draft_1', title: '场记', kind: 'text', instruction: '写场记' },
    { id: 'cast', title: '人物设定', kind: 'text', instruction: '写人物' }];
  const saved = [];
  const start = goalProjectTool({ ...state, projects: { async start(_entry, plan) {
    saved.push(plan.tasks);
    return { id: 'goal', tasks: plan.tasks };
  } } });
  await start.execute('start', { goal: '雾桥档案', tasks });
  assert.equal(saved[0].length, 3);
  assert.equal(saved[0][2].id, 'draft_2');
  assert.deepEqual(saved[0][2].dependsOn, ['draft_1', 'cast']);
  assert.deepEqual(saved[0][2].acceptance.checks, ['根据《场记》和《人物设定》写一段旁白']);
  tasks[0].instruction = '使用《旁白》写场记';
  await assert.rejects(start.execute('start', { goal: '雾桥档案', tasks }), /循环等待/);
  state.doc.active.userText = '新建文字卡：《未指定内容》';
  await assert.rejects(start.execute('start', { goal: '雾桥档案', tasks }), /未指定内容/);
  assert.equal(saved.length, 1);
});

test('open creative briefs route each original requirement before dispatch and leave internal research alone', async () => {
  const state = goalTurn();
  state.doc.active.userText = '希望看得出镜头怎么拍、听得出声音如何埋伏笔，结尾留一个反转。创作方式你决定。';
  const posted = [];
  const start = goalProjectTool({ ...state, projects: { async start(_entry, spec) {
    posted.push(spec);
    return { id: 'project', tasks: spec.tasks };
  } } });
  const outcomes = ['资料', '镜头', '声音'].map((title,i) => ({
    title, kind: i ? 'text' : 'analysis', specialist: '专员', brief: '独立完成', checks: ['简短'] }));
  await assert.rejects(start.execute('bad', { goal: '开场', outcomes }), /结尾留一个反转/u);
  assert.equal(posted.length, 0);
  outcomes[1].checks.push('结尾留一个反转');
  await assert.rejects(start.execute('detached', { goal: '开场', outcomes }), /资料.*needs/);
  outcomes[1].needs = ['资料'];
  await start.execute('ok', { goal: '开场', outcomes });
  const [notes, visual, sound] = posted[0].tasks;
  assert.deepEqual(notes.acceptance.checks, ['简短']);
  assert.deepEqual(visual.acceptance.checks, ['简短', '结尾留一个反转', '希望看得出镜头怎么拍']);
  assert.deepEqual(sound.acceptance.checks, ['简短', '听得出声音如何埋伏笔']);
});

test('numbered checklists follow the matching specialist even when task names differ', async () => {
  const state = goalTurn();
  const saved = [];
  const start = goalProjectTool({ ...state, projects: { async start(_entry, spec) {
    saved.push(spec.tasks);
    return { id: 'project', tasks: spec.tasks };
  } } });
  const tasks = ['摄影方案', '听觉设计'].map((title, i) => ({
    id: 'draft_' + i, title, kind: 'text', instruction: '完成方案' }));
  state.doc.active.userText = '验收要求：\n1. 镜头采用低机位\n2. 声音逐渐减弱\n3. 交代时代';
  await assert.rejects(start.execute('bad', { goal: '方案', tasks }), /交代时代/);
  assert.equal(saved.length, 0);
  tasks[0].acceptance = { checks: ['交代时代'] };
  await start.execute('ok', { goal: '方案', tasks });
  assert.deepEqual(saved[0].map(t => t.acceptance.checks), [['交代时代', '镜头采用低机位'], ['声音逐渐减弱']]);
});

test('unfamiliar explicit constraints need a real delivery owner before dispatch', async () => {
  const state = goalTurn();
  const posted = [];
  const start = goalProjectTool({ ...state, projects: { async start(_entry, spec) {
    posted.push(spec);
    return { id: 'project', tasks: spec.tasks };
  } } });
  const tasks = ['资料', '摄影设计', '拟音设计'].map((title, i) =>
    ({ id: 'plan_' + i, title, kind: i ? 'text' : 'analysis', instruction: '完成方案' }));
  const rule = '铜铃必须在第二次停电之前落地';
  state.doc.active.userText = '请制作两份方案。' + rule + '。台词是「你必须回来」。必须并行完成。';
  tasks[0].acceptance = { checks: [rule] };
  await assert.rejects(start.execute('bad', { goal: '方案', tasks }), /铜铃必须/);
  assert.equal(posted.length, 0);
  tasks[1].instruction = '摄影要点。' + rule;
  await start.execute('ok', { goal: '方案', tasks });
  assert.deepEqual(posted[0].tasks[1].acceptance.checks, [rule]);
  assert.equal(posted[0].tasks[2].acceptance, undefined);
});

test('a typed delivery list restores an omitted draft with its nested brief before dispatch', async () => {
  const state = goalTurn();
  const manifest = '交付清单：\n- 文本卡《场记》\n- Markdown 卡《旁白》\n  - 根据《场记》写一段旁白\n  - 逐字保留「铁轨」';
  state.doc.active.userText = manifest;
  const tasks = [{ id: 'notes', title: '场记', kind: 'text', instruction: '写场记' }];
  const saved = [];
  const start = goalProjectTool({ ...state, projects: { async start(_entry, plan) {
    saved.push(plan.tasks);
    return { id: 'goal', tasks: plan.tasks };
  } } });
  const submit = () => start.execute('start', { goal: '月台', tasks });
  await submit();
  const draft = saved[0][1];
  assert.equal(draft.kind, 'markdown');
  assert.deepEqual(draft.dependsOn, ['notes']);
  assert.deepEqual(draft.acceptance.checks, ['根据《场记》写一段旁白', '逐字保留「铁轨」']);
  for (const request of ['仅规划\n' + manifest, manifest.replace('Markdown 卡', '分镜卡'), manifest.replace('交付清单', '验收标准').replace('《旁白》', '《旁白》：保留原话')]) {
    state.doc.active.userText = request;
    await assert.rejects(submit(), /旁白/);
  }
  assert.equal(saved.length, 1);
});

test('声画同步交由后台联审，只有单一专业或关闭联审时不能丢掉要求', async () => {
  const state = goalTurn();
  const saved = [];
  const start = goalProjectTool({ ...state, projects: { async start(_entry, plan) {
    saved.push(plan);
    return { id: 'goal', tasks: plan.tasks };
  } } });
  const tasks = ['摄影方案', '拟音方案'].map((title, i) => ({
    id: 'plan_' + i, title, kind: 'text', instruction: '独立完成', ...(i ? { dependsOn: ['plan_0'] } : {}),
  }));
  state.doc.active.userText = '画面要与声音同步。';
  const submit = list => start.execute('sync', { goal: '短片', tasks: list });
  await assert.rejects(submit([tasks[0], { ...tasks[1], title: '片名' }]), /画面要与声音同步/);
  state.doc.active.userText += '跳过审核。';
  await assert.rejects(submit(tasks), /画面要与声音同步/);
  state.doc.active.userText = '画面要与声音同步。';
  await submit(tasks);
  const { addJointReview } = await import('./goal-joint-review.mjs');
  const plan = addJointReview(saved[0].tasks.map(t => ({ ...t, deliverToCanvas: true })), saved[0].userRequest);
  assert.equal(plan[2].qualityGate, 'joint-repair');
  assert.deepEqual(plan[2].dependsOn, ['plan_0', 'plan_1']);
});

test('open planning returns incomplete independent work to the coordinator before project creation', async () => {
  const state = goalTurn();
  const saved = [];
  const start = goalProjectTool({ ...state, projects: { async start(_entry, plan) {
    saved.push(plan);
    return { id: 'goal', tasks: plan.tasks };
  } } });
  const submit = (...roles) => start.execute('start', { goal: '短片', outcomes: roles.map(specialist =>
    ({ title: specialist + '成稿', specialist, brief: '写现场可用的方案', kind: 'text', checks: ['现场可执行'] })) });
  for (const request of ['请给我一份摄影方案和一份声音方案。', '一份摄影方案，另一份录音方案。', '摄影和录音分别出一份方案。']) {
    state.doc.active.userText = request;
    await assert.rejects(submit('摄影与录音'), /分别安排/);
  }
  assert.equal(saved.length, 0);
  await submit('摄影', '拟音');
  assert.equal(saved[0].tasks.length, 2);
  state.doc.active.userText = '摄影和旁白各自成稿。配乐和音效各一份。配乐只能用钢琴，音效只收雨声。';
  await assert.rejects(submit('摄影和配乐', '旁白和音效', '片名', '海报'), /4份/);
  assert.equal(saved.length, 1);
  await submit('摄影', '独白', '拟音', '作曲');
  const [, , effects, music] = saved[1].tasks;
  assert.deepEqual(effects.acceptance.checks, ['现场可执行', '音效只收雨声']);
  assert.deepEqual(music.acceptance.checks, ['现场可执行', '配乐只能用钢琴']);
});

test('a separate commission restores only its own missing draft and carries the original dependency', async () => {
  const state = goalTurn();
  const saved = [];
  const start = goalProjectTool({ ...state, projects: { async start(_entry, plan) {
    saved.push(plan.tasks);
    return { id: 'goal', tasks: plan.tasks };
  } } });
  const tasks = [{ id: 'start', title: '开场', kind: 'text', instruction: '写开场' }];
  const submit = () => start.execute('start', { goal: '桥', tasks });
  const brief = '根据《开场》必须逐字保留「桥下风声。人呢？」';
  const command = '另新建一张 Markdown 卡《声音设计》：' + brief + '。';
  state.doc.active.userText = '请创作开场。' + command;
  await submit();
  const [opening, sound] = saved[0];
  assert.equal(sound.kind, 'markdown');
  assert.deepEqual(sound.dependsOn, ['start']);
  assert.deepEqual(sound.acceptance.checks, [brief]);
  assert.doesNotMatch(JSON.stringify(opening), /桥下风声/);
  for (const prefix of ['仅规划。', '举例如下。', command]) {
    state.doc.active.userText = prefix + command;
    await assert.rejects(submit(), /声音设计/);
  }
  state.doc.active.userText = '写开场，台词是「喂。' + command + '」';
  await submit();
  assert.equal(saved[1].length, 1);
});

test('open plans route research named in acceptance to the responsible work before dispatch', async () => {
  const state = goalTurn();
  state.doc.active.userText = '为自然博物馆策划一场儿童夜游。';
  const saved = [];
  const start = goalProjectTool({ ...state, projects: { async start(_entry, plan) {
    saved.push(plan);
    return { id: 'goal', tasks: plan.tasks };
  } } });
  const item = (title, kind, check) => ({ title, kind, checks: [check], brief: '完成' + title, specialist: '策展人' });
  const research = item('展厅动线', 'analysis', '核对开放区域');
  const route = item('夜游路线', 'markdown', '核对每站时长');
  const poster = item('海报文案', 'text', '面向儿童');
  const submit = (...outcomes) => start.execute('start', { goal: '夜游', outcomes });
  await assert.rejects(submit(research, route, poster), /展厅动线.*needs/);
  const summary = { ...item('资料汇总', 'analysis', '覆盖所有展厅'), needs: ['展厅动线'] };
  await assert.rejects(submit(research, summary, route, poster), /资料汇总.*needs/);
  await assert.rejects(submit(research, { ...route, checks: ['台词「根据《展厅动线》出发」'] }, poster), /展厅动线.*needs/);
  assert.equal(saved.length, 0);
  await submit(research, { ...route, checks: ['依据《展厅动线》安排路线'] }, poster);
  assert.deepEqual(saved[0].tasks.map(t => t.dependsOn), [[], ['outcome_1'], []]);
});
