import test from 'node:test';
import { createHash } from 'node:crypto';
import { createNativeReview, nativeReviewBody } from './native-review.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { modelFixture } from './test-support/durable-model-switch-probe.mjs';
import { collectTurnEffects } from './canvas-turn.mjs';
import { literalImageNode, nativeExecutionScope } from './native-image-draft.mjs';

const preferences = { image: { model: 'local-pippit::图片模型 2.5 Pro', size: '16:9', resolution: '2K', modelParams: { effort: 'low' } } };
const prompt = '清晨湖边，一只小熊在划皮艇。金色逆光，水面有薄雾，无字。';
const message = '请用本对话选好的小云雀 CLI「图片模型 2.5 Pro」生成一张 16:9、2K 横图，轻度推理，纯文生图，无参考图。画面是' +
  prompt + '请只创建一个名为「晨雾」的图片节点，写好提示词，交给本机生成卡确认后出图。只出一张，不切换模型，不重复提交。';

async function fixture(t, { failWrite, readOnly, respond, undone = [], overrides = {} } = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'catstv-native-draft-'));
  const state = { revision: 7, writes: [], nodes: [] };
  const client = await modelFixture(tmp, 'fixture', ['fixture'], respond || (() => ({ reply: 'normal model answer' })), {
    authorizeTurn: async () => ({ open: true, canvasId: 'canvas', permissionMode: readOnly ? 'read-only' : 'canvas', undoneTurnIds: undone }),
    readCanvas: async () => ({ id: 'canvas', revision: state.revision, nodes: state.nodes, connections: [] }),
    buildTools: (canvasId, log, generation, turn) => [{
      name: 'canvas_nodes_create', label: 'canvas.nodes.create', description: 'create image draft', replay: 'safe',
      parameters: { type: 'object', properties: { expectedRevision: { type: 'integer' }, nodes: { type: 'array',
        items: { type: 'object', properties: { type: { type: 'string' }, title: { type: 'string' }, prompt: { type: 'string' } } } } },
        required: ['expectedRevision', 'nodes'] },
      async execute(callId, args) {
        state.writes.push(args);
        if (failWrite) throw new Error('canvas_revision_conflict');
        assert.equal(args.expectedRevision, state.revision);
        const created = args.nodes.map((n, i) => ({ id: 'new-' + i, type: n.type, title: n.title, metadata: { prompt: n.prompt } }));
        state.nodes.push(...created);
        const result = { canvasId, revision: ++state.revision, created };
        collectTurnEffects(turn, 'canvas.nodes.create', result, callId);
        return { content: [{ type: 'text', text: JSON.stringify(result) }] };
      },
    }],
    ...overrides,
  });
  t.after(async () => { await client.close(); fs.rmSync(tmp, { recursive: true, force: true }); });
  const entry = await client.store.createSession('canvas');
  const send = async (text, extra = {}) => {
    const input = { agentMode: 'super', turnId: 'draft1', requestId: 'test-request', revisionBefore: 7,
      content: text, userText: text, nativeMedia: preferences, ...extra };
    for (const key of Object.keys(input)) if (input[key] === undefined) delete input[key];
    return client.store.wait(entry, await client.store.submit(entry, input));
  };
  return { ...client, state, send, entry };
}

test('an isolated pause or paused single brief needs no inference or side effect, and is visible in the next turn', async t => {
  const {send, state, requests, payloads} = await fixture(t);
  const brief = '用小云雀 2.5 Pro 帮我生成一张 16:9、2K 的薄荷色海湾海报';
  for (const [i, text] of ['先等消息。', brief+'，先等通知！'].entries()) {
    const turn=await send(text,{turnId:'pause'+i,requestId:'pause'+i});
    assert.equal(turn.error,null);
    assert.ok(turn.reply?.trim());
    assert.equal(turn.nativeExecution,undefined);
    assert.equal(requests.length,0);
    assert.equal(state.writes.length,0);
  }
  await send('我前面说的海报是什么颜色？',{turnId:'again',requestId:'again'});
  assert.equal(requests.length,1);
  assert.ok(JSON.stringify(payloads.at(-1).messages).includes('薄荷色海湾'));
  assert.equal(state.writes.length,0);
});

