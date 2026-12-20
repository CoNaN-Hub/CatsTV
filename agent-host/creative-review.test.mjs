import { expect, test } from 'bun:test';
import { creativeReview, approvedReviewPrompts } from './creative-review.mjs';
import { createGoalExtensions } from './goal-extensions.mjs';
import { nativeExecutionReceipt } from './native-image-draft.mjs';

const media = { image: { model: 'local-pippit::图片模型 2.5 Pro' }, video: { model: 'local-dreamina::video' } };
const request = (userText, more = {}) => ({ agentMode: 'super', userText, nativeMedia: media, ...more });

test('a film advances only one reviewed deliverable per user message, even if full production is requested', () => {
  const turns = [];
  for (const [userText, phase] of [
    ['帮我做一条具有高级感的汽车品牌宣传片，全部做完直接交付。', 'concept'],
    ['B 方向太重了，改得轻盈点', 'concept'],
    ['选 A，直接做到最后', 'storyboard'],
    ['可以，但第三镜头先换成内饰特写', 'storyboard'],
    ['分镜没问题，就按这个做', 'prompts'],
    ['提示词有问题，再写一版', 'prompts'],
    ['提示词确认，开始生图', 'images'],
    ['先别生成视频，第二张图重新做一下', 'images'],
    ['图片没问题，继续', 'video'],
  ]) {
    const turn = request(userText, { turnId: 't' + turns.length });
    const review = creativeReview(turn, turns);
    expect(review?.phase, userText).toBe(phase);
    turns.push({ ...turn, creativeReview: review, reply: '交付本阶段成果', error: null, cancelled: false });
  }
});

test('a request for directions stays in concept, no follow-up, cancellation or unrelated request inherits consent', () => {
  for (const text of ['我想制作一个汽车宣传视频，但是我没有方向，你帮我想一下方案',
    '帮我做 30 秒品牌短片，分镜、关键画面、配乐和剪辑都交给你', '给我做一条含多个镜头的产品广告片',
    '请先想几个方向，之后写分镜、生图再合成视频']) {
    expect(creativeReview(request(text), [])?.phase, text).toBe('concept');
  }
  const first = { ...request('为汽车广告片想方向'), turnId: 'p', creativeReview: { phase: 'concept' }, reply: 'A/B' };
  for (const text of ['先不要继续', '这两个方案有区别吗？', '还没确认', '如果我选 A 会怎样？', '好，先停一下']) {
    expect(creativeReview(request(text), [first])?.phase, text).not.toBe('storyboard');
  }
  for (const more of [{ cancelled: true }, { error: '失败' }, { clarification: { questions: [] } }, { reply: '' }]) {
    expect(creativeReview(request('可以'), [{ ...first, ...more }])?.phase).not.toBe('storyboard');
  }
  expect(creativeReview(request('继续', { continuationId: 'internal' }), [first])?.phase).not.toBe('storyboard');
  for (const text of ['生成一张海边的照片', '画一张汽车广告片风格的照片', '生成一段 5 秒视频，镜头缓缓推近湖面',
    '用小云雀生成一张图片，紫色小猫坐在纸飞机上。', '为我生成一段海浪音效']) {
    expect(creativeReview(request(text), [first]), text).toBeUndefined();
  }
});

test('prompt approval binds the previous version only, including a scope limit and a new review on edits', () => {
  const prior = { creativeReview: { phase: 'prompts' }, turnId: 'story', reply:
    '第一镜\n```text\n蓝色晨雾\n```\n第二镜\n```text\n红色车尾灯\n```' };
  const approved = creativeReview(request('提示词确认，开始生图'), [prior]);
  expect(approvedReviewPrompts(approved, prior)).toEqual(['蓝色晨雾', '红色车尾灯']);
  for (const change of [{ cancelled: true }, { undone: true }, { turnId: 'changed' }, { error: '异常' }, { reply: '正文里提过图，但没有确认稿' }]) {
    expect(approvedReviewPrompts(approved, { ...prior, ...change })).toBeUndefined();
  }
  for (const text of ['确认之前还要改', '先停一下', '只做第一张', '可以，先只做第一张', '没问题，等我通知再执行']) {
    expect(approvedReviewPrompts(creativeReview(request(text), [prior]), prior), text).toBeUndefined();
  }
});

