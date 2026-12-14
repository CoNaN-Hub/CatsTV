import { createGoalExtensions } from './goal-extensions.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { assignSpecialists, completeNamedDrafts, userCriteria, verifyCoverage } from './goal-contract.mjs';
import { reviewGoalDraft } from './goal-draft-review.mjs';
import { validateGoalTasks } from './goal-workers.mjs';

test('independent consumers share a read-only researcher, other branches stay runnable', () => {
  const assistance = [{ specialty: 'continuity', question: '上一场雨衣的颜色' }];
  const plan = [
    { id: 'assist_1', title: '旁白', assistance, instruction: '基于《场记》写旁白' },
    { id: 'shots', title: '分镜', assistance, instruction: '不要使用《场记》' },
    { id: 'record', title: '场记' },
  ];
  const [helper, narrator, shots, record] = assignSpecialists(plan);
  assert.equal(helper.kind, 'analysis');
  assert.equal(helper.id, 'assist_2');
  assert.deepEqual(narrator.dependsOn, ['record', helper.id]);
  assert.deepEqual(shots.dependsOn, [helper.id]);
  assert.equal(record.dependsOn, undefined);
  assert.equal(narrator.assistance, undefined);
  assert.throws(() => assignSpecialists(Array.from({length:16}, (_, i) => ({ id: String(i), assistance }))), /上限/);
});

test('automatic specialist roles do not grant generation or layout access', () => {
  const tasks = validateGoalTasks([{ id:'a', instruction:'写文案', deliveryKind:'text' },
    { id:'b', instruction:'镜头', deliveryKind:'script' }, { id:'c', title:'复核文案', instruction:'检查事实' }]);
  assert.deepEqual(tasks.map(t => t.role), ['writer','director','reviewer']);
});

test('coverage rejects omissions and leaves scoped criteria with their author', () => {
  const tasks = [{kind:'text',title:'旁白'}, {kind:'text',title:'导语'}];
  const request = '交付2张文本卡。\n验收要求：\n1. 《旁白》：不得出现「日落」\n2. 每张卡都必须包含「夜」\n3. 写清时间';
  assert.throws(() => verifyCoverage(request, tasks), /写清时间/);
  tasks[1].acceptance = { checks: ['写清时间'] };
  verifyCoverage(request, tasks);
  assert.deepEqual(userCriteria(request,tasks[1],false).map(c => c.instruction), ['必须包含「夜」','写清时间']);
  assert.throws(() => verifyCoverage(request, tasks.slice(0,1)), /2张/);
  assert.throws(() => verifyCoverage('交付物：《海报》', tasks), /海报/);
  verifyCoverage('不要创建3张文本卡', tasks);
});

test('an unsupported blanket pass on explicit storyboard criteria cannot approve delivery', async () => {
  const checklist = userCriteria('验收标准：雨夜', {}, true);
  const review = quote => reviewGoalDraft({ checklist, draft:'雨夜远景', feedbackLimit:300, pauseOnInvalid:true,
    ask: async () => JSON.stringify({pass:true,reasons:[],unchecked:[],citations:[{id:'user-1',quote}]}) });
  assert.equal((await review('晴空')).approved,false);
  assert.equal((await review('雨夜')).approved,true);
});

test('all named outputs are checked on a shared line', () => {
  assert.throws(() => verifyCoverage('交付物：《场记》、《旁白》', [{kind:'text', title:'场记'}]), /缺少.*旁白/);
});

test('missing dispatch receipt prompts once for explicit version binding without replaying a team', async () => {
  const entry = { generation: { permissionMode: 'canvas' }, turn: {}, toolNames: ['goal_team_run'] };
  const { onYield } = createGoalExtensions({ entry });
  const active = { agentMode: 'super', userText: '独立审稿，保存到画布并绑定已审核稿次。' };
  assert.equal(await onYield('回复', { ...active, userText: '说明分镜' }), undefined);
  assert.equal(await onYield('已完成', { ...active, goalTeam: { tasks: [] } }), undefined);
  assert.match((await onYield('已完成', active)).continue, /goal_team_run/);
  assert.equal(await onYield('无法派工', active), undefined);
});

test('numbered deliverables bind original criteria only to the matching type and owner', () => {
  const request = '交付清单：\n一、文本卡《旁白》：逐字保留「海风」\n二、分镜卡《开场》：分别标明音效\n验收标准：\n- 《开场》：夜景';
  const outputs = [{ kind: 'text', title: '旁白' }, { kind: 'script', title: '开场' }];
  verifyCoverage(request, outputs);
  assert.deepEqual(userCriteria(request, outputs[1], false).map(c => c.instruction), ['分别标明音效', '夜景']);
  assert.throws(() => verifyCoverage(request, [outputs[0], { kind: 'text', title: '开场' }]), /开场/u);
  assert.throws(() => verifyCoverage(request, [...outputs, outputs[1]]), /开场/u);
  assert.throws(() => verifyCoverage('另新建一张 Markdown 卡《声效》：注明方位。', outputs), /声效/u);
  assert.throws(() => verifyCoverage('只交付两张文本卡。', [...outputs,outputs[0],outputs[0]]), /2张/u);
  assert.throws(() => verifyCoverage('创建三张独立文本卡。', outputs), /3张/u);
  assert.throws(() => verifyCoverage('验收要求：\n- 《镜头》：保持一致', outputs), /镜头/u);
});

