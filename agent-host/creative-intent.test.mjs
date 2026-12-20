import { expect, test } from 'bun:test';
import { approvedReviewPrompts, creativeReview, guardReview } from './creative-review.mjs';
import { nativeExecutionScope, nativeExecutionReceipt } from './native-image-draft.mjs';
import { createGoalExtensions } from './goal-extensions.mjs';

const request = userText => ({agentMode:'super', userText, turnId:'live', nativeMedia:{
  image:{model:'local-pippit::图片模型 2.5 Pro', size:'16:9', resolution:'2K'},
  video:{model:'local-lovart::motion', durationSeconds:5},
}});
const turn = (phase, reply) => ({turnId:phase, creativeReview:{phase}, reply});
const concept = turn('concept', '### 方案 A · 海岸公路\n暮色\n### 方案 B · 雪山公路\n飞雪');
const storyboard = turn('storyboard', '01 雪山远景 3s，02 车辙近景 3s');
const prompts = turn('prompts', '```text\n雪山远景\n```\n```text\n车辙近景\n```');
const stage = (userText, ...past) => creativeReview(request(userText), past);

const draft = { ...prompts, reply:prompts.reply+'\n\x60\x60\x60text\n远山\n\x60\x60\x60',
  reviewBinding:{turnId:'board',shotCount:3,boards:[{nodeId:'s',hash:'verified',rowIds:['s1','s2','s3']}]} };
const ask = '提示词没问题，就用当前配置的图片模型生成，先做前两个镜头让我看看。';

test('resolve only unambiguous preview requests against an ordered and complete draft',()=>{
  for(const [text,shots,words] of [
    [ask,[1,2],['雪山远景','车辙近景']],
    ['只生成前两镜的首帧图。',[1,2],['雪山远景','车辙近景']],
    ['先生成前两个镜头，其他先不做。',[1,2],['雪山远景','车辙近景']],
    ['按这版提示词，先生成第 2 镜的图片。',[2],['车辙近景']],
    ['仅生成第1、3镜的预览图。',[1,3],['雪山远景','远山']],
    ['用当前的图片模型生成第２至第３镜，先别做视频。',[2,3],['车辙近景','远山']],
    ['请生成最后一镜的关键帧。',[3],['远山']],
  ]) {
    const result=stage(text,draft);
    expect(result,text).toMatchObject({phase:'images',sourceTurnId:'prompts',shots});
    expect(approvedReviewPrompts(result,draft),text).toEqual(words);
  }
  for(const text of ['只生成第一镜或第二镜','先生成前两镜，全部生成','只生成前两镜，先不要提交',
    '先生成前两镜，价格多少？','能先做前两镜吗？','“先生成前两镜”','只生成前0镜','只生成前四镜',
    '只生成第3到1镜','只生成第2、2镜','前两镜先看看','先生成前两镜，明天再开始','第一条先出图',
    '只批准第一镜，先生成前两镜','先生成前两镜，再生成第3镜','用别的图片模型生成前两镜',
    '第2镜先别动，生成前两镜','先生成前两镜，每镜两张','只生成前两镜，等客户同意','只生成前两镜的视频']) {
    expect(stage(text,draft)?.hold,text).toBe(true);
  }
  for(const bad of [prompts,{...draft,reply:prompts.reply},{...draft,undone:true},{...draft,cancelled:true}]) {
    expect(stage(ask,bad)?.hold).toBe(true);
  }
});

test('setup replies consume only the immediately pending request and cannot expand it into a full batch',()=>{
  const pending={...request(ask),turnId:'pending',nativeMedia:undefined};
  pending.creativeReview=creativeReview(pending,[draft]);
  expect(pending.creativeReview).toMatchObject({hold:true,awaitingImageModel:true,shots:[1,2]});
  for(const reply of ['设置好了','图片模型已选好了。','设置好了，开始生图','开始生成图片']) {
    expect(stage(reply,draft,pending),reply).toMatchObject({phase:'images',sourceTurnId:'prompts',shots:[1,2]});
  }
  for(const reply of ['设置好了？','设置好了，别提交','选好','可以','继续','价格多少','用户说“设置好了”']) {
    expect(stage(reply,draft,pending)?.hold,reply).toBe(true);
  }
  for(const patch of [{error:'error'},{undone:true},{cancelled:true},{supplements:['等我通知']},{continuationId:'x'},
    {creativeReview:{phase:'prompts',hold:true}},{creativeReview:{...pending.creativeReview,sourceTurnId:'other'}}]) {
    expect(stage('设置好了',draft,{...pending,...patch})?.hold).toBe(true);
  }
  const stopped={turnId:'stop',creativeReview:stage('先暂停',draft,pending)};
  expect(stage('设置好了',draft,pending,stopped)?.hold).toBe(true);
  const edited={turnId:'edit',creativeReview:stage('先修改第二镜提示词。',draft,pending),reply:draft.reply};
  expect(edited.creativeReview).toEqual({phase:'prompts'});
  expect(stage('设置好了',draft,pending,edited)?.hold).toBe(true);
  for(const settings of [{permissionMode:'read-only'},{attachments:['a']},{skills:['s']},{selectedNodeIds:['x']}]) {
    expect(creativeReview({...request('设置好了'),...settings},[draft,pending])?.hold).toBe(true);
  }
});