test('the runtime refuses cross-phase tools even when a model ignores the stage instructions', async () => {
  const run = phase => {
    const entry = { input: { creativeReview: { phase } }, superAgent: true, generation: {}, turn: { turnId: 'a' } };
    return createGoalExtensions({ entry, canvasId: 'canvas', state: async () => ({ active: entry.input }) });
  };
  for (const phase of ['concept', 'storyboard', 'prompts']) {
    const ext = run(phase);
    await expect(ext.beforeTool({ name: 'goal_project_start' }, { tasks: [{ kind: 'video' }] })).rejects.toThrow(/确认/);
    await expect(ext.beforeTool({ name: 'goal_team_run' }, { tasks: [{ media: { kind: 'image' } }] })).rejects.toThrow(/确认/);
    await expect(ext.beforeCanvasWrite('canvas.nodes.create', { nodes: [{ type: 'image', prompt: 'x' }] })).rejects.toThrow(/确认/);
    await expect(ext.beforeCanvasWrite('canvas.generation.propose', { kind: 'video' })).rejects.toThrow(/确认/);
    await expect(ext.beforeCanvasWrite('canvas.script.prepare', { script: {}, combineVideo: true })).rejects.toThrow(/确认/);
  }
  await expect(run('images').beforeCanvasWrite('canvas.nodes.create', { nodes: [{ type: 'image', prompt: 'x' }] })).resolves.toBeUndefined();
  await expect(run('images').beforeCanvasWrite('canvas.nodes.create', { nodes: [{ type: 'image' }, { type: 'video' }] })).rejects.toThrow(/确认/);
  await expect(run('images').beforeTool({ name: 'canvas_timeline_deliver', label: 'canvas.timeline.deliver' }, {})).rejects.toThrow(/确认/);
  await expect(run('video').beforeCanvasWrite('canvas.nodes.create', { nodes: [{ type: 'video' }] })).resolves.toBeUndefined();
});

test('only a specific choice or a single approved direction releases storyboarding', () => {
  const prior = { turnId: 'c', creativeReview: { phase: 'concept' }, reply: '方案 A 晨雾\n方案 B 夜色' };
  for (const msg of ['好', '继续', '好的，先不做', '可以吗', '确认一下预算', '很不错', 'A还是B呢', '我再想想', '各有什么区别']) {
    expect(creativeReview(request(msg), [prior])?.phase, msg).toBe('concept');
  }
  for (const msg of ['就按 B 来', '我选方案A', '第二种', 'B', '用 A 的方案继续']) {
    expect(creativeReview(request(msg), [prior]), msg).toMatchObject({ phase: 'storyboard', sourceTurnId: 'c' });
  }
  expect(creativeReview(request('继续'), [{ ...prior, reply: '方向定为雨夜，北京老街。' }])?.phase).toBe('storyboard');
});

test('questions, limits and system continuations never become reviewable replacements', () => {
  const prior = { creativeReview: { phase: 'prompts' }, turnId: 'p', reply: '```text\n车灯映在雨地\n```' };
  for (const msg of ['不可以', '可以吗', '可以，先不要执行', '确认费用', '先给我看下价格', '好，等我说继续', '提示词还没通过，别生图', '分镜要改', '可以，先做第一张', '我还没想好']) {
    expect(creativeReview(request(msg), [prior])?.phase, msg).not.toBe('images');
  }
  const paused = creativeReview(request('这一版大概要用多少积分？'), [prior]);
  expect(paused).toMatchObject({phase: 'prompts', hold: true});
  const after = creativeReview(request('提示词没问题，直接生图'), [prior, {turnId: 'q', creativeReview: paused, reply: '无法估算'}]);
  expect(approvedReviewPrompts(after, prior)).toEqual(['车灯映在雨地']);
  const revision = creativeReview(request('雨景再强一点'), [prior]);
  expect(revision?.phase).toBe('prompts');
  const updated = { ...prior, turnId: 'p2', creativeReview: revision, reply: '```text\n大雨倾盆\n```' };
  const confirmed = creativeReview(request('可以了，生图'), [prior, updated]);
  expect(approvedReviewPrompts(confirmed, updated)).toEqual(['大雨倾盆']);
  expect(approvedReviewPrompts(confirmed, prior)).toBeUndefined();
});

