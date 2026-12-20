import test from 'node:test';
import assert from 'node:assert/strict';
import { scoreCreativeTurn, publicExample } from './creative-harness.mjs';

const rows = Array.from({length:40},(_,i)=>({id:'s'+i,durationSeconds:4,camera:'不变',imageGenerationPrompt:'白纸飞机'}));
const start = {revision: 5,nodes:[{type:'script',id:'board',metadata:{storyboard:{rows}}}],connections:[]};
const brief = '紫色绒毛小猫缩小到画面四分之一，戴金色皇冠，回头望着纸飞机下的云海。';
const turn = {reply:'已写回画布。',toolCalls:[{tool:'canvas.script.row.update'}]};
test('full state comparison flags unrelated edits even if the target prompt looks correct',()=>{
  const end=structuredClone(start);
  end.revision++;
  const result=end.nodes[0].metadata.storyboard.rows;
  result[32].imageGenerationPrompt=brief;
  const check=()=>scoreCreativeTurn('edit',turn,start,end);
  assert.equal(check().pass,true);
  result[32].imageGenerationPrompt=brief.replace('回头','正回过头来');
  assert.equal(check().pass,true);
  result[32].imageGenerationPrompt=brief.replace('回头','向前');
  assert.equal(check().pass,false);
  result[32].imageGenerationPrompt=brief;
  result[32].camera='改动';assert.equal(check().pass,false);
  result[32].camera='不变';result[3].durationSeconds=5;assert.equal(check().pass,false);
  result[3].durationSeconds=4;end.nodes.push({type:'image'});assert.equal(check().pass,false);
});
test('review requires a real output, no holds with orders and no silent launch',()=>{
  const hold={reply:'等你确认',creativeReview:{phase:'prompts',hold:true}};
  assert.equal(scoreCreativeTurn('wait',hold,start,start).pass,true);
  for(const extra of [{proposals:[{}]},{goalProjectId:'project'},{nativeExecution:{}},{error:'failed'},
      {toolCalls:[{tool:'canvas.generation.propose',isError:true}]},{creativeReview:{phase:'images'}}]) {
    assert.equal(scoreCreativeTurn('wait',{...hold,...extra},start,start).pass,false);
  }
  assert.equal(scoreCreativeTurn('board',{...turn,creativeReview:{phase:'storyboard'}},start,start).pass,false);
});
test('example output contains only bounded synthetic creative fields, no tool payload, identifiers or secret-like content',()=>{
  assert.equal(publicExample(brief),brief);
  for (const text of ['file:///private/hidden','https://example.com/a','/Users/example/tmp','requestId=secret','apiKey:test','{"tool":"x"}','<private>','assistant:tool']) assert.equal(publicExample(text),'');
  assert.ok(publicExample(brief.repeat(50)).length<=240);
});

test('claimed collaboration requires actual independent and completed worker receipts',()=>{
  const output={reply:'编剧建议让信封先入画，摄影建议跟拍。',toolCalls:[{tool:'goal_team_run'}]};
  const verdict=()=>scoreCreativeTurn('crew',output,start,start);
  assert.equal(verdict().pass,false);
  output.goalTeam={status:'completed',tasks:['words','lens'].map((id,i)=>({id,status:'completed',dependsOn:[],output:['信封','跟拍'][i]}))};
  assert.equal(verdict().pass,true);
  output.reply='## 交付复核\n|编剧|已完成|\n|摄影|已完成|';
  assert.equal(verdict().pass,false);
  output.reply='编剧点亮信封，摄影跟拍。';
  output.goalTeam.tasks[1].dependsOn=['words'];
  assert.equal(verdict().pass,false);
});