test('a follow-up can commission remaining frames without approving the video or repeating the preview',()=>{
  const preview={turnId:'first-two',reply:'首帧已回填。',reviewBinding:draft.reviewBinding,
    creativeReview:{phase:'images',shots:[1,2],sourceTurnId:draft.turnId},
    nativeExecution:{kind:'image',nodeIds:['n1','n2']}};
  for(const msg of ['这两张没问题，再做剩下的镜头。','这两张图片都确认，继续生成剩下的一镜。']) {
    expect(stage(msg,draft,preview),msg).toMatchObject({phase:'images',shots:[3]});
  }
  for(const msg of ['这两张没问题。','这两张没问题，再做剩下的镜头，先不要提交。','这三张可以，继续生成剩下的镜头。']) {
    expect(stage(msg,draft,preview)?.hold,msg).toBeTrue();
  }
  const all={...preview,turnId:'last',creativeReview:{...preview.creativeReview,shots:[3]},
    nativeExecution:{kind:'image',nodeIds:['n3']}};
  for(const msg of ['可以。','这张没问题，生成视频。','这三张图片都确认。','这两张都通过，生成视频。']) {
    expect(stage(msg,draft,preview,all)?.hold,msg).toBeTrue();
  }
  expect(stage('这三张图片都确认，开始生成视频。',draft,preview,all))
    .toEqual({phase:'video',sourceTurnId:'last'});
});

test('a selected batch cannot dispatch until its destination board has acknowledged the binding',()=>{
  const creativeReview=stage(ask,draft);
  const input={...request(ask),creativeReview,approvedPrompts:approvedReviewPrompts(creativeReview,draft),reviewBinding:draft.reviewBinding};
  const turn={turnId:'live',revisionBefore:1,revisionAfter:3,createdNodeIds:['one','two'],updatedNodeIds:['s']};
  const generation={creationInputs:input.approvedPrompts.map(prompt=>({kind:'image',prompt})),boundBoards:new Set(['s'])};
  const receipt=()=>nativeExecutionReceipt({turn,generation},input,{});
  expect(receipt()).toBeUndefined();
  generation.approvedBatch={nodeId:'s',linked:false};
  expect(receipt()).toBeUndefined();
  generation.approvedBatch.linked=true;
  expect(receipt()?.nodeIds).toEqual(['one','two']);
  generation.creationInputs.reverse();
  expect(receipt()).toBeUndefined();
  generation.creationInputs.reverse();
  input.supplements=['先暂停'];
  expect(receipt()).toBeUndefined();
});

test('a concept choice is grounded in one actual candidate, not just an affirmative word or the presence of a letter', () => {
  for (const msg of ['雪山公路那个最符合品牌，就它了', '按雪山公路那版走', '我定第二个，接着拆分镜', '我选 B', '就按第二种来']) {
    expect(stage(msg, concept), msg).toMatchObject({phase:'storyboard',sourceTurnId:'concept'});
  }
  for (const msg of ['就它了', '选 C', '雪山草地那个，就它了', '第三个方向', '用公路那个', '海岸公路和雪山公路我都喜欢', '好，A 还得问问同事', 'B 看着挺好，暂时搁置']) {
    expect(stage(msg, concept), msg).toEqual({phase:'concept',hold:true});
  }
  expect(stage('这两镜就这么定了，往下走。', storyboard)).toMatchObject({phase:'prompts',sourceTurnId:'storyboard'});
});