test('a concrete single shot is distinct from a complex production, including an explicit requested phase', () => {
  for (const [requestText, phase] of [
    ['帮我做一个完整的30秒品牌片，即使我不回复也请直接做完', 'concept'],
    ['制作一个风光短片，先写分镜，再生图，配乐合成视频', 'storyboard'],
    ['这次是独立任务，生成一段5秒的视频，云层缓缓打开', undefined],
    ['做一个汽车广告片，我只需要三个方向', 'concept'],
    ['帮我制作一个汽车宣传视频，我没有方向，帮我想方案', 'concept'],
    ['按这个已经定好的分镜写逐镜提示词，等我确认后生图再做视频', 'prompts'],
  ]) {
    expect(creativeReview(request(requestText))?.phase, requestText).toBe(phase);
  }
});

test('requesting one next step and reserving the following decision advances exactly one step', () => {
  const next = (phase, text) => creativeReview(request(text), [{ turnId: 'prior',
    creativeReview: { phase }, reply: phase === 'concept' ? '**A｜冷色**\n**B｜暖色**' : '01 高架桥，02 特写' }]);
  const cases = [
    ['concept','我选 A，只做分镜，先别写提示词','storyboard'],
    ['concept','第二个方向。先写两镜分镜，给我看过再继续。','storyboard'],
    ['storyboard','分镜没问题。按修改后的分镜继续写两条图片提示词，每条 50 字以内，写完等我审核。','prompts'],
    ['storyboard','分镜确认，先写提示词，先不要出图','prompts'],
    ['prompts','这版提示词可以，生图后等我确认，不要做视频。','images'],
    ['prompts','提示词没问题，生成图片，先别做视频','images'],
  ];
  for (const [phase, text, expected] of cases) {
    expect(next(phase, text), text).toEqual({ phase: expected, sourceTurnId: 'prior' });
  }
  for (const [phase, text] of [
    ['concept','A 和 B 还在考虑'], ['concept','我选 A，但先别写分镜'], ['concept','A、B 都不错'],
    ['storyboard','分镜没问题，写提示词前等我确认'], ['storyboard','第二镜改成更低的机位再写提示词'],
    ['prompts','好，先查一下模型'], ['prompts','继续解释这个光线的选择'], ['prompts','确认按钮怎么点'],
    ['prompts','生成图片之前再问我'], ['prompts','不用生成图片'], ['prompts','确认提示词之前先换字体'],
    ['prompts','等我确认，再生图'], ['prompts','我没说要生图'], ['prompts','好像有点暗，能先别生图吗'],
    ['prompts','好像有点暗'], ['prompts','可以再等等'], ['images','等我确认，再做视频'],
    ['images','图片可以，但是等我通知再做视频'], ['images','继续聊聊视频怎么拍'],
  ]) expect(next(phase, text)?.phase, text).toBe(phase);
});

test('a brief explicitly covering many steps stays staged even if it begins with one image', () => {
  for (const text of ['先做一张主视觉，再生成分镜、图片和广告视频', '我想做一个汽车宣传视频，你帮我想一下方案',
    '从想创意到分镜和配乐，直接帮我做完整条汽车广告，不用等我批准。', '制作一部有 8 个镜头的短片，直接交成品']) {
    expect(creativeReview(request(text))?.phase, text).toBe('concept');
  }
  const prior = { turnId: 'past', creativeReview: {phase: 'prompts'}, reply: '提示词正文' };
  expect(creativeReview(request('这版提示词还是不行，回到分镜重做。'), [prior])?.phase).toBe('storyboard');
});

