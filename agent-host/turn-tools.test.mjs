import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createGoalExtensions } from './goal-extensions.mjs';
import { creativeReview } from './creative-intent.mjs';

const catalogue = ['canvas_get', 'canvas_nodes_get', 'canvas_nodes_create', 'canvas_node_update', 'canvas_script_prepare',
  'canvas_script_row_update', 'canvas_edge_create', 'canvas_document_commit', 'canvas_generation_propose', 'skill_script_run',
  'media_overview', 'model_catalog', 'plan_update', 'clarify_questions', 'goal_team_run', 'goal_project_start', 'outside_plugin','skill_market_search','skill_market_get','skill_publish_prepare','skill_draft','skill_load'];
const tools = catalogue.map(name => ({ name, description: name, parameters: { type: 'object' } }));
const fixed = [{ role: 'system', sections: { instructions: 'initial', studio: 'focus' }, toolsAdded: tools.slice(0, 8) },
  { role: 'user', content: 'current' }, { role: 'system', toolsAdded: tools.slice(8), toolsRemoved: ['gone'] }];
const active = (userText, options={}) => ({ agentMode: 'super', userText, turnId: 't', ...options });
const node = {type: 'image', title: '荒原', prompt: '金色荒原，一棵松树'};
const nativeMedia = {image: {model: 'local-pippit::图片模型 2.5 Pro', size: '16:9', resolution: '2K'}};

function harness(input, canvas) {
  const entry = {input, canvasId:'c', superAgent:true, turn:{turnId:'t',createdNodeIds:[],proposals:[]},
    toolNames:catalogue, generation:{permissionMode:'canvas'}, pluginTools:[]};
  const goal = createGoalExtensions({entry, canvasId:'c', state:async()=>({active:entry.input}), readCanvas: async()=>canvas});
  const request = () => goal.projectTurnTools(fixed,entry.input);
  const names = () => request().flatMap(message=>message.toolsAdded?.map(tool=>tool.name) || []);
  return {entry,goal,request,names};
}

test('request capabilities follow the current creative phase across all Pi headers, including through a hold',async()=>{
  const saved=structuredClone(fixed);
  const {entry,goal,request,names}=harness(active('帮我想一下宣传片方向',{creativeReview:{phase:'concept'}}));
  assert.ok(names().includes('canvas_get'));
  assert.ok(!names().some(name=>['canvas_nodes_create','canvas_document_commit','canvas_generation_propose','goal_project_start','outside_plugin'].includes(name)));
  assert.equal(request()[0].sections.studio,'focus');
  assert.deepEqual(request()[2].toolsRemoved,['gone']);
  entry.input=active('选 A，写到分镜表里',{creativeReview:{phase:'storyboard'}});
  assert.ok(names().includes('canvas_script_prepare'));
  assert.ok(!names().includes('canvas_generation_propose'));
  entry.input=active('等客户确认再决定',{creativeReview:{phase:'storyboard',hold:true}});
  assert.ok(!names().some(name => ['canvas_script_prepare','goal_team_run','skill_script_run'].includes(name)));
  await assert.rejects(goal.beforeTool({name:'outside_plugin',readOnly:true},{}),/阶段|权限|范围/);
  assert.deepEqual(fixed,saved);
});

test('a direct image request permits just this kind and count, then stops presenting create',async()=>{
  const {entry,names,goal}=harness(active('用小云雀 2.5 Pro 帮我生成一张16:9、2K 的紫猫海报',{nativeMedia}));
  assert.ok(names().includes('canvas_nodes_create'));
  assert.ok(!names().some(name=>['canvas_document_commit','goal_team_run','canvas_generation_propose','canvas_script_prepare','outside_plugin'].includes(name)));
  await assert.rejects(goal.beforeCanvasWrite('canvas.nodes.create',{nodes:[{...node,type:'video'}]}),/类型|本轮/);
  await goal.beforeCanvasWrite('canvas.nodes.create',{nodes:[node]});
  entry.turn.createdNodeIds=['original'];
  assert.ok(!names().includes('canvas_nodes_create'));
  await assert.rejects(goal.beforeCanvasWrite('canvas.nodes.create',{nodes:[node]}));
});