test('waiting cannot swallow a question, edit, quotation, or a different first step', async t => {
  const {send, state, requests} = await fixture(t);
  const cases=['先等通知，需要多少积分？','台词是「先等消息」。','先修改已有分镜的发色，等一下。','给我画一张猫，先写提示词，等通知。','把海报的文字改成，先等通知。'];
  for (const [i, text] of cases.entries()) {
    const turn=await send(text,{turnId:'wait'+i,requestId:'wait'+i});
    assert.equal(requests.length,i+1,text);
    assert.equal(turn.nativeExecution,undefined);
  }
  assert.equal(state.writes.length,0);
});

test('real Durable continuation reviews only the original image, with no second write, retained bytes or unrelated history',async t=>{
  const data='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aV0AAAAASUVORK5CYII=';
  const version=createHash('sha256').update(Buffer.from(data,'base64')).digest('hex');
  const identity={canvasId:'canvas',nodeId:'new-0',resourceId:'asset',version};
  const runtime=createNativeReview({localRuntime:'codex',api:'openai-completions',modelId:'fixture'},async()=>{
    return {result:{source:identity,image:{view:'original',originalWidth:1,originalHeight:1},
      content:[{type:'image',mimeType:'image/png',sha256:version,source:identity,data}]}};
  },'fixture');
  let verified=0;
  let original;
  const {send,store,entry,state,payloads}=await fixture(t,{overrides:{
    nativeReviewRuntime:runtime,supportedInput:['text','image'],
    authorizeContinuation:async()=>{verified++},
    authorizeTurn:async({turnId})=>({open:true,canvasId:'canvas',permissionMode:turnId==='observer'?'read-only':'canvas'}),
    completeTurn:async({turnId,record})=>{if(turnId==='draft1')original=nativeReviewBody(turnId,record).nativeReview;},
  }});
  await send('上次聊天的无关内容。',{turnId:'prior',requestId:'prior',nativeMedia:undefined});
  const created = await send('帮我画一张图片，提示词：沙漠里的红色卡车',{nativeReviewModel:{modelId:'bogus'},nativeReview:{fake:true}});
  assert.ok(original,JSON.stringify([created.status, created.nativeExecution, created.nativeReviewModel, created.error,created.permissionMode]));
  assert.equal(original.modelRef.modelId,'fixture');
  const result=await send('只检查这张图片。',{turnId:'observer',canvasId:'canvas',requestId:'verify-1',sourceTurnId:'draft1',
    continuationId:'review',permissionMode:'read-only',selectedNodeIds:['new-0'],nativeMedia:undefined,nativeReview:{...original,canvasId:'canvas',
      outputs:[{...identity,width:1,height:1,jobId:'j'}]}});
  assert.ok(verified);
  assert.equal(result.error,null);
  assert.match(result.reply,/比例不符/);
  assert.match(result.reply,/normal model answer/);
  assert.equal(result.nativeExecution,undefined);
  assert.equal(payloads.at(-1).tools?.length||0,0);
  assert.ok(JSON.stringify(payloads.at(-1).messages).includes(data));
  const header=payloads.at(-1).messages.find(item=>['system','developer'].includes(item.role));
  assert.match(header?.content || '',/复核本轮已保存的图片/);
  assert.ok(!JSON.stringify(payloads.at(-1)).includes('上次聊天'));
  const history=await store.history('canvas',entry.sessionId);
  assert.ok(!JSON.stringify(history).includes(data));
  assert.ok(!JSON.stringify(history).includes(runtime.ref.provider));
  assert.equal(state.writes.length,1);
  await send('你好',{turnId:'after',requestId:'after',nativeMedia:undefined});
  assert.ok(!JSON.stringify(payloads.at(-1)).includes(data));
});

