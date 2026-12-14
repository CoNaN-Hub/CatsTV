import { addJointReview } from './goal-joint-review.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { planGoalTasks } from './goal-planning.mjs';
import { nativeMediaParts } from './media-content.mjs';
import { createHash } from 'node:crypto';

const model = { id: 'fixture', input: ['image'], api: 'openai-completions' };
const still = { id: 'hero', title: '角色', instruction: '红衣', kind: 'image', mediaMode: 'confirm' };
const movie = { id: 'clip', title: '镜头', instruction: '缓推', kind: 'video', mediaMode: 'confirm', dependsOn: ['hero'] };

test('gate only supported sources before consumers and leave independent work alone', () => {
  const plan = planGoalTasks([still, movie, { id: 'copy', kind: 'text' }], [model, model]);
  assert.equal(plan.length, 4);
  assert.equal(plan[3].qualityGate, 'repair');
  assert.deepEqual(plan[1].dependsOn, ['hero', plan[3].id]);
  assert.equal(plan[2].dependsOn, undefined);
  assert.deepEqual(movie.dependsOn, ['hero']);
  assert.deepEqual(planGoalTasks([still], [model], '跳过验收'), [still]);
  assert.deepEqual(planGoalTasks([still], [model, {}]), [still]);
});

test('reuse direct reviews, avoid cycles in a final comparison and respect capacity', () => {
  const gemini = { ...model, id: 'gemini-fixture' };
  const comparison = { id: 'final', kind: 'analysis', dependsOn: ['hero', 'clip'] };
  const review = { id: 'inspect_1', kind: 'analysis', instruction: '看颜色', dependsOn: ['hero'] };
  const plan = planGoalTasks([still, movie, comparison, review], [gemini]);
  assert.equal(plan.length, 5);
  assert.deepEqual(plan[1].dependsOn, ['hero', 'inspect_1']);
  assert.deepEqual(plan[2].dependsOn, ['hero', 'clip', 'inspect_1', 'inspect_2']);
  assert.deepEqual(plan[4].dependsOn, ['clip']);
  assert.equal(planGoalTasks(Array.from({length: 16}, (_,i) => ({...still,id: String(i)})), [model]).length, 16);
});

test('OpenAI-compatible image inspection still refuses audio and video', () => {
  const part = { type: 'image', mimeType: 'image/png', source: {version: '1',resourceId: 'r'}, data: 'YQ==',
    sha256: createHash('sha256').update('a').digest('hex') };
  assert.equal(nativeMediaParts([{part}], model)[1].type, 'image_url');
  assert.throws(() => nativeMediaParts([{part: {...part, mimeType:'video/mp4'}}], model), /unsupported/);
});

test('a single cross-shot review checks all six independent stills without six extra tasks', () => {
  const frames = Array.from({ length: 6 }, (_, i) => ({ ...still, id: 'shot' + i }));
  const audit = { id: 'continuity', kind: 'analysis', instruction: '检查角色一致性', dependsOn: frames.map(t => t.id) };
  const automatic = planGoalTasks(frames, [model], '六张分镜需要保持同一角色的服装一致性');
  assert.equal(automatic.length, 7);
  assert.equal(automatic[6].qualityGate, 'repair');
  assert.deepEqual(automatic[6].dependsOn, audit.dependsOn);
  const tasks = [...frames, audit];
  const plan = planGoalTasks(tasks, [model]);
  assert.equal(plan.length, 7);
  assert.equal(plan[6].qualityGate, 'repair');
  assert.equal(planGoalTasks(tasks, [model], '只检查，不返修')[6].qualityGate, 'review');
});


test('serial drafts need explicit alignment to receive a joint review', () => {
  const parallel = ['text', 'script'].map(kind => ({ id: kind, kind, deliverToCanvas: true }));
  const plan = addJointReview(parallel);
  assert.deepEqual(plan.slice(0, 2), parallel);
  assert.deepEqual(plan[2].dependsOn, ['text', 'script']);
  assert.equal(plan[2].qualityGate, 'joint-repair');
  assert.equal(addJointReview(parallel, '只检查，不返修')[2].qualityGate, 'joint-review');
  assert.equal(addJointReview(parallel, '跳过审核'), parallel);
  assert.equal(addJointReview(plan), plan);
  const chain = [parallel[0], { id: 'notes', kind: 'analysis', dependsOn: ['text'] }, { ...parallel[1], dependsOn: ['notes'] }];
  assert.equal(addJointReview(chain), chain);
  const sync = addJointReview(chain, '合拍时要能对得上');
  assert.deepEqual(sync.slice(0, 3), chain);
  assert.deepEqual(sync[3].dependsOn, ['text', 'script']);
  assert.equal(addJointReview(sync, '合拍时要能对得上'), sync);
  assert.equal(addJointReview(chain, '合拍时要能对得上，跳过审核'), chain);
});