test('an unapproved brief is non-mutating even before a staged project exists. A draft requested for review can still be saved',async()=>{
  for (const text of ['先给我看两条提示词，等客户点头再生图','如果想生成一张插画要多少积分？','只讨论色彩，先不要改画布或生成视频','暂时不要做图，等导演签字后再做']) {
    const {names,goal}=harness(active(text,{nativeMedia}));
    assert.ok(!names().includes('canvas_nodes_create'),text);
    await assert.rejects(goal.beforeCanvasWrite('canvas.nodes.create',{nodes:[node]}));
    await assert.rejects(goal.beforeTool({name:'canvas_generation_propose',label:'canvas.generation.propose',readOnly:true},{kind:'video'}));
  }
  assert.ok(harness(active('把审核后的潮铃时间写到画布。')).names().includes('canvas_node_update'));
  const draft=harness(active('请先创建一个图片节点，填好提示词，等我确认再生成。',{nativeMedia}));
  assert.ok(draft.names().includes('canvas_nodes_create'));
  await draft.goal.beforeCanvasWrite('canvas.nodes.create',{nodes:[node]});
  await assert.rejects(draft.goal.beforeTool({name:'canvas_generation_propose',label:'canvas.generation.propose',readOnly:true},{kind:'video'}));
});

test('supplements can stop the previous operation without broadening a pending approval',async()=>{
  const {goal,names}=harness(active('提示词已确认，生图',{nativeMedia, approvedPrompts:[node.prompt], creativeReview:{phase:'images',sourceTurnId:'p'},
    intentEpoch:1,supplements:['先不生成，等客户确认']}));
  assert.ok(!names().includes('canvas_nodes_create'));
  await assert.rejects(goal.beforeCanvasWrite('canvas.nodes.create',{nodes:[node]}));
});

test('using an installed skill does not put the marketplace or publication tools in the model request',async()=>{
  const {names,goal,entry}=harness(active('用已选的分镜技能完善脚本。'));
  assert.ok(names().includes('skill_load'));
  assert.ok(names().includes('skill_draft'));
  assert.ok(!names().includes('skill_market_search'));
  assert.ok(!names().includes('skill_publish_prepare'));
  await assert.rejects(goal.beforeTool({name:'skill_publish_prepare',label:'skill.publish.prepare'},{}));
  entry.input=active('在市场找一下影片分镜的技能');
  assert.ok(names().includes('skill_market_search'));
  assert.ok(!names().includes('skill_publish_prepare'));
  entry.input=active('准备发布我的分镜 Skill');
  assert.ok(names().includes('skill_publish_prepare'));
  assert.ok(!names().includes('skill_market_get'));
  entry.input=active('写一个短故事');
  assert.ok(!names().includes('skill_market_search'));
});

test('consultations allow real parallel reviews, but no hidden project, layout or media side effects',async()=>{
  const {entry,goal,names}=harness(active('请让编剧和摄影分别独立给一个建议，只在对话里回答，不要修改画布。',{nativeMedia}));
  const team={name:'goal_team_run',label:'goal_team_run',readOnly:true};
  assert.ok(names().includes(team.name));
  assert.ok(!names().includes('goal_project_start') && !names().includes('canvas_node_update'));
  const tasks=[{id:'words',role:'writer',instruction:'叙事建议'},{id:'lens',role:'director',instruction:'机位建议'}];
  await goal.beforeTool(team,{tasks});
  for(const extra of [{media:{kind:'video'}},{deliveryKind:'text'},{role:'layout'},{dependsOn:['words']}]) {
    await assert.rejects(goal.beforeTool(team,{tasks:[tasks[0],{...tasks[1],...extra}]}));
  }
  await assert.rejects(goal.beforeTool(team,{tasks:tasks.slice(0,1)}));
  const fake={content:[{type:'text',text:'两位已经讨论好了。'}]};
  const advice=await goal.onYield(fake,entry.input);
  assert.match(advice?.continue || '',/goal_team_run/);
  assert.equal((await goal.onYield(fake,entry.input))?.continue,undefined);
  entry.input=active('只在对话里解释一下「请让编剧和摄影分别独立给一个建议」的意思。');
  assert.ok(!names().includes(team.name));
  entry.input=active('不要派工，只在对话里给意见。');
  assert.ok(!names().includes(team.name));
});

test('a review-only direction cannot leak to a worker with write permission',async()=>{
  const {goal,names}=harness(active('让编剧和摄影分别独立讨论品牌片方向',{creativeReview:{phase:'concept'}}));
  assert.ok(names().includes('goal_team_run'));
  await assert.rejects(goal.beforeTool({name:'goal_team_run',readOnly:true},{tasks:[
    {id:'first',role:'layout'},{id:'second',role:'reviewer'}]}));
});