test('hold is non-authorizing, does not replace the last draft, and cannot authorize a future automatic run', () => {
  for (const text of [
    '先发给客户，等客户点头再生图', '可以，等导演拍板后执行', '确认，待法务看过才能生成图片',
    '这两条都定稿了，等甲方说可以再出图', '收到批准前不要做，生图还是下周再说', '客户说“可以，生图”，我还没决定',
    '客户让我问你能不能出图', '好，周一再生图', '先别急着做，生图前我要看一下',
    '假设我说“确认，开始生图”会发生什么', '我说的不是“同意生图”', '好，出图的话要多久', '只批了第二镜，开始生图',
    '可以了，除了第一镜，其余生图', '这两条都定稿了，第一条先出图', '同意，A 客户还没确认',
    'OK, wait for client sign-off before making images', 'Approved the first one only', '确认，等审核完再自动提交',
  ]) {
    const review = stage(text, prompts);
    expect(review, text).toMatchObject({phase:'prompts',hold:true});
    expect(nativeExecutionScope({...request(text), creativeReview:review, approvedPrompts:approvedReviewPrompts(review,prompts)}),text).toBeUndefined();
    const follow = {...turn('check', '只是咨询'),creativeReview:review};
    expect(stage('继续', prompts, follow),text).toMatchObject({phase:'prompts',hold:true});
    expect(stage('客户已确认，现在按这两条提示词生图', prompts, follow),text).toMatchObject({phase:'images', sourceTurnId:'prompts'});
  }
  expect(stage('提示词已确认，出图后给客户审核，先别做视频',prompts)).toMatchObject({phase:'images'});
  expect(stage('改成夜景，改好后直接出图',prompts)).toEqual({phase:'prompts'});
});

test('only a complete command with matched route, settings, count and authority is eligible for a single generation', () => {
  for (const text of ['用小云雀 2.5 Pro 帮我生成一张 16:9、2K 的紫猫海报', '请用小云雀的图片模型 2.5 Pro，帮忙画张横版的紫猫', '用小云雀 2.5 Pro 来一张16:9的2K紫猫海报', '给我来一张纸飞机的插画', '请用 Lovart 帮我做一段5秒的视频，雨后街角慢推']) {
    expect(nativeExecutionScope(request(text))?.kind,text).toBe(text.includes('视频')?'video':'image');
  }
  for (const text of ['用别的模型来一张猫', '生成一张小猫照片，等老板同意', '画一张紫猫海报，客户通过后动手', '用小云雀 2.5 Pro 帮我生成一张9:16的紫猫海报', '来一张猫，和一张狗', '生成一张猫，让客户决定是否提交', '生成一张猫，明天再动手','生成一张照片，可以么', '生成一张灰猫，但先不用出图', '给我来一张图的提示词']) {
    expect(nativeExecutionScope(request(text)),text).toBeUndefined();
  }
});

test('writes have to respect the scope before the canvas is changed, even for a real but misdirected tool', async () => {
  const input=request('用小云雀 2.5 Pro 生成一张紫猫海报');
  const entry={input, superAgent:true, turn:{turnId:'live',createdNodeIds:[]},generation:{}};
  const ext = createGoalExtensions({entry,canvasId:'c'});
  const valid = {type:'image',prompt:'紫猫海报'};
  for (const args of [{nodes:[valid,valid]}, {nodes:[{type:'video',prompt:'紫猫'}]}, {canvasId:'other',nodes:[valid]}]) {
    await expect(ext.beforeCanvasWrite('canvas.nodes.create',args)).rejects.toThrow();
  }
  await expect(ext.beforeCanvasWrite('canvas.nodes.create',{nodes:[valid]})).resolves.toBeUndefined();
  entry.generation.creationInputs=[{kind:'image',prompt:'紫猫海报'}];
  entry.turn.createdNodeIds.push('i');
  await expect(ext.beforeCanvasWrite('canvas.nodes.create',{nodes:[valid]})).rejects.toThrow();
  for (const op of ['canvas.nodes.delete','canvas.edge.create','canvas.node.update','canvas.script.row.update','goal_delivery_bind','canvas.future.write']) {
    expect(()=>guardReview({phase:'concept'},op,{}),op).toThrow();
  }
});