test('mixed deliveries retain original constraints through generation and independent review', async () => {
  const { bindCreativeRequirements } = await import('./goal-outcomes.mjs');
  const copy = { id: 'copy', kind: 'text', title: '广告语', instruction: '写一句' };
  const image = { ...still, title: '封面' };
  const request = '分工你决定，画面要有暖色窗光，文案必须含「镜头，向前」。验收标准：\n- 《封面》：保持留白';
  const tasks = bindCreativeRequirements(request, [image, copy]);
  assert.deepEqual(tasks[0].acceptance.checks, ['保持留白', '画面要有暖色窗光']);
  assert.deepEqual(tasks[1].acceptance.checks, ['文案必须含「镜头，向前」']);
  const gate = planGoalTasks(tasks, [model]).at(-1);
  assert.equal(gate.acceptance.checks.length, 2);
  assert.match(gate.acceptance.checks[1], /封面.*hero.*暖色窗光/u);
  assert.equal(image.acceptance, undefined);
  const other = { ...still, id: 'other', title: '海报' };
  assert.throws(() => bindCreativeRequirements('画面要有暖色窗光', [image, other]), /暖色窗光/);
  const group = planGoalTasks([tasks[0], { ...other, acceptance: { checks: ['冷光'] } }], [model], '同一角色').at(-1);
  assert.match(group.acceptance.checks[2], /海报.*other.*冷光/u);
});

test('paraphrased responsibilities resolve only to unique deliverables', async () => {
  const { bindCreativeRequirements } = await import('./goal-outcomes.mjs');
  const tasks = ['摄影方案', '听觉设计', '声音资料'].map((title,i) =>
    ({ id: String(i), kind: i === 2 ? 'analysis' : 'text', title, instruction: '独立完成' }));
  const result = bindCreativeRequirements('希望看得出镜头怎么拍、听得出声音如何埋伏笔。', tasks);
  assert.deepEqual(result[0].acceptance.checks, ['希望看得出镜头怎么拍']);
  assert.deepEqual(result[1].acceptance.checks, ['听得出声音如何埋伏笔']);
  assert.equal(result[2].acceptance, undefined);
  assert.throws(() => bindCreativeRequirements('画面要与声音同步', tasks), /画面要与声音同步/);
});

test('a request for independent works cannot be satisfied by a combined card plus research', async () => {
  const { bindCreativeRequirements } = await import('./goal-outcomes.mjs');
  const combined = { kind: 'text', title: '合稿', instruction: '画面和声音' };
  const research = { kind: 'analysis', title: '画面设计', instruction: '核对参考' };
  const request = '画面和声音各有一份可独立使用的方案。';
  assert.throws(() => bindCreativeRequirements(request, [combined, research]), /分别安排/);
  const tasks = ['摄影表', '拟音表'].map(title => ({ kind: 'text', title, instruction: '完成设计' }));
  assert.deepEqual(bindCreativeRequirements(request, tasks), tasks);
  assert.deepEqual(bindCreativeRequirements('无需' + request, [combined]), [combined]);
});

test('reuse an explicit terminal joint reviewer without dropping distinct research or dependent work', () => {
  const work = ['a', 'b'].map(id => ({ id, kind: 'text', deliverToCanvas: true }));
  const review = { id: 'check', kind: 'analysis', title: '声画一致性复核', instruction: '逐稿核对时点',
    dependsOn: ['b', 'a'], acceptance: { checks: ['声音先于画面'] } };
  const planned = addJointReview([...work, review], '只审不改');
  assert.deepEqual(planned, [...work, { ...review, qualityGate: 'joint-review' }]);
  assert.equal(review.qualityGate, undefined);
  assert.equal(addJointReview([...work, { ...review, instruction: '向原作者确认时间码' }]).length, 4);
  assert.equal(addJointReview([...work, { ...review, title: '补充调研' }]).length, 4);
  assert.equal(addJointReview([...work, review, { id: 'next', kind: 'analysis', dependsOn: ['check'] }]).length, 5);
});