test('explicit single image description creates one draft, zero model round trips, no paid order', async t => {
  const { requests, state, send, store, entry } = await fixture(t);
  const turn = await send(message);
  assert.equal(turn.error, null);
  assert.deepEqual(state.writes, [{ expectedRevision: 7, nodes: [{ type: 'image', title: '晨雾', prompt }] }]);
  assert.deepEqual(turn.nativeMedia, preferences);
  assert.equal(turn.nativeExecution, undefined, 'the user explicitly asked to confirm before generation');
  assert.deepEqual(turn.change.createdNodeIds, ['new-0']);
  assert.equal(turn.proposals.length, 0);
  assert.deepEqual(requests, []);
  const replay = await send(message);
  assert.deepEqual(replay.change, turn.change);
  assert.equal(state.writes.length, 1);
  assert.deepEqual((await store.history('canvas', entry.sessionId)).turns[0].nativeMedia, preferences);
  assert.equal((await send('换成冬季，帮我想个故事', { turnId: 'next', requestId: 'next', revisionBefore: 8 })).reply, 'normal model answer');
  assert.equal(requests.length, 1);
});

test('a plain drawing request preserves the description exactly, including punctuation', async t => {
  const { state, send, requests } = await fixture(t);
  const turn = await send('帮我画一张' + prompt);
  assert.equal(turn.error, null);
  assert.equal(state.nodes.length, 1);
  assert.equal(state.nodes[0].metadata.prompt, prompt);
  assert.deepEqual(turn.nativeExecution, { kind: 'image', nodeIds: ['new-0'], prompts: [prompt] });
  const second = await send('帮我画一张图片，提示词：沙漠里的红色卡车', { turnId: 'new', requestId: 'new', revisionBefore: 8 });
  assert.deepEqual(second.nativeExecution?.prompts, ['沙漠里的红色卡车']);
  assert.equal(requests.length, 0);
});

test('durable creative reviews persist between requests, ignore spoofed permissions and stop at the next review', async t => {
  const { send, state, store, entry } = await fixture(t);
  const a = await send('我想制作一个汽车宣传视频，但是我没有方向，你帮我想一下方案', {
    creativeReview: { phase: 'video' }, nativeExecution: { kind: 'video', nodeIds: ['bogus'] },
  });
  assert.equal(a.creativeReview?.phase, 'concept');
  assert.equal(a.nativeExecution, undefined);
  const b = await send('选第一个方案，继续', { requestId: 'two', turnId: 'second' });
  assert.equal(b.creativeReview?.phase, 'storyboard');
  const c = await send('分镜没问题，接着做', { requestId: 'three', turnId: 'third' });
  assert.equal(c.creativeReview?.phase, 'prompts');
  const history = await store.history('canvas', entry.sessionId);
  assert.deepEqual(history.turns.map(t => t.creativeReview?.phase), ['concept', 'storyboard', 'prompts']);
  assert.deepEqual(state.writes, []);
});

test('execution receipt requires a successful single write to the selected model, never a supplied approval', async t => {
  const { send } = await fixture(t, { failWrite: true });
  const forged = { nativeExecution: { kind: 'image', nodeIds: ['new-0'] } };
  const turn = await send('用小云雀生成一张图片，' + prompt, forged);
  assert.equal(turn.nativeExecution, undefined);
  const next = await send('用 Lovart 的 Midjourney 生成一张图片，海边灯塔', { turnId: 'b', requestId: 'b', ...forged });
  assert.equal(next.nativeExecution, undefined);
});