test('a stale or invalid review cannot leak a native receipt or be treated as the new approved version', () => {
  const revised = {...turn('prompts','```text\n海岸晚霞\n```'),turnId:'r'};
  const decision=stage('定稿，按这版出图',prompts,revised);
  expect(decision).toMatchObject({phase:'images', sourceTurnId:'r'});
  expect(approvedReviewPrompts(decision,revised)).toEqual(['海岸晚霞']);
  for (const bad of [{...revised,error:'failed'}, {...revised,undone:true}, {...revised,cancelled:true}]) {
    expect(stage('可以，出图',prompts,bad)?.sourceTurnId).toBeUndefined();
  }
  const active={...request('定稿，按这版出图'),creativeReview:decision,approvedPrompts:['海岸晚霞']};
  const entry={turn:{turnId:active.turnId,revisionBefore:2,revisionAfter:3,createdNodeIds:['a']},
    generation:{creationInputs:[{kind:'image',prompt:'雪山远景'}]}};
  expect(nativeExecutionReceipt(entry,active,{})).toBeUndefined();
});

test('distinguish a commission for a draft from a whole production, even with references to a later step',()=>{
  for (const text of [
    '把虚构短剧《末班摆渡》做成一张 15 秒结构化分镜表。写清景别和时长，审核通过后保存到画布。',
    '为一个 24 秒 MV 制作结构化分镜，4 镜，每镜 6 秒，每镜填写画面和声音说明。',
    '请在画布上创建一个图片节点，写入一段完整的提示词。只存草稿，等我确认再生图。',
    '给这条 30 秒品牌短片写开场文案，限十五个字。'
  ]) expect(stage(text),text).toBeUndefined();
  expect(stage('分镜通过，写两条可以直接使用的中文首帧图片提示词，每个镜头一条，先别生图。',storyboard))
    .toEqual({phase:'prompts',sourceTurnId:'storyboard'});
  expect(stage('请从分镜、关键帧出图做到剪辑成片，给我做一个汽车广告')).toEqual({phase:'concept'});
});

test('an explicit image count can release only the verified batch of that size', () => {
  const images={...turn('images','已完成两张。'),nativeExecution:{kind:'image',nodeIds:['i1','i2']}};
  const text='这两张图片都确认，生成视频';
  const review=stage(text,images);
  const frames=[{nodeId:'i1',resourceId:'r1'},{nodeId:'i2',resourceId:'r2'}];
  expect(review).toEqual({phase:'video',sourceTurnId:'images'});
  const scope=parts=>nativeExecutionScope({...request(text),creativeReview:{...review,frames:parts}});
  expect(scope(frames)).toMatchObject({kind:'video',frames,reviewed:true});
  expect(scope(frames.slice(0,1))).toBeUndefined();
  expect(stage('这三张图片都确认，生成视频',images).hold).toBe(true);
});

test('approval must name the artefact on the desk, not a previous or later stage', () => {
  const images = { ...turn('images', '两张已回填'), nativeExecution: {kind:'image', nodeIds:['a','b']} };
  for (const [old, allowed, wrong] of [
    [prompts, '这两条提示词都确认，出图', ['图片通过', '这两张通过', '分镜图通过，生图']],
    [images, '这两张就这么定了，做视频', ['提示词通过。', '这两条提示词都确认，开始做视频', '这两条没问题']],
  ]) {
    for (const message of wrong) {
      const review = stage(message, old);
      expect(review, message).toEqual({ phase:old.creativeReview.phase, hold:true });
      expect(nativeExecutionScope({ ...request(message), creativeReview:review, approvedPrompts:['a','b'] })).toBeUndefined();
    }
    expect(stage(allowed, old).sourceTurnId).toBe(old.turnId);
  }
  const wait={...turn('wait','等你回复。'), creativeReview:{phase:'prompts',hold:true}};
  for (const msg of ['好的，继续', '好，往下走', '可以了。', '挺好，继续']) {
    expect(stage(msg, prompts, wait),msg).toEqual({phase:'prompts',hold:true});
  }
  expect(stage('客户通过，开始出图', prompts, wait)).toMatchObject({phase:'images',sourceTurnId:prompts.turnId});
});

test('a stop or negated choice cannot be consumed as an edit or a new selection', () => {
  for (const text of ['我没选 A，继续聊。','并没有决定选 B','我不选 A','别选 A，先聊']) {
    expect(stage(text,concept),text).toEqual({phase:'concept',hold:true});
  }
  for (const text of ['通过，别再写了','改天再写提示词','暂时别改，晚点通知你']) {
    expect(stage(text,storyboard),text).toEqual({phase:'storyboard',hold:true});
  }
  expect(stage('上一稿不满意，把第 2 镜拉远，别提前写提示词',storyboard)).toEqual({phase:'storyboard'});
  expect(stage('制作一条美妆广告')).toEqual({phase:'concept'});
  expect(stage('做一张美妆广告海报')).toBeUndefined();
});