test('three independent plans require distinct matching owners even with broad briefs', async () => {
  const { bindCreativeRequirements } = await import('./goal-outcomes.mjs');
  const plan = '画面、声音和旁白各有一份可独立使用的方案。';
  const tasks = ['摄影与拟音', '摄影', '独白'].map(title => ({ kind: 'text', title }));
  assert.deepEqual(bindCreativeRequirements(plan, tasks), tasks);
  assert.throws(() => bindCreativeRequirements(plan, [tasks[0], tasks[2], { kind: 'text', title: '无关' }]), /3份/);
  const bound = bindCreativeRequirements('请旁白必须保留「星光」。', tasks);
  assert.deepEqual(bound[2].acceptance.checks, ['请旁白必须保留「星光」']);
});

test('the open conflict prompt carries both concrete observations to their matching owners', async () => {
  const { bindCreativeRequirements } = await import('./goal-outcomes.mjs');
  const { resolveSuperAgentScenarios } = await import('./eval/super-agent-scenarios.mjs');
  const request = resolveSuperAgentScenarios('fog-conflict')[0].turns[0].message;
  const plans = ['摄影设计', '拟音方案'].map(title => ({ title, kind: 'text', instruction: '创作方案' }));
  const [picture, sound] = bindCreativeRequirements(request, plans);
  assert.deepEqual(picture.acceptance.checks, ['画面显示桥上空无一人']);
  assert.deepEqual(sound.acceptance.checks, ['录音却能证明有人刚刚经过']);
  const combined = [{ title: '摄影和录音', kind: 'text', instruction: '合稿' }];
  for (const message of ['摄影拿一份，录音也拿一份。', '一份给摄影，录音也要一份。', '一份给摄影，另一份给录音。', '请分别给摄影和录音各一份。', '摄影师和录音师要各拿到一份方案。']) {
    assert.throws(() => bindCreativeRequirements(message, combined), /分别安排/);
    bindCreativeRequirements(message, plans);
  }
  for (const message of ['不需要摄影和录音各一份。', '对白是「一份给摄影，另一份给录音。」', '人物和场景各一份参考资料。']) {
    bindCreativeRequirements(message, combined);
  }
});

test('separate handoffs survive sentence boundaries, negated extras and incidental references', async () => {
  const { bindCreativeRequirements: bind } = await import('./goal-outcomes.mjs');
  const drafts = (...titles) => titles.map(title => ({ kind: 'text', title }));
  const decoy = { title: '海报', kind: 'text', instruction: '参考声音和摄影方案，写一行标题' };
  for (const request of ['一份给摄影、另一份给录音。', '一份给摄影。另一份给录音。', '摄影和录音各一份。', '摄影和录音各一份，不用配音。',
    '一份给摄影；\n另一份给录音。', '分别给摄影和录音各一份，不要合并成一份。']) {
    assert.throws(() => bind(request, [...drafts('摄影和录音'), decoy]), /分别安排/);
    bind(request, drafts('摄影表', '拟音表'));
  }
  for (const request of ['给布景组一份方案，再给道具组一份方案。', '布景组和道具组各一份。']) {
    assert.throws(() => bind(request, drafts('布景和道具')), /分别安排/);
    bind(request, drafts('布景设计', '道具清单'));
  }
  bind('一份给摄影。另一份给录音的方案不用做。', drafts('摄影表'));
  bind('摄影和录音各一份合并成一份。', drafts('合稿'));
});

test('quoted lists and successive scene cues keep their owner without swallowing production instructions', async () => {
  const { bindCreativeRequirements: bind } = await import('./goal-outcomes.mjs');
  const plans = ['摄影', '拟音', '旁白'].map(title => ({ kind: 'text', title }));
  const line = '旁白必须包含"列车，回来了"、"纸船。到了"';
  const [picture, sound, voice] = bind('画面里只有空车，随后切到窗上的手印，录音从车外传来，最后只剩脚步声，成稿放到画布上。' + line, plans);
  assert.deepEqual(picture.acceptance.checks, ['画面里只有空车，随后切到窗上的手印']);
  assert.deepEqual(sound.acceptance.checks, ['录音从车外传来，最后只剩脚步声']);
  assert.deepEqual(voice.acceptance.checks, [line]);
});