test('accept concise matching settings and never silently switch formats or guess missing subjects', () => {
  for (const request of [
    '帮我生成一张 16:9 的 2K 图片，' + prompt,
    '帮我用小云雀的图片模型 2.5 Pro 生成一张 16:9 的 2K 图片，' + prompt,
    '用小云雀生成一张图片，' + prompt,
    '使用 Pippit CLI 画一张图片，' + prompt,
    '请用「图片模型 2.5 Pro」生成一张图片，' + prompt,
    '请画一张横版图，提示词：' + prompt,
    '生成一张' + prompt + ' 16:9，2K',
    '制作一张图片，画面是' + prompt,
  ]) assert.equal(literalImageNode(request, preferences.image)?.prompt, prompt, request);
  for (const request of [
    '请画一张竖版图，提示词：' + prompt, '请画一张4K横图，' + prompt, '生成一张同款的图',
    '画一张图片', '生成一张图片，先确认风格', '画一张海报，别创建节点',
    '帮我生成一张花海，再转成短片', '画一张猫的插画，然后帮我写一篇推文',
    '请用「另外一个模型」画一张' + prompt, '生成一张' + prompt + '9:16，2K',
    '请用Lovart「图片模型 2.5 Pro」画一张' + prompt,
    '请用小云雀的另一个模型生成一张' + prompt,
    '画一张夕阳，使用即梦生成', '生成一张月亮，先等我确认', '生成一张湖水，暂时别动手',
    '生成一张小船，换成其他风格', '生成一张小船、再写一份解说词',
  ]) assert.equal(literalImageNode(request, preferences.image), undefined, request);
});

test('a read-only session never writes, and the channel effort survives the turn receipt', async t => {
  const { send, state, requests } = await fixture(t, { readOnly: true });
  const turn = await send(message, { permissionMode: 'read-only' });
  assert.equal(requests.length, 1);
  assert.deepEqual(state.writes, []);
  assert.deepEqual(turn.nativeMedia, preferences);
});

test('creative, ambiguous and context-dependent work still reaches the selected model', async t => {
  const { state, send, requests } = await fixture(t);
  const cases = [
    ['画一张夜景要多少积分？'], ['生成一张海报的提示词，先不要出图'], ['帮我画一张和上图风格一样的猫'],
    ['生成一张星空图片，再做成视频'], ['生成一张月亮，然后再画两张太阳'], ['请先分析，再给我画一张海报'],
    ['生成一张9:16的花海'], ['生成一张花海', { selectedNodeIds: ['ref-1'] }],
    ['生成一张花海', { nativeMedia: undefined }], ['生成一张花海', { agentMode: undefined }],
  ];
  for (const [i, [text, extra]] of cases.entries()) {
    const turn = await send(text, { turnId: 'dialog-' + i, requestId: 'req-' + i, ...extra });
    assert.equal(turn.reply, 'normal model answer', text);
  }
  assert.equal(requests.length, cases.length);
  assert.deepEqual(state.writes, []);
});

test('a failed create cannot be reported as a prepared card or reissued through the quick path', async t => {
  const { send, state, requests } = await fixture(t, { failWrite: true });
  const turn = await send(message);
  assert.equal(state.writes.length, 1);
  assert.equal(state.nodes.length, 0);
  assert.equal(requests.length, 1);
  assert.equal(turn.reply, 'normal model answer');
});

const batchMedia = { image: { model: 'local-pippit::图片美学模型 V8.2', size: '16:9', resolution: '1K' } };
const orderedImages = ['清晨草穗微距，逆光照亮绒毛。', '银色汽车驶过草原，远景构图。'];
const batchText = '用小云雀的图片美学模型 V8.2，实际并发生成两张16:9的1K图片\n1. ' + orderedImages[0] + '\n2. ' + orderedImages[1];

test('a fresh numbered image request reaches Durable once with the exact ordered prompts and no storyboard', async t => {
  const {state,send,requests} = await fixture(t);
  const turn = await send(batchText, {nativeMedia:batchMedia});
  assert.equal(turn.error, null);
  assert.deepEqual(turn.nativeExecution, { kind:'image', nodeIds:['new-0','new-1'], prompts:orderedImages });
  assert.equal(state.writes.length,1);
  assert.equal(requests.length,0);
  assert.deepEqual(state.nodes.map(n=>n.title), ['图片 01','图片 02']);
});