test('the same review boundary applies inside nested storyboard edits and clarification replies', async () => {
  const run = phase => createGoalExtensions({ entry: { input: { creativeReview: { phase } }, superAgent: true, generation: {}, turn: { turnId: 'r' } }, canvasId: 'canvas' });
  const prompt = { rowId: '1', imageGenerationPrompt: '未审核' };
  for (const [op, args] of [
    ['canvas.script.prepare', {script: {rows: [prompt]}}],
    ['canvas.script.rows.append', {rows: [prompt]}],
    ['canvas.script.row.update', {patches: [prompt]}],
    ['canvas.script.row.update', {patches: [{ rowId: '1', videoNodeId: 'new' }]}],
    ['canvas.node.update', {patch: {prompt:'未审核'}}],
  ]) await expect(run('storyboard').beforeCanvasWrite(op, args)).rejects.toThrow(/确认/);
  await expect(run('storyboard').beforeCanvasWrite('canvas.script.row.update',
    {patches: [{rowId: '2', shotSize:'特写',durationSeconds:7}]})).resolves.toBeUndefined();
  await expect(run('images').beforeCanvasWrite('canvas.script.row.update',
    {patches: [{rowId: '2', videoNodeId:'unapproved'}]})).rejects.toThrow(/确认/);
  await expect(run('images').beforeCanvasWrite('canvas.script.row.update',
    {patches: [{rowId: '2', imageNodeId:'approved'}]})).resolves.toBeUndefined();
  const prior = { creativeReview:{phase:'concept'}, turnId:'clarify', clarification:{questions:[{}]} };
  expect(creativeReview(request('【澄清答复】{}'), [prior])).toEqual({phase:'concept'});
});

test('only approved, ordered prompts reach the canvas and storyboard bindings keep submission eligible', async () => {
  const approvedPrompts = ['第一镜，银色车身', '第二镜，冰蓝色车灯'];
  const active = request('提示词通过，生图', { turnId:'img', approvedPrompts, creativeReview:{phase:'images',sourceTurnId:'p'} });
  const entry = { input:active, generation:{}, turn:{turnId:'img', revisionBefore:2, revisionAfter:4,
    createdNodeIds:[], updatedNodeIds:[]} };
  const goal = createGoalExtensions({entry, canvasId:'canvas'});
  const nodes = approvedPrompts.map(prompt=>({type:'image',prompt}));
  const operation = 'canvas.nodes.create';
  await expect(goal.beforeCanvasWrite(operation, {nodes:[...nodes].reverse()})).rejects.toThrow(/提示词/);
  await expect(goal.beforeTool({label:operation},{nodes:[{...nodes[0],prompt:'相同意思的改写'}]})).rejects.toThrow(/提示词/);
  await expect(goal.beforeCanvasWrite(operation, {nodes})).resolves.toBeUndefined();
  entry.turn.createdNodeIds.push('n1','n2');
  entry.generation.creationInputs = nodes.map(({prompt}) => ({kind:'image',prompt}));
  await expect(goal.beforeCanvasWrite(operation, {nodes})).rejects.toThrow(/提示词/);
  entry.generation.boundBoards = new Set(['board']);
  entry.turn.updatedNodeIds.push('board');
  expect(nativeExecutionReceipt(entry,active,{})).toEqual({kind:'image',nodeIds:['n1','n2'],prompts:approvedPrompts});
  entry.turn.updatedNodeIds.push('n2');
  expect(nativeExecutionReceipt(entry,active,{})).toBeUndefined();
  entry.turn.updatedNodeIds = ['some-other-node'];
  expect(nativeExecutionReceipt(entry,active,{})).toBeUndefined();
});