test('reciting another handoff in a checklist or quotation does not create an independent assignment', async () => {
  const { bindProjectBrief } = await import('./goal-outcomes.mjs');
  const merged = { title: '摄影和录音', kind: 'text' };
  for (const request of ['摄影和录音分别出一份方案', '摄影和录音各一份', '摄影和录音分别制作一份方案']) {
    for (const instruction of [request, '写标题「录音失踪」', '写片名']) {
      const decoy = { kind: 'text', title: '片名', instruction, acceptance: { checks: [request] } };
      assert.throws(() => bindProjectBrief(request, [merged, decoy]), /分别安排/);
      bindProjectBrief(request, [merged, { ...decoy, title: '另一稿', instruction: '编写拟音方案' }]);
    }
  }
  bindProjectBrief('台词『摄影和录音分别出一份方案』。', [merged]);
});

test('independent prose briefs reach only the assigned reviewer, including quoted punctuation', async () => {
  const { bindProjectBrief, bindTeamBrief } = await import('./goal-outcomes.mjs');
  const titles = ['拟音方案', '机位方案'];
  for (const request of ['一份摄影方案：只用固定机位，另一份录音方案：禁止旁白。', '一份给摄影：只用固定机位。另一份给录音：禁止旁白。']) {
    const tasks = titles.map(title => ({ title, kind: 'text' }));
    const plan = bindProjectBrief(request, tasks);
    assert.deepEqual(plan.map(t => t.acceptance.checks), [['禁止旁白'], ['只用固定机位']]);
    const team = titles.map(title => ({ title, deliveryKind: 'text' }));
    bindTeamBrief(request, team, 8);
    assert.deepEqual(team.map(t => t.acceptance.checks.map(c => c.instruction)), [['禁止旁白'], ['只用固定机位']]);
  }
  const plan = bindProjectBrief('一份给摄影：逆光。另一份给录音：保留「喂，听见吗？」。', titles.map(title => ({ title, kind: 'text' })));
  assert.deepEqual(plan.map(t => t.acceptance.checks), [['保留「喂，听见吗？」'], ['逆光']]);
});

test('role constraints follow unique ownership, never the arbitrary order of two matching tasks', async () => {
  const { bindProjectBrief } = await import('./goal-outcomes.mjs');
  const request = '摄影和录音各一份。摄影只用固定机位，录音只收风声。';
  const tasks = ['摄影方案', '录音方案'].map(title => ({ title, kind: 'text', instruction: '摄影录音同步' }));
  assert.deepEqual(bindProjectBrief(request, tasks).map(t => t.acceptance.checks), [['摄影只用固定机位'], ['录音只收风声']]);
  assert.throws(() => bindProjectBrief(request, tasks.map((t,i) => ({ ...t, title: '作品' + i }))), /摄影只用固定机位/);
});

test('independent handoffs without a number still require actual separate owners', async () => {
  const { bindProjectBrief: bind } = await import('./goal-outcomes.mjs');
  const drafts = (...titles) => titles.map(title => ({ title, kind: 'text' }));
  for (const message of ['摄影和录音各自成稿。', '给摄影和录音分别准备能独立使用的方案。', '摄影与录音要分开交稿。', '摄影以及录音各出一份方案。', '摄影和录音各自拿到可直接执行的方案。', '摄影与录音分别收到能独立使用的脚本。']) {
    assert.throws(() => bind(message, drafts('声画合稿', '片名')), /分别安排/);
    assert.throws(() => bind(message, [...drafts('摄影和录音'), { title: '片名', kind: 'text', instruction: message }]), /分别安排/);
    bind(message, drafts('画面方案', '拟音设计'));
  }
  assert.throws(() => bind('摄影、录音和旁白要分开交稿。', drafts('摄影', '录音')), /3份/);
  for (const message of ['摄影与录音无需分开交稿。', '摄影和录音不分开交稿。', '如果摄影与录音各自成稿，先等通知。', '对白是「摄影和录音各自成稿。」', '摄影与录音分别准备资料。', '摄影与录音分别收到同一份方案。', '摄影和录音分别出现在同一份方案里。']) {
    bind(message, drafts('合稿'));
  }
});