test('a multi-image brief allows the agent to complete exactly the requested number of prompts', async t => {
  const nodes = ['高原雨后，微距', '高原雨后，近景', '高原雨后，全景', '高原雨后，航拍'].map((prompt,i)=>({type:'image',title:'高原'+i,prompt}));
  const {send,state} = await fixture(t,{respond:({messages}) => messages.some(m=>m.role==='tool')
    ? {reply:'已创建四个节点。'}
    : {toolCalls:[{id:'write',name:'canvas_nodes_create',args:{expectedRevision:7,nodes}}]}});
  const turn = await send('同时生成4张高原雨景图片',{nativeMedia:batchMedia});
  assert.deepEqual(turn.nativeExecution?.prompts,nodes.map(n=>n.prompt));
  assert.equal(state.writes.length,1);
});

test('multi-image authority requires unambiguous count, compatible format and an active write grant', () => {
  const active = {agentMode:'super',nativeMedia:batchMedia,userText:batchText};
  const scope = userText=>nativeExecutionScope({...active,userText});
  assert.deepEqual(scope(batchText.split('\n')[0]+'试试。'), {kind:'image', count:2});
  assert.equal(scope('同时生成两张图片'),undefined);
  assert.equal(scope('用小云雀的图片美学模型 V8.2，并发生成两张16:9的2K图片试试'),undefined);
  assert.deepEqual(scope('画两张：\n1. '+orderedImages[0]+'\n2. '+orderedImages[1]).nodes.map(n=>n.prompt),orderedImages);
  for (const text of ['生成三张海报，低饱和，分别表现山河湖海', '并行画十二张清晨的海岸', '画24张草地']) {
    assert.equal(scope(text)?.kind,'image',text);
  }
  for (const text of [batchText.replace('两张','三张'), batchText.replace('2.','1.'), batchText.replace('1K','2K'),
    batchText.replace('16:9','1:1'), batchText.replace('小云雀','即梦'), '生成两张小猫，先让我看提示词',
    '生成三张海报，先不要生成', '生成两张小猫和两张小狗', '生成两张海报，然后做视频', '生成两张猫的草稿',
    '生成25张花朵', '生成一二张猫', '生成2张图？', '生成两张，第一张山，第二张河，第三张云', '画两张猫，各三张',
    '生成两张图\n1. 海报\n2. ', '生成两张图\n1. 海报\n3. 远山', '生成两张图\n1. 海报\n2. 远山\n3. 树林']) {
    assert.equal(scope(text),undefined,text);
  }
  for (const flags of [{stopped:true}, {permissionMode:'read-only'}, {supplements:['暂停']}, {selectedNodeIds:['n']},
    {creativeReview:{phase:'prompts',hold:true}}, {attachments:[{}]}, {continuationId:'old'}]) {
    assert.equal(nativeExecutionScope({...active,...flags}),undefined);
  }
});

const media = {
  image: { model: 'local-lovart::art/v1', size: '16:9', resolution: '2K' },
  video: { model: 'local-dreamina::v1', size: '16:9', resolution: '720p', durationSeconds: 5 },
  music: { model: 'local-google-flow::music' },
  soundEffect: { model: 'local-libtv::foley' },
  speech: { model: 'local-libtv::voice', voice: 'speaker-1' },
};

