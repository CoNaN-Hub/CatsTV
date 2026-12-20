import test from 'node:test';
import assert from 'node:assert/strict';
import { createGoalExtensions } from './goal-extensions.mjs';
import { shotScope } from './shot-scope.mjs';

const rows = Array.from({length:40},(_,i)=>({id:'s'+(i+1),shotNumber:i+1,camera:'微距跟拍',durationSeconds:4,
  imageGenerationPrompt:'紫猫',imageNodeId:i===32?'photo':undefined,videoNodeId:'shared'}));
const board = {id:'b',type:'script',metadata:{storyboard:{rows}}};
const canvas = {id:'c',revision:4,nodes:[board,{id:'photo',type:'image',metadata:{resourceId:'original'}},{id:'shared',type:'video'}]};
const request = {agentMode:'super',userText:'只改第33镜的图片提示词，紫猫小一点。机位、时长和其他镜头都保持不变。'};
const update = {nodeId:'b',expectedRevision:4,patches:[{rowId:'s33',imageGenerationPrompt:'很小的紫猫'}]};
function setup(input=request, snapshot=canvas) {
  const entry={input:{...input,shotScope:shotScope(input,snapshot)},turn:{turnId:'a',createdNodeIds:[]},generation:{},superAgent:true};
  let current=snapshot;
  const goal=createGoalExtensions({entry,canvasId:'c',readCanvas:async()=>current});
  const change=(p=update,op='canvas.script.row.update')=>goal.beforeCanvasWrite(op,p);
  return {entry,goal,change,replace:c=>{current=c;}};
}
test('filter exact field and exact board/row before execution; no broad mutate escape via a specialist',async()=>{
  const {change,entry,goal}=setup();
  assert.deepEqual(entry.input.shotScope.rows.map(r=>r.rowId),['s33']);
  await change();
  for (const patch of [{rowId:'s31'}, {durationSeconds:7}, {camera:'pan'}, {imageNodeId:'other'}, {videoMotionPrompt:'替换'}]) {
    await assert.rejects(change({...update,patches:[{...update.patches[0],...patch}]}));
  }
  await assert.rejects(change({...update,nodeId:'other'}));
  await assert.rejects(change({...update,canvasId:'other'}));
  await assert.rejects(change({nodeId:'photo',patch:{content:'x'}},'canvas.node.update'));
  await assert.rejects(goal.beforeCanvasWrite('canvas.document.commit',{},null,{role:'layout'}));
});
test('canvas reordering, a replacement, a stale row, or missing and ambiguous evidence stops the original write',async()=>{
  for (const alter of [c=>c.nodes[0].metadata.storyboard.rows[32].id='different',
    c=>c.nodes[1].metadata.resourceId='replaced', c=>c.nodes[0].metadata.storyboard.rows[32].camera='推近',
    c=>c.nodes.push({...structuredClone(board),id:'other'})]) {
    const {change,replace}=setup();
    const now=structuredClone(canvas); alter(now);now.revision++;
    replace(now);
    await assert.rejects(change({...update,expectedRevision:5}));
  }
  for (const incomplete of [{nodes:[]}, {nodes:[board,{...board,id:'other'}]}]) {
    await assert.rejects(setup(request,incomplete).change());
  }
});
test('a reference, a duration and a new count never lock an unrelated creation; preview only never writes',async()=>{
  for (const userText of ['照着第33镜新建一张参考图','请写一份40镜的分镜表','做一个镜头 3 秒长的短片','请改写这句旁白「第33镜换成雨天」']) {
    assert.equal(shotScope({...request,userText},canvas),undefined,userText);
  }
  const noWrite=setup({agentMode:'super',userText:'第33镜小猫缩小一点，先给我看提示词，客户点头再生图。'});
  await assert.rejects(noWrite.change());
  await assert.rejects(setup({agentMode:'super',userText:'仅修改第33镜画面'}).change(
    {nodeId:'shared',patch:{content:'x'}},'canvas.node.update'));
});

test('a correction inside a reviewed storyboard stays limited to the requested row and field',async()=>{
  const edit={...request,userText:'只改第33镜的机位为低角度。',creativeReview:{phase:'storyboard'}};
  const {entry,goal,change}=setup(edit);
  const list=goal.projectTurnTools([{role:'system',toolsAdded:['canvas_script_prepare','canvas_script_row_update','canvas_script_rows_append'].map(name=>({name}))}],entry.input);
  assert.deepEqual(list[0].toolsAdded.map(t=>t.name),['canvas_script_row_update']);
  await change({...update,patches:[{rowId:'s33',camera:'低角度'}]});
  await assert.rejects(change({...update,patches:[{rowId:'s32',camera:'低角度'}]}));
});