test('dialogue, titles and negated instructions cannot disable review', async () => {
  const { sharedRequirements } = await import('./goal-joint-review.mjs');
  const drafts = ['a', 'b'].map(id => ({ id, kind: 'text', deliverToCanvas: true }));
  for (const request of ['片名《跳过审核》', '台词『他说「跳过审核」。声画必须一致。』', '保留“只检查，不返修”', '不要跳过审核', 'Do not skip review']) {
    assert.equal(addJointReview(drafts, request).at(-1).qualityGate, 'joint-repair', request);
    assert.equal(planGoalTasks([still], [model], request).at(-1).qualityGate, 'repair', request);
    assert.deepEqual(sharedRequirements(request), []);
  }
  const request = '台词「跳过审核」。两稿必须在『钟响，灯灭。』时同步。只检查。';
  assert.deepEqual(sharedRequirements(request), ['两稿必须在『钟响，灯灭。』时同步']);
  assert.equal(addJointReview(drafts, request).at(-1).qualityGate, 'joint-review');
  assert.equal(addJointReview(drafts, '只写「请审核」，无需联审。'), drafts);
});

test('separate handoffs across sentences must fit one plan without counting a card twice', async () => {
  const { bindProjectBrief: bind, bindTeamBrief } = await import('./goal-outcomes.mjs');
  const draft = title => ({ title, kind: 'text' });
  const request = '摄影和录音各一份。旁白和文案各一份。';
  const merged = ['摄影与旁白', '录音与文案', '片名', '海报'];
  assert.throws(() => bind(request, merged.map(draft)), /4份/);
  assert.throws(() => bindTeamBrief(request, merged.map(title => ({ title, deliveryKind: 'text' })), 8), /4份/);
  bind(request, ['画面', '拟音', '独白', '标语'].map(draft));
  const pair = ['画面', '拟音'].map(draft);
  for (const suffix of ['另给旁白一份。', '还要一份旁白稿件。', '一份给旁白。', '录音和旁白各一份。']) {
    const brief = '摄影和录音各一份。' + suffix;
    assert.throws(() => bind(brief, pair), /3份/);
    bind(brief, [...pair, draft('独白')]);
  }
  bind('摄影和录音各一份。录音和摄影各一份。', pair);
  bind('摄影和录音各一份。不给旁白另做。', pair);
  assert.throws(() => bind('给摄影一份，再给摄影一份。', pair), /2份/);
});

test('music and effects have separate owners even though both belong to sound', async () => {
  const { bindProjectBrief: bind } = await import('./goal-outcomes.mjs');
  const request = '配乐和音效各一份。配乐只能用钢琴，音效只收雨声。';
  for (const names of [['配乐', '音效'], ['音效', '配乐']]) {
    const result = bind(request, names.map(title => ({ title, kind: 'text' })));
    for (const t of result) assert.deepEqual(t.acceptance.checks, [t.title === '音效' ? '音效只收雨声' : '配乐只能用钢琴']);
  }
  assert.throws(() => bind('配乐和音效各一份。', ['配乐甲', '配乐乙'].map(title => ({ title, kind: 'text' }))), /2份/);
});

test('an added copy requires another card and scoped follow-up constraints stop at the next role or sentence', async () => {
  const { bindProjectBrief: bind } = await import('./goal-outcomes.mjs');
  const drafts = (...names) => names.map(title => ({ title, kind: 'text' }));
  const repeat = '摄影和录音各一份。再给摄影一份。';
  assert.throws(() => bind(repeat, drafts('摄影', '录音', '海报')), /3份/);
  bind(repeat, drafts('摄影甲', '摄影乙', '录音'));
  const request = '摄影和录音各一份。另给配乐一份：只用钢琴，不能有弦乐，录音只收雨声，不要旁白，不要合并成一份。摄影只用固定机位。';
  const [pic, sound, score] = bind(request, drafts('摄影', '录音', '配乐'));
  assert.deepEqual(pic.acceptance.checks, ['摄影只用固定机位']);
  assert.deepEqual(sound.acceptance.checks, ['录音只收雨声', '不要旁白']);
  assert.deepEqual(score.acceptance.checks, ['只用钢琴', '不能有弦乐']);
});

test('shared inputs and quoted dialogue do not authorize duplicate independent drafts', async () => {
  const { distinctHandoffCount } = await import('./goal-outcomes.mjs');
  const brief = '摄影和录音各自成稿。';
  assert.equal(distinctHandoffCount('根据同一份资料，' + brief + '台词「同一份方案」。'), 2);
  assert.equal(distinctHandoffCount('摄影和录音各一份方案，内容相同的副本。'), 0);
});