test('only the requested media type is eligible, refusals and mixed tasks cannot produce an automatic submission', () => {
  const active = { agentMode: 'super', nativeMedia: preferences };
  for (const text of ['用小云雀的图片模型 2.5 Pro 生成一张 16:9 的 2K 图片，小猫飞过金色云海。',
    '直接画一张灯塔', '请用小云雀画张小猫插画', '帮我用小云雀 2.5 Pro 生成一张16:9的2K图片，画面是紫猫和纸飞机',
    '画一张灯塔，帮我完善提示词后直接出图', '帮我生成一张雨林的照片试试。',
    '用小云雀的图片模型2.5 Pro，实际生成一张16:9的2K图片，一座山顶的灯塔。',
    '你直接用小云雀 2.5 Pro 生成一张紫猫在云海的图，无需确认。',
    '请帮我画一张猫咪在草地的图片。只出一张，不切换模型，不重复提交。']) {
    assert.equal(nativeExecutionScope({ ...active, userText: text })?.kind, 'image', text);
  }
  for (const text of ['只给生成一张图的提示词', '生成一张小猫的图，先别生成', '生成一张 9:16 的插画，安静的森林',
    '生成一张画面，等我看过再出图', '生成一张画面，需确认后提交', '画一张小猫，顺便做成视频', '用小云雀 3.0 生成一张海滩',
    '生成一张插图，不要真的画', '生成一张猫的图，先给我看看提示词', '生成一张小猫，请确认积分', message,
    '生成一张图，暂时只建节点', '小云雀可以生图吗？', '能不能用小云雀生成一张图', '画一张猫，等会再生成', '如果让你生成一张图呢？',
    '生成一张小猫图，别提交', '画一张猫，先给我看看', '生成一张灯塔，先不出图', '画一张雨林，晚点再做', '画一张灯塔，只准备草稿']) {
    assert.equal(nativeExecutionScope({ ...active, userText: text }), undefined, text);
  }
  for (const flag of [{ stopped: true }, { continuationId: 'c' }, { supplements: ['暂停'] }, { selectedNodeIds: ['n'] },
    { permissionMode: 'read-only' }, { agentMode: undefined }, { creativeReview: { phase: 'prompts' } }]) {
    assert.equal(nativeExecutionScope({ ...active, userText: '生成一张海上灯塔', ...flag }), undefined);
  }
});

test('unambiguous native media drafts need one guarded write and no model round trips', async t => {
  for (const [text, type, title, description, changes] of [
    ['用 Lovart 生成一张16:9的图片，提示词：海边灯塔', 'image', '图片', '海边灯塔'],
    ['用 Lovart 的 Midjourney 生成一张图片，16:9，提示词：海边的白色灯塔', 'image', '图片', '海边的白色灯塔',
      {image: {model: 'local-lovart::youchuan/midjourney', size: '16:9'}}],
    ['用即梦 CLI 生成一段 5 秒、16:9、720p 的视频，镜头缓慢推向海边灯塔。', 'video', '视频', '镜头缓慢推向海边灯塔。'],
    ['用即梦生成一个5秒的海浪视频', 'video', '视频', '海浪'],
    ['用小云雀生成一条视频：5s，9:16，镜头慢慢向后拉', 'video', '视频', '镜头慢慢向后拉',
      {video: {model: 'local-pippit::motion', size: '9:16', durationSeconds: 5}}],
    ['用 Lovart 生成一个视频：镜头环绕小岛。', 'video', '视频', '镜头环绕小岛。', {video: {model: 'local-lovart::cam'}}],
    ['请生成一段背景音乐：清晨的钢琴，舒缓。', 'audio', '【背景音乐】', '清晨的钢琴，舒缓。'],
    ['做一首轻快的钢琴背景音乐', 'audio', '【背景音乐】', '轻快的钢琴'],
    ['生成一段潮水拍打沙滩的音效', 'audio', '【音效】', '潮水拍打沙滩'],
    ['用 LibTV 生成一段音效，潮水拍打沙滩。', 'audio', '【音效】', '潮水拍打沙滩。'],
    ['生成一段配音：「春天，好久不见！」', 'audio', '【配音】', '春天，好久不见！'],
    ['生成一段旁白：凌晨四点，岸边只剩下风。', 'audio', '【配音】', '凌晨四点，岸边只剩下风。'],
  ]) {
    const { requests, state, send } = await fixture(t);
    const nativeMedia = { ...media, ...changes };
    const turn = await send(text, { nativeMedia });
    assert.equal(turn.error, null, text);
    assert.deepEqual(state.writes, [{ expectedRevision: 7, nodes: [{ type, title, prompt: description }] }], text);
    assert.equal(turn.nativeExecution?.kind, type, text);
    assert.equal(turn.proposals.length, 0);
    assert.deepEqual(requests, []);
    assert.deepEqual(turn.nativeMedia, nativeMedia);
    assert.equal((await send(text, { nativeMedia })).change.createdNodeIds.length, 1);
    assert.equal(state.writes.length, 1);
  }
});