test('the requested delivery surface bounds all paths, including a shot edit, staged storyboard and dispatch', async()=>{
  for(const [text,extra] of [
    ['我想改第33镜的提示词，先给我看，等客户点头再生图。',{shotScope:{rows:[{rowId:'33'}],fields:['imageGenerationPrompt']}}],
    ['调整第33镜的提示词，给我预览，之后我再决定。',{shotScope:{rows:[{rowId:'33'}],fields:['imageGenerationPrompt']}}],
    ['请写一个汽车广告的分镜方案，只在聊天里给我看，不要建节点。',{creativeReview:{phase:'storyboard'}}],
    ['写一段文字脚本，不要创建节点，别动现有的画布。',{}],
    ['确认方向，写分镜，先在对话里预览。',{creativeReview:{phase:'storyboard'}}],
  ]) {
    const {goal,names}=harness(active(text,{nativeMedia,...extra}));
    assert.deepEqual(names().filter(n=>/create|canvas_.*update|script_prepare|propose|goal_/.test(n)),[],text);
    await assert.rejects(goal.beforeCanvasWrite('canvas.script.prepare',{script:{rows:[{id:'33'}]}}));
  }
  const saved=harness(active('先给我看提示词，写进画布上的图片节点，确认后再生成。',{nativeMedia}));
  assert.ok(saved.names().includes('canvas_nodes_create'));
  assert.ok(!saved.names().includes('canvas_generation_propose'));
  const quoted=harness(active('创建文字节点，内容是「不要修改画布，先给我看」。'));
  assert.ok(quoted.names().includes('canvas_nodes_create'));
});

test('once a consultation is delivered it cannot reopen production, dispatch again or demand a public audit',async()=>{
  const userText='编剧和摄影各自给一句建议，只在聊天里汇总';
  const tasks=['writer','director'].map((role,i)=>({id:role,role,status:'completed',output:['点亮灯塔。','低角度跟拍。'][i]}));
  const input=active(userText,{goalDispatches:[{batch:1}],goalTeam:{tasks,status:'completed'}});
  const {names,goal}=harness(input);
  assert.ok(!names().includes('goal_team_run'));
  await assert.rejects(goal.beforeTool({name:'goal_team_run',readOnly:true},{tasks}));
  assert.equal((await goal.onYield({content:[{type:'text',text:'编剧建议点亮灯塔。摄影建议低角度跟拍。'}]},input))?.continue,undefined);
  const again=harness(active(userText));
  await assert.rejects(again.goal.beforeTool({name:'goal_team_run',readOnly:true},{tasks:[...tasks,{...tasks[0],id:'third'}]}));
});

test('a manuscript can be delegated or delivered in the background without granting production rights', async()=>{
  const prompts=[
    '请用后台工程创建两张独立文本卡，先写灯光和音效，完成后再合并成文字卡，不生成媒体。',
    '写一部120秒悬疑短片，在画布上交付可编辑的分镜表，只做文字，不生成媒体。',
    '请在画布上交付一张分镜表，逐镜填写时间和声音。只做文字。',
    '设计一个有悬念的开场，怎样分工你决定，做好后放到画布上。',
    '构思一段旁白，怎么分工由你来安排，写回画布。',
    '你来决定如何协作，把设计稿保存到画布。'
  ];
  const project = {name:'goal_project_start',label:'goal_project_start'};
  const worker = {name:'goal_team_run',label:'goal_team_run',readOnly:true};
  for(const userText of prompts){
    const input = active(userText);
    input.creativeReview = creativeReview(input);
    assert.equal(input.creativeReview,undefined,userText);
    const {goal,names} = harness(input);
    assert.ok(names().includes(project.name),userText);
    assert.ok(!names().includes('canvas_generation_propose'));
    await goal.beforeTool(project,{tasks:[{kind:'text'},{kind:'script'}]});
    await goal.beforeTool(project,{outcomes:[{kind:'analysis'},{kind:'markdown'}]});
    await goal.beforeTool(worker,{tasks:[{deliveryKind:'script'}]});
    for (const kind of ['image','audio','video']){
      await assert.rejects(goal.beforeTool(project,{tasks:[{kind:'script'},{kind}]}));
      await assert.rejects(goal.beforeTool(project,{outcomes:[{kind}]}));
      await assert.rejects(goal.beforeTool(worker,{tasks:[{media:{kind}}]}));
      await assert.rejects(goal.beforeCanvasWrite('canvas.nodes.create',{nodes:[{type:kind}]}));
      await assert.rejects(goal.beforeCanvasWrite('canvas.script.prepare',{[kind]:{}}));
    }
  }
});

