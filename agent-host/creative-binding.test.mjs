import { test,expect } from 'bun:test';
import { boardInstruction, reviewReceipt, bindingIsCurrent, checkBoundWrite, bindingFor } from './creative-binding.mjs';
import { publicDurableTurn } from './durable-turn-projection.mjs';

const canvas = {id:'c',revision:8,nodes:[
  {id:'other',type:'image',metadata:{prompt:'另一条画线'}},
  {id:'s',type:'script',metadata:{storyboard:{rows:[
    {id:'a',durationSeconds:2,plotDescription:'车入场',camera:'低角度'},
    {id:'b',durationSeconds:4,plotDescription:'车出场',camera:'航拍'}]}}}]};
const active={agentMode:'super',turnId:'board',creativeReview:{phase:'storyboard'},userText:'按第二个方向写分镜'};
const change={createdNodeIds:['s'],updatedNodeIds:['s']};
const current=()=>reviewReceipt(active,{reply:'已写回。'},change,async()=>canvas);
test('prompt handoff uses shot order and count, while writes retain verified row IDs', async()=>{
  const {reviewBinding}=await current();
  const instruction=phase=>boardInstruction({creativeReview:{phase},reviewBinding});
  expect(instruction('prompts')).not.toContain('rowIds');
  expect(instruction('prompts')).toContain('2');
  expect(instruction('images')).toContain('"rowIds":["a","b"]');
  expect(reviewBinding.boards[0].rowIds).toEqual(['a','b']);
});

test('a storyboard receipt pins the current sequence and ignores unrelated canvas changes or result links',async()=>{
  const receipt=await current();
  const binding=receipt.reviewBinding;
  expect(binding.shotCount).toBe(2);
  expect(JSON.stringify(publicDurableTurn({...active,...receipt}))).not.toContain('reviewBinding');
  const updated=structuredClone(canvas);
  updated.revision++;
  updated.nodes[0].metadata.prompt='其他项目';
  updated.nodes[1].metadata.storyboard.rows[0].imageNodeId='image-a';
  expect(bindingIsCurrent(binding,updated)).toBe(true);
  for(const change of [r=>r.reverse(),r=>r.shift(),r=>r[0].camera='俯拍',r=>r[1].durationSeconds=5,r=>r[0].id='c',r=>r[1].plotDescription='被用户修改']){
    const a=structuredClone(canvas);
    change(a.nodes[1].metadata.storyboard.rows);
    expect(bindingIsCurrent(binding,a)).toBe(false);
  }
  expect(bindingIsCurrent(binding,{...canvas,nodes:[]})).toBeFalse();
  expect(bindingIsCurrent(binding,undefined)).toBeFalse();
});
test('a new committed draft preserves its source through discussion and edits, but not a new unrelated task',async()=>{
  const prior = {...active,...await current()};
  const typed={turnId:'p',creativeReview:{phase:'prompts',sourceTurnId:'board'},reviewBinding:prior.reviewBinding};
  const waiting={turnId:'hold',creativeReview:{phase:'prompts',hold:true}};
  expect(bindingFor(typed.creativeReview,[prior])).toEqual(prior.reviewBinding);
  expect(bindingFor({phase:'prompts'},[prior,typed,waiting])).toEqual(prior.reviewBinding);
  expect(bindingFor({phase:'concept'},[prior,typed])).toBeUndefined();
  expect(bindingFor({phase:'images',sourceTurnId:'p'},[{...prior,undone:true},typed])?.invalid).toBe(true);
  expect((await reviewReceipt(active,{reply:'ok'},change,async()=>{throw Error('unavailable')})).reviewBinding.invalid).toBe(true);
});
test('writes recheck confirmed boards even when the revision was rebased; row bindings cannot be reordered',async()=>{
  const entry={turn:{createdNodeIds:['one','two']},input:{...await current(),creativeReview:{phase:'images'}}};
  const save = (args,read=()=>canvas)=>checkBoundWrite(entry,'c','canvas.script.row.update',args,read);
  const patch=(rowId,imageNodeId)=>({nodeId:'s',patches:[{rowId,imageNodeId}]});
  expect(await save(patch('a','one'))).toBe(8);
  await expect(save(patch('a','two'))).rejects.toThrow();
  await expect(save({...patch('b','two'),nodeId:'different'})).rejects.toThrow();
  await expect(save(patch('b','two'),()=>({...canvas,nodes:[]}))).rejects.toThrow();
  await expect(save(patch('b','two'),()=>({...canvas,id:'different'}))).rejects.toThrow();
});
test('completion saves only safe private review data and never advances from a stopped turn',async()=>{
  const selection = await reviewReceipt({...active,creativeReview:{phase:'concept'}},{reply:'A · 月光\nB · 朝阳'});
  expect(selection.creativeOptions.items.map(row=>row.title)).toEqual(['月光','朝阳']);
  expect(await reviewReceipt(active,{cancelled:true},change,async()=>canvas)).toEqual({});
  const result=await reviewReceipt({nativeReview:{outputs:[{nodeId:'n',resourceId:'r',jobId:'j',version:'v',width:1,height:1}]},sourceTurnId:'im'}, {reply:'已完成'});
  expect(result.reviewedOutput?.sourceTurnId).toBe('im');
  expect(publicDurableTurn(result)).not.toHaveProperty('reviewedOutput');
});