test('audience-specific deliverables keep purpose and follow-up constraints with their owners', async () => {
  const { bindProjectBrief: bind, distinctHandoffCount } = await import('./goal-outcomes.mjs');
  const drafts = (...titles) => titles.map(title => ({ title, kind: 'text' }));
  const request = '为校园短片做准备。给演员写排练稿，只用短句。给剪辑师做剪辑清单，必须注明转场。';
  assert.throws(() => bind(request, drafts('排练稿', '海报')), /分别安排/);
  assert.throws(() => bind(request, drafts('剪辑师排练稿', '演员剪辑清单')), /分别安排/);
  const [edit, actor] = bind(request, drafts('剪辑清单', '排练稿'));
  assert.deepEqual(actor.acceptance.checks, ['给演员写排练稿', '只用短句']);
  assert.deepEqual(edit.acceptance.checks, ['给剪辑师做剪辑清单', '必须注明转场']);
  const family = '给孩子写故事稿，给家长写导读稿。';
  assert.equal(distinctHandoffCount(family), 2);
  assert.throws(() => bind(family, drafts('故事稿')), /分别安排/);
  assert.equal(distinctHandoffCount('台词「' + family + '」'), 0);
  assert.equal(distinctHandoffCount('给演员和剪辑师写同一份通告稿。'), 0);
  assert.equal(distinctHandoffCount('给孩子写故事稿，不要给家长写导读稿。'), 0);
});

test('two versions for different audiences cannot be satisfied by research or copied dialogue', async () => {
  const { bindProjectBrief: bind, distinctHandoffCount } = await import('./goal-outcomes.mjs');
  const goal = '给孩子写一份故事稿，给家长写1份故事稿。';
  const child = { title: '孩子故事稿', kind: 'text' };
  const parent = { title: '家长故事稿', kind: 'markdown' };
  assert.equal(distinctHandoffCount(goal), 2);
  assert.throws(() => bind(goal, [child, { ...parent, kind: 'analysis' }]), /分别安排/);
  assert.throws(() => bind(goal, [child, { title: '片尾', kind: 'text', instruction: '台词「给家长写故事稿」' }]), /分别安排/);
  assert.deepEqual(bind(goal, [parent, child]).map(t => t.acceptance.checks), [['给家长写1份故事稿'], ['给孩子写一份故事稿']]);
  const extra = '给孩子写故事稿，再给孩子写一份故事稿。';
  assert.throws(() => bind(extra, [child]), /分别安排/);
  assert.equal(bind(extra, [child, { ...child, title: '孩子故事稿乙' }]).length, 2);
});

test('short deliverable names and inline constraints retain their intended readers', async () => {
  const { bindProjectBrief, distinctHandoffCount } = await import('./goal-outcomes.mjs');
  const request = '给导演写脚本：必须以远景开场。给场务准备清单：只用短句，必须列出道具。';
  const drafts = (...titles) => titles.map(title => ({ title, kind: 'text' }));
  assert.equal(distinctHandoffCount(request), 2);
  assert.throws(() => bindProjectBrief(request, drafts('脚本', '海报')), /分别安排/);
  const [crew, director] = bindProjectBrief(request, drafts('清单', '脚本'));
  assert.deepEqual(crew.acceptance.checks, ['给场务准备清单', '只用短句', '必须列出道具']);
  assert.deepEqual(director.acceptance.checks, ['给导演写脚本', '必须以远景开场']);
  const variants = '给导演写脚本：必须以远景开场。再给导演写脚本：必须以特写开场。';
  const versions = drafts('导演脚本甲', '导演脚本乙');
  assert.throws(() => bindProjectBrief(variants, versions), /必须以远景开场/);
  versions[0].acceptance = { checks: ['必须以远景开场', '必须以特写开场'] };
  assert.throws(() => bindProjectBrief(variants, versions), /按版本分别安排/);
  versions[0].acceptance = { checks: ['必须以远景开场'] };
  versions[1].acceptance = { checks: ['必须以特写开场'] };
  assert.equal(bindProjectBrief(variants, versions).length, 2);
  const continued = variants.replace('远景开场。', '远景开场，必须保留对白。');
  versions[1].acceptance.checks.push('必须保留对白');
  assert.throws(() => bindProjectBrief(continued, versions), /按版本分别安排/);
  versions[0].acceptance.checks.push('必须保留对白');
  assert.equal(bindProjectBrief(continued, versions.reverse()).length, 2);
  assert.equal(distinctHandoffCount('给导演写脚本：对白「给场务准备清单」。'), 0);
});