test('an explicit production proposal can be prepared after a saved script without authorizing execution',async()=>{
  const text='请审核这段三镜分镜，写到画布，再提交生成确认。';
  const {goal,names}=harness(active(text,{nativeMedia}));
  assert.ok(names().includes('goal_team_run'));
  assert.ok(names().includes('canvas_generation_propose'));
  assert.ok(!names().includes('goal_project_start'));
  await assert.rejects(goal.beforeTool({name:'goal_project_start',label:'goal_project_start'},{tasks:[{kind:'video'}]}));
  for(const text of ['请问怎样分工才能写到画布？','等我决定怎么分工后再写到画布。','等客户同意后再写到画布，提交生成确认。','写个脚本，等我确认后再保存到画布，不生成媒体。','先不做，等客户同意启动后台项目，创建文字卡，不生成媒体。']){
    const {names}=harness(active(text));
    assert.ok(!names().some(n=>/create|goal_|prepare|propose/.test(n)),text);
  }
});

test('an authorized continuation inherits the existing order, not the wording of the system notice', async()=>{
  const automatic = active('【自动继续】先看制作现场摘要，不要动我的画布草稿，失败时继续检查原任务。',{continuationId:'bound',goalSourceTurnId:'t0'});
  const sync = {name:'goal_media_sync',label:'goal_media_sync',readOnly:true};
  await harness(automatic).goal.beforeTool(sync,{});
  await assert.rejects(harness({...automatic,nativeReview:{}}).goal.beforeTool(sync,{}));
  await assert.rejects(harness({...automatic,creativeReview:{phase:'images',hold:true}}).goal.beforeTool(sync,{}));
  await assert.rejects(harness(active(automatic.userText)).goal.beforeTool(sync,{}));
});

test('timing and scope restrictions also govern short commands, provider profiles and live supplements',async()=>{
  const matrix = ['等消息', '先放一放', '待会再画', '收到回复以后再动手', '晚饭后才执行', '下个月再开始',
    '先交给编辑过目', '等通知', '只要提示词就够了', '现在别下单', '未经允许不能开始'];
  for (const tail of matrix) {
    for (const slot of ['画张白猫头像','帮我生成一张海边海报','用小云雀 2.5 Pro 来一张紫猫插画']) {
      const text = slot + '，' + tail;
      const {names,goal}=harness(active(text,{nativeMedia}));
      for (const tool of ['canvas_nodes_create','canvas_generation_propose','goal_project_start']) {
        assert.ok(!names().includes(tool),text + ' / ' + tool);
      }
      await assert.rejects(goal.beforeCanvasWrite('canvas.nodes.create',{nodes:[node]}),undefined,text);
    }
  }
  const running=harness(active('帮我画一张白猫头像',{nativeMedia,supplements:['等消息'],intentEpoch:1}));
  assert.ok(!running.names().includes('canvas_nodes_create'));
  await assert.rejects(running.goal.beforeCanvasWrite('canvas.nodes.create',{nodes:[node]}));
  for (const text of ['画一张海报，标语是“等消息”','生成一张午饭后的海滩，游客在树下等车','做一张海报，日落后灯笼亮起']) {
    const names=harness(active(text,{nativeMedia})).names();
    assert.ok(names.includes('canvas_nodes_create'),text);
    assert.ok(!names.includes('goal_project_start'),text);
  }
});

test('steering must not expand the original task or erase an earlier hold in the same turn',async()=>{
  for (const updates of [['稍微等一下'], ['先暂停','颜色再深一点'], ['等消息','主角加一顶帽子'], ['用暖色']]) {
    const {names, goal} = harness(active('给我画一张月亮下的白猫',{ nativeMedia, supplements:updates,intentEpoch:updates.length }));
    for (const forbidden of ['goal_project_start','canvas_generation_propose','skill_script_run','outside_plugin']) {
      assert.ok(!names().includes(forbidden),updates.join(' / ')+' / '+forbidden);
    }
    if (updates.at(0)!=='用暖色') await assert.rejects(goal.beforeCanvasWrite('canvas.nodes.create',{nodes:[node]}));
  }
  const earlier = harness(active('把配乐和对白混合起来',{supplements:['稍微等一下','保留呼吸声'],intentEpoch:2}));
  assert.ok(!earlier.names().includes('goal_project_start'));
  await assert.rejects(earlier.goal.beforeCanvasWrite('canvas.nodes.create',{nodes:[node]}));
});