test('complex briefs, unavailable audio roles, mismatched settings and references require the agent', async t => {
  const { state, requests, send } = await fixture(t);
  const cases = [
    ['生成一段视频，参考上一张图。'], ['生成一段视频：先写剧本再拍。'], ['生成一段视频：使用首帧图片。'],
    ['用 Lovart 生成一段视频，海边。'], ['生成一段 10 秒的视频，海边。'], ['生成一段9:16视频，潮汐'],
    ['生成一段视频，海边，1080p'], ['生成一段视频，海边，配上音乐'], ['生成一段配音，先别做。'],
    ['生成一段音频，海浪。'], ['生成一段配音：海边。', { nativeMedia: { music: media.music } }],
    ['生成一段配音：月亮升起。', { nativeMedia: { speech: { model: 'api::voice' } } }],
    ['生成一段音效：潮汐。', { selectedNodeIds: ['source'] }], ['生成一段视频：海边。', { agentMode: undefined }],
    ['生成一段视频，要多少积分？'], ['生成一段视频：'], ['生成一段视频：今天的素材，做两个版本'],
    ['生成一段配音：帮我优化下面的台词'], ['生成一段视频：海边，时长10秒。'], ['生成一段背景音乐，先给我建议'],
    ['生成一段视频，镜头推向灯塔。', { nativeMedia: { video: { model: 'local-codex::one' } } }],
    ['用 Lovart 的 Midjourney 生成一张图片，海边灯塔', { nativeMedia: {image: {model: 'local-lovart::art/v1'}} }],
    ['生成一段视频：6秒，波涛翻滚'], ['生成一段10秒的航拍视频'], ['做一段配音，女声朗读晚安'],
    ['生成一段音效，模仿附件里的声音'], ['生成一段视频，画面跟上次一样'], ['生成一段视频，试试'],
    ['生成一张图片，16:9的帆船', { nativeMedia: {image: {model: 'local-lovart::art', resolution: '16:9'}} }],
    ['生成一段视频，海浪翻滚', { nativeMedia: {video: {model: 'local-lovart::@default'}} }],
  ];
  for (const [i, [text, extra]] of cases.entries()) {
    const turn = await send(text, { turnId: 'safe-' + i, requestId: 'r-' + i, nativeMedia: media, ...extra });
    assert.equal(turn.reply, 'normal model answer', text);
  }
  assert.equal(requests.length, cases.length);
  assert.deepEqual(state.writes, []);
});