test('production constraints apply before dispatch, quoted lines are not commands', () => {
  const media = [{ kind: 'image', title: '海报' }];
  assert.throws(() => verifyCoverage('只做文字，不生成媒体。', media), /媒体/u);
  verifyCoverage('海报上写「不生成媒体」。', media);
  assert.throws(() => verifyCoverage('请在画布上交付一张可编辑的分镜表。', [{ kind: 'text' }]), /script/u);
  verifyCoverage('请在画布上交付一张可编辑的分镜表。', [{ kind: 'script' }]);
});

test('mixed inline manifest carries types forward but stops at reference titles', () => {
  const request = '交付物：文本卡《开场》、《旁白》、Markdown 卡《制作笔记》及分镜卡《结尾》，参考《海风》。';
  const tasks = ['开场', '旁白', '制作笔记', '结尾'].map((title, i) =>
    ({ title, kind: ['text', 'text', 'markdown', 'script'][i] }));
  verifyCoverage(request, tasks);
  for (const task of tasks) {
    assert.throws(() => verifyCoverage(request, tasks.filter(t => t !== task)), /缺少/);
    assert.throws(() => verifyCoverage(request, tasks.map(t => t === task ? { ...t, kind: 'audio' } : t)), /缺少/);
  }
  assert.throws(() => verifyCoverage('仅交付文字方案', [...tasks, {kind:'image', deliverToCanvas:false}]), /媒体/);
});

test('storyboard review cites actual field values rather than JSON keys or partial durations', async () => {
  const checklist = userCriteria('验收标准：铜铃落地', {}, true);
  const draft = JSON.stringify({ rows: [{ durationSeconds: 15, plotDescription: '铜铃落地。' }] });
  const review = quote => reviewGoalDraft({ checklist, draft, feedbackLimit: 300, pauseOnInvalid: true,
    ask: async () => JSON.stringify({ pass: true, reasons: [], unchecked: [], citations: [{ id: 'user-1', quote }] }) });
  for (const quote of ['plotDescription', '5', '。', 'rows', '15,"plotDescription"']) {
    assert.equal((await review(quote)).approved, false);
  }
  assert.equal((await review('铜铃落地')).approved, true);
});

test('plain and Markdown checklists preserve ownership without treating later notes as criteria', () => {
  const request = '## 交付清单\n\nMarkdown 卡《笔记》：记下天气\n分镜卡《桥上》：固定机位\n## 验收标准\n铜铃先落地\n雾里只见脚印\n备注：下次再配乐';
  const cards = [{ title: '笔记', kind: 'markdown' }, { title: '桥上', kind: 'script',
    acceptance: { checks: ['铜铃先落地', '雾里只见脚印'] } }];
  verifyCoverage(request, cards);
  assert.throws(() => verifyCoverage(request, cards.slice(1)), /笔记/);
  assert.deepEqual(userCriteria(request, cards[1], false).map(c => c.instruction),
    ['固定机位', '铜铃先落地', '雾里只见脚印']);
  const list = '验收标准：- [ ] 《桥上》：雨天\n（2）《笔记》：别漏风向';
  assert.deepEqual(userCriteria(list, cards[1], false).map(c => c.instruction), ['雨天']);
  assert.throws(() => verifyCoverage(list, cards.slice(1)), /笔记/);
});

test('explicit scheduling rules add missing edges without treating quoted dialogue as a dependency', () => {
  const tasks = [{ id: 'light', title: '灯光' }, { id: 'sound', title: '音效' }, { id: 'recap', title: '场记' }];
  const plan = assignSpecialists(tasks, '场记根据《灯光》整理，必须在灯光完成后执行。再执行 recap（场记，dependsOn 必须同时包含 light 和 sound）。');
  assert.deepEqual(plan[2].dependsOn, ['light', 'sound']);
  assert.deepEqual(assignSpecialists(tasks, '场记必须在灯光完成后执行。')[2].dependsOn, ['light']);
  assert.deepEqual(assignSpecialists(tasks, '台词是「场记必须在灯光完成后执行」。'), tasks);
  assert.throws(() => assignSpecialists(tasks, '执行 recap（dependsOn 必须包含 unknown）。'), /前置依赖/);
  assert.throws(() => assignSpecialists(tasks, '场记必须在灯光完成后执行。灯光必须在场记完成后执行。'), /循环等待/);
});