test('scoped writes re-check the selected row, cannot replace an existing image or link only part of a batch',async()=>{
  const {reviewBinding}=await current();
  const live=structuredClone(canvas);
  const save=(shots,ids,patches)=>checkBoundWrite({turn:{createdNodeIds:ids},
    input:{reviewBinding,creativeReview:{phase:'images',shots}}},'c','canvas.script.row.update',
    {nodeId:'s',patches},()=>live);
  const a={rowId:'a',imageNodeId:'new-1'}, b={rowId:'b',imageNodeId:'new-2'};
  await expect(save([1,2],['new-1','new-2'],[a])).rejects.toThrow();
  await expect(save([1,2],['new-1','new-2'],[a,a])).rejects.toThrow();
  await expect(save([2],['new-1'],[a])).rejects.toThrow();
  live.nodes[1].metadata.storyboard.rows[0].imageNodeId='manual';
  expect(await save([2],['new-2'],[b])).toBe(8);
  live.nodes[1].metadata.storyboard.rows[1].imageNodeId='another';
  await expect(save([2],['new-2'],[b])).rejects.toThrow();
  expect(bindingIsCurrent(reviewBinding,live,[2])).toBe(false);
});

test('reference refresh in place invalidates the old approval even when IDs stay the same',async()=>{
  const doc=structuredClone(canvas);
  const meta=doc.nodes[0].metadata;
  meta.nativeCreation={id:'job-1',state:'completed'};
  meta.storageKey='resource:ref';
  doc.nodes[1].metadata.storyboard.rows[1].imageRefs=[{nodeId:'other',role:'prop'}];
  const {reviewBinding}=await reviewReceipt(active,{reply:'完成'},change,()=>doc);
  expect(bindingIsCurrent(reviewBinding,doc)).toBeTrue();
  meta.nativeCreation.id='job-2';
  expect(bindingIsCurrent(reviewBinding,doc)).toBeFalse();
  meta.nativeCreation.id='job-1';
  meta.storageKey='resource:new';
  expect(bindingIsCurrent(reviewBinding,doc)).toBeFalse();
  expect(JSON.stringify(reviewBinding)).not.toContain('resource:ref');
});

test('trusted shot count guides any provider, incomplete blocks get a single read-only recovery',async()=>{
  const {createGoalExtensions}=await import('./goal-extensions.mjs');
  const stage={...active,...await current(),creativeReview:{phase:'prompts',sourceTurnId:'board'}};
  const entry={turn:{proposals:[]},input:stage,generation:{},superAgent:true};
  const goal=createGoalExtensions({entry,canvasId:'c'});
  const request=goal.projectTurnTools([{role:'system',sections:{instructions:'base'}}],stage);
  expect(request[0].sections.instructions).toContain('共 2 镜');
  const output=text=>({content:[{type:'text',text}]});
  const one='\x60\x60\x60text\n云中一辆汽车\n\x60\x60\x60';
  expect(await goal.onYield(output(one+'\n'+one+' 夜'),{...stage,creativeReview:{phase:'prompts',hold:true}})).toBeUndefined();
  expect(await goal.onYield(output(one+'\n'+one),stage)).toBeUndefined();
  expect((await goal.onYield(output(one),stage))?.continue).toContain('2');
  expect(await goal.onYield(output(one),stage)).toBeUndefined();
});