test('approved prompts unlock only those images, then video waits for the actual canvas results', async t => {
  let action;
  const rehearsal = ['雾里一束车灯', '车尾驶向远处'];
  const undone = [];
  const { state, send, payloads } = await fixture(t, { undone,
    respond: () => { const answer = action; action = {reply: '准备好两张图，请审核。'}; return answer; } });
  let step = 0;
  const request = (text, answer) => {
    action = typeof answer === 'string' ? {reply: answer} : answer;
    const turnId = 'stage' + ++step;
    return send(text, { turnId, requestId: turnId, revisionBefore: state.revision,
      nativeMedia: {...preferences, video: {model:'local-pippit::motion', durationSeconds:5}} });
  };
  assert.equal((await request('制作一个汽车广告片，先帮我想方向', '方案 A 城市\n方案 B 山路')).creativeReview.phase, 'concept');
  assert.equal((await request('选 B', '01 开场 02 远去')).creativeReview.phase, 'storyboard');
  const promptTurn = await request('分镜没问题', rehearsal.map(s => '```text\n' + s + '\n```').join('\n'));
  assert.equal(promptTurn.creativeReview.phase, 'prompts');
  const create = {toolCalls: [{id: 'call-photos', name: 'canvas_nodes_create', args: {expectedRevision: 7,
    nodes: rehearsal.map((item,i) => ({type:'image', title:'镜头'+i, prompt:item}))}}]};
  const photos = await request('提示词通过，生成图片', create);
  assert.equal(photos.creativeReview.phase, 'images');
  assert.deepEqual(photos.nativeExecution?.prompts, rehearsal);
  assert.equal(state.nodes.length, 2);
  assert.match(JSON.stringify(payloads.at(-1).messages), /只根据已确认的提示词/u);
  state.nodes[0].metadata = { ...state.nodes[0].metadata, status:'success', storageKey: 'resource:real-1' };
  state.nodes[1].metadata.status = 'loading';
  const partial = await request('可以了，做视频', '还有一张尚未回填。');
  assert.equal(partial.creativeReview.phase, 'images');
  assert.equal(partial.creativeReview.hold, true);
  assert.equal(partial.nativeExecution, undefined);
  Object.assign(state.nodes[1].metadata, {status:'success', storageKey:'resource:real-2'});
  const ready = await request('图片确认，做视频', {toolCalls: [{id:'call-videos', name:'canvas_nodes_create', args: {
    expectedRevision:8, nodes:rehearsal.map((s,i) => ({type:'video',title:'视频'+i,prompt:s+'，镜头推进'})),
  }}]});
  assert.equal(ready.creativeReview.phase, 'video');
  assert.equal(ready.creativeReview.sourceTurnId, photos.turnId);
  assert.deepEqual(ready.nativeExecution?.frames, [
    {nodeId:'new-0',resourceId:'real-1'}, {nodeId:'new-1',resourceId:'real-2'}]);
  assert.equal(ready.nativeExecution?.kind,'video');
});

test('a short image brief goes through the creative model and hands off the expanded prompt once', async t => {
  const expanded = '黎明，海边灯塔矗立在岩壁上。低角度远景，柔和蓝色雾气衬出暖色光束。';
  let wrote = false;
  const {send, state, requests} = await fixture(t, {respond: () => {
    if (wrote) return {reply:'灯塔采用了低角度构图。'};
    wrote = true;
    return {toolCalls:[{id:'write',name:'canvas_nodes_create',args:{expectedRevision:7,nodes:[
      {type:'image',title:'海岸',prompt:expanded},
    ]}}]};
  }});
  const turn = await send('用小云雀生成一张16:9的海边灯塔');
  assert.ok(requests.length);
  assert.deepEqual(turn.nativeExecution?.prompts,[expanded]);
  assert.equal(state.writes.length,1);
});

test('a clear model, format and request to complete the prompt allow execution, a planning question never does', () => {
  const scope = userText => nativeExecutionScope({ userText, agentMode: 'super', nativeMedia: preferences })?.kind;
  for (const text of [
    '用小云雀的图片模型2.5 Pro，实际生成一张16:9的2K图片试试。',
    '你直接用小云雀 2.5 Pro 生成一张 16:9 的 2K 图片，画面是紫猫。请只创建一个名为「晨雾」的图片节点，写好提示词，直接开始生成。',
    '用小云雀的图片模型2.5 Pro 生成一张云海图片，自动补全提示词并直接生图',
    '请调用小云雀 2.5 Pro 帮我生成一张16:9的2K照片，雨后街道',
  ]) assert.equal(scope(text), 'image', text);
  for (const text of [
    '用小云雀的图片模型2.5 Pro，实际生成一张9:16的2K图片试试。',
    '生成一张小猫，先让我审核提示词再执行。', '先做方案，再生成一张小猫', '画张小猫，仅创建节点',
    '生成一张小猫图，要先等我决定', '给我生成一张小猫，先看积分', '给我生成一张小猫，别提交',
    '给我生成一张小猫，能用哪个渠道', '请调用其他模型帮我生成一张16:9的2K图片',
  ]) assert.equal(scope(text), undefined, text);
});