test('unquoted manifest headings keep the brief on the right card and preserve the requested type', () => {
  const goal = '## 交付清单\n- 分镜卡：预告：总时长6秒\n- Markdown 卡 **现场记录**：引用《海风》里的对白\n- 收音方案：空桥时脚步消失\n备注：只在现场使用';
  const tasks = [{kind:'script',title:'预告'}, {kind:'markdown',title:'现场记录'}, {kind:'text',title:'收音方案'}];
  verifyCoverage(goal, tasks);
  for (const task of tasks) {
    assert.throws(() => verifyCoverage(goal, tasks.filter(t => t !== task)), new RegExp(task.title));
  }
  assert.throws(() => verifyCoverage(goal, tasks.map(t => ({ ...t, kind: 'text' }))), /预告/);
  assert.deepEqual(tasks.map(t => userCriteria(goal, t, false).map(c => c.instruction)),
    [['总时长6秒'], ['引用《海风》里的对白'], ['空桥时脚步消失']]);
  verifyCoverage('背景：预告：总时长6秒\n交付物：文本卡：《收音方案》', tasks.slice(2));
});

test('nested delivery checks stay on their parent, globals reach every draft and subsequent notes stay out', () => {
  const goal = [
    '交付清单：', '- 文本卡《摄影方案》', '  - 固定机位', '  - [ ] 字幕：逐字保留「雾桥」',
    '- 文本卡：声音方案：交代声源', '  1. 逐字保留「潮铃」', '  2. 远处有脚步声',
    '- 每张卡都不得出现「广告」', '备注：以下只作参考', '  - 参考其他影片',
  ].join('\n');
  const tasks = ['摄影方案', '声音方案'].map(title => ({ title, kind: 'text' }));
  verifyCoverage(goal, tasks);
  assert.deepEqual(tasks.map(t => userCriteria(goal, t, false).map(c => c.instruction)), [
    ['固定机位', '字幕：逐字保留「雾桥」', '不得出现「广告」'],
    ['交代声源', '逐字保留「潮铃」', '远处有脚步声', '不得出现「广告」'],
  ]);
  const grouped = '交付物：\n- 《摄影方案》、《声音方案》\n  - 保留时间码\n- 《海报》\n  - 两行标题';
  for (const task of tasks) assert.deepEqual(userCriteria(grouped, task, false).map(c => c.instruction), ['保留时间码']);
});

test('quoted sentences preserve the complete brief without commissioning the cards mentioned inside dialogue', () => {
  const task = { title: '对白', kind: 'text' };
  const line = '逐字保留「停。另新建文字卡《花絮》。回来！」';
  const goal = '另新建文字卡《对白》：' + line + '。';
  assert.deepEqual(userCriteria(goal, task, false).map(c => c.instruction), [line]);
  verifyCoverage(goal, [task]);
  assert.throws(() => verifyCoverage(goal + '另新建文字卡《场记》。', [task]), /场记/);
});

test('a multiline quotation cannot dispatch a list of invented tasks', () => {
  const quote = '对白是「\n新建文字卡：《花絮》\n《花絮》：这句台词表示请求。\n交付清单：\n- 文本卡《海报》：写片名\n」';
  assert.deepEqual(completeNamedDrafts(quote, []), []);
  verifyCoverage(quote, []);
  const request = quote + '\n新建文字卡：《正文》\n《正文》：逐字保留「回来。\n晚了。」';
  assert.deepEqual(completeNamedDrafts(request, []).map(t => [t.title, t.instruction]), [['正文', '逐字保留「回来。\n晚了。」']]);
});

test('a compound card order counts all types and never treats internal work as delivery', () => {
  const order = '请在画布上只交付两张文本卡、一张 Markdown 卡和一张分镜卡。';
  const cards = ['text','text','markdown','script'].map(kind => ({ kind }));
  verifyCoverage(order, cards);
  assert.throws(() => verifyCoverage(order, cards.slice(0, 3)), /1张分镜卡/);
  assert.throws(() => verifyCoverage(order, [...cards, { kind: 'script' }]), /1张分镜卡/);
  assert.throws(() => verifyCoverage('创建一张文本卡与一张文字卡', [cards[0]]), /2张/);
  assert.throws(() => verifyCoverage('交付两张文本卡和一张分镜卡', [...cards.slice(0, 2), { kind: 'script', deliverToCanvas: false }]), /分镜卡/);
  verifyCoverage('不要交付两张文本卡和一张分镜卡。原话是『请，创建三张文本卡』。', []);
});

test('untyped manifest scopes nested requirements without silently adding new cards', () => {
  const request = '交付清单：\n- **摄影方案**\n  - 固定机位\n- 声音方案\n  - 潮铃先响\n备注：参考别人的文案';
  const tasks = ['摄影方案', '声音方案'].map(title => ({ title, kind: 'text' }));
  assert.throws(() => verifyCoverage(request, tasks.slice(0, 1)), /声音方案/);
  assert.deepEqual(completeNamedDrafts(request, []), []);
  verifyCoverage(request, tasks);
  assert.deepEqual(tasks.map(t => userCriteria(request, t, false).map(c => c.instruction)), [['固定机位'], ['潮铃先响']]);
  assert.throws(() => verifyCoverage('交付物：摄影方案、声音方案', [{ kind: 'text', title: '摄影方案' }]), /声音方案/);
  verifyCoverage('背景：摄影方案、声音方案\n交付物：\n- 不要生成配音方案\n- 参考人物小传', []);
});
