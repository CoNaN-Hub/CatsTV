import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { modelFixture } from './test-support/durable-model-switch-probe.mjs';
import { collectTurnEffects } from './canvas-turn.mjs';

const words = ['暗蓝清晨的雪岭，车灯趟过积雪。', '蓝调雪峰，银色车尾渐渐驶离。'];
const board = {id:'scene',type:'script',title:'两个镜头',metadata:{storyboard:{rows:[
  {id:'head',plotDescription:'车灯',durationSeconds:2}, {id:'tail',plotDescription:'远去',camera:'近地面跟拍后摇向远山',durationSeconds:4}
]}}};
const nativeMedia = {image:{model:'local-pippit::image',size:'16:9',resolution:'2K'}};

async function workflow(t, prompts = words) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(),'catstv-creative-handoff-'));
  const scriptBoard=structuredClone(board);
  scriptBoard.title=prompts.length+' 镜';
  for(let i=words.length;i<prompts.length;i++) {
    scriptBoard.metadata.storyboard.rows.push({id:'row-'+i,plotDescription:'镜头 '+(i+1),durationSeconds:3});
  }
  const canvas = {id:'canvas', revision:7, nodes:[],connections:[]};
  const attempts = [], writes = [];
  let fixture, session, action;
  const select = async model => {
    await fixture?.close();
    fixture = await modelFixture(directory,model,[model],request=>{
      attempts.push(request.model);
      const result = action;
      action = {reply:'分镜已完成，请核对。'};
      return result;
    },{
      readCanvas:async()=>structuredClone(canvas),
      buildTools:(_id,_log,_gen,turn,_session,{beforeCanvasWrite}={})=>[
        'canvas.nodes.create','canvas.script.prepare','canvas.script.row.update'
      ].map(op=>({
        label:op, name:op.replaceAll('.','_'), description:op, replay:'safe',
        parameters:{type:'object',properties:{expectedRevision:{type:'integer'},
          nodes:{type:'array',items:{type:'object'}},script:{type:'object'},nodeId:{type:'string'},
          patches:{type:'array',items:{type:'object'}}}},
        async execute(key,args,signal) {
          const checked=await beforeCanvasWrite(op,args,signal);
          assert.equal(checked ?? args.expectedRevision,canvas.revision);
          const result = {canvasId:canvas.id,revision:++canvas.revision};
          if (op==='canvas.script.prepare') {
            canvas.nodes.push(structuredClone(scriptBoard));
            result.created=[{id:board.id}];
            result.nodeId=board.id;
          } else if (op==='canvas.nodes.create') {
            const start=canvas.nodes.filter(n=>n.type==='image').length;
            result.created=args.nodes.map(({type,title,prompt},i)=>({id:'img'+(start+i),type,title,metadata:{prompt}}));
            canvas.nodes.push(...result.created);
          } else {
            const rows=canvas.nodes[0].metadata.storyboard.rows;
            for(const {rowId,imageNodeId} of args.patches) rows.find(row=>row.id===rowId).imageNodeId=imageNodeId;
            result.nodeId=args.nodeId;
          }
          writes.push(op);
          collectTurnEffects(turn,op,result,key);
          return {content:[{type:'text',text:JSON.stringify(result)}]};
        }
      }))
    });
    session = session ? await fixture.store.ensureSession('canvas',session.sessionId) : await fixture.store.createSession('canvas');
  };
  t.after(async()=>{await fixture?.close();fs.rmSync(directory,{recursive:true,force:true});});
  const send=async(id,text,response,revisionBefore=canvas.revision,media=nativeMedia)=>{
    action=response;
    return fixture.store.wait(session,await fixture.store.submit(session,{agentMode:'super',content:text,userText:text,
      turnId:id,requestId:id,revisionBefore,nativeMedia:media}));
  };
  await select('first');
  await send('pitch','帮我做一条汽车宣传片，先想方向',{reply:'方案 A · 城市夜雨\n方案 B · 雪山公路'});
  const script=await send('board','我选雪山公路，写到分镜表里',{toolCalls:[{
    id:'pre',name:'canvas_script_prepare',args:{expectedRevision:7,script:{title:board.title,rows:scriptBoard.metadata.storyboard.rows}}}]});
  assert.equal(script.creativeReview.phase,'storyboard');
  assert.equal(canvas.nodes[0]?.id,board.id);
  await select('second');
  const typed=await send('words','确认分镜，写提示词',{reply:prompts.map(s=>'\x60\x60\x60text\n'+s+'\n\x60\x60\x60').join('\n\n')});
  assert.equal(typed.creativeReview.phase,'prompts');
  assert.equal(typed.creativeReview.hold,undefined);
  const studio = JSON.stringify(fixture.payloads.at(-1).messages.at(-1));
  assert.ok(studio.includes('近地面跟拍后摇向远山'));
  assert.ok(!studio.includes('行id=tail'));
  assert.deepEqual(attempts,['first','first','first','second']);
  await select('third');
  return {send,canvas,writes,attempts,select};
}

const six = ['草穗微距，拂过一道晨光。', '草原上的银白色 LUMEN，远景。', '后视镜里映出云。', '车轮近景。', '穿过山谷。', '驶向远山。'];
const preview = '提示词没问题，就用当前配置的图片模型生成，先做前两个镜头让我看看。';
const configured = {image:{model:'local-pippit::图片美学模型 V8.2',size:'16:9',resolution:'1K'}};

test('a scoped image preview survives model setup, binds only the requested shots and never replays',async t=>{
  const {send,canvas,writes,attempts,select}=await workflow(t,six);
  const count=attempts.length;
  const pending=await send('ask',preview,{reply:'不应要求切换阶段'},8,{});
  assert.equal(pending.creativeReview.hold,true);
  assert.deepEqual(pending.creativeReview.shots,[1,2]);
  assert.match(pending.reply,/图片模型/);
  assert.equal(pending.nativeExecution,undefined);
  assert.deepEqual(writes,['canvas.script.prepare']);
  await select('reopened');
  const resume=()=>send('ready','设置好了',{reply:'不应重新抄写'},8,configured);
  const result=await resume();
  assert.equal(result.creativeReview.phase,'images');
  assert.deepEqual(result.nativeExecution?.prompts,six.slice(0,2));
  assert.deepEqual(canvas.nodes.slice(1).map(n=>n.metadata.prompt),six.slice(0,2));
  assert.deepEqual(canvas.nodes[0].metadata.storyboard.rows.map(r=>r.imageNodeId),['img0','img1',undefined,undefined,undefined,undefined]);
  assert.equal(attempts.length,count);
  await resume();
  const again=await send('duplicate','设置好了',{reply:'没有新任务。'});
  assert.equal(again.nativeExecution,undefined);
  assert.deepEqual(writes,['canvas.script.prepare','canvas.nodes.create','canvas.script.row.update']);
});

test('an explicit middle range writes its own row ids and shot numbers, never the first N',async t=>{
  const {send,canvas}=await workflow(t,six);
  const result=await send('subset','只生成第 2 至第 3 镜的首帧图。',{reply:'不应重新抄写'});
  assert.deepEqual(result.nativeExecution?.prompts,six.slice(1,3));
  assert.deepEqual(canvas.nodes.slice(1).map(n=>n.title),['首帧 02','首帧 03']);
  assert.deepEqual(canvas.nodes[0].metadata.storyboard.rows.filter(r=>r.imageNodeId).map(r=>r.id),['tail','row-2']);
});

test('preview approval is not approval of a whole film; an explicit request can finish the remaining images',async t=>{
  const {send,canvas,writes}=await workflow(t,six);
  const previewed=await send('preview',preview,{reply:'不应重新抄写'});
  assert.deepEqual(previewed.nativeExecution?.prompts,six.slice(0,2));
  for(const [i,node] of canvas.nodes.slice(1).entries()) {
    Object.assign(node.metadata,{status:'success',storageKey:'resource:returned-'+i});
  }
  canvas.revision++;
  const ok=await send('review','可以，继续。',{reply:'是否生成剩余四镜？'});
  assert.equal(ok.creativeReview.hold,true);
  assert.deepEqual(ok.creativeReview.remaining,[3,4,5,6]);
  assert.equal(ok.nativeExecution,undefined);
  const mismatch=await send('mismatch','继续生成剩下五镜的图片。',{reply:'请核对剩余数量。'});
  assert.equal(mismatch.nativeExecution,undefined);
  const overlap=await send('same','只生成前两镜的首帧图。',{reply:'这两镜已经有首帧。'});
  assert.equal(overlap.nativeExecution,undefined);
  assert.deepEqual(writes,['canvas.script.prepare','canvas.nodes.create','canvas.script.row.update']);
  const rest=await send('rest','继续生成剩下四镜的首帧图。',{reply:'不应重新抄写'});
  assert.deepEqual(rest.nativeExecution?.prompts,six.slice(2));
  assert.deepEqual(canvas.nodes[0].metadata.storyboard.rows.map(r=>r.imageNodeId),['img0','img1','img2','img3','img4','img5']);
  assert.equal(canvas.nodes.length,7);
});

test('a fresh request recovers a prior read-only session without treating old setup words as consent',async t=>{
  const {send,canvas,writes}=await workflow(t,six);
  for (const [id,text] of [['hold','先等等'],['setup','设置好了']]) {
    const past=await send(id,text,{reply:'暂未提交。'});
    assert.equal(past.creativeReview.hold,true);
    assert.equal(past.nativeExecution,undefined);
  }
  const result=await send('retry','只生成前两镜的首帧图。',{reply:'不应要求切换阶段'},canvas.revision,configured);
  assert.deepEqual(result.nativeExecution?.prompts,six.slice(0,2));
  assert.deepEqual(result.nativeMedia.image,configured.image);
  assert.deepEqual(writes,['canvas.script.prepare','canvas.nodes.create','canvas.script.row.update']);
});

test('video preparation needs approval and live results for every batch, ordered by the original shots',async t=>{
  const {send,canvas,select,writes}=await workflow(t,six);
  const two=await send('two','先生成第 2 至第 3 镜的首帧图。',{reply:'不应重新抄写'});
  assert.deepEqual(two.nativeExecution?.prompts,six.slice(1,3));
  const finish=(nodes,turnId)=>{
    for(const node of nodes) Object.assign(node.metadata,{
      status:'success',storageKey:'resource:r-'+node.id,
      nativeCreation:{id:'job-'+node.id,state:'completed',assistantTurnId:turnId}
    });
    canvas.revision++;
  };
  finish(canvas.nodes.slice(1),'two');
  await select('reopened');
  const rest=await send('rest','这两张没问题，继续生成剩下四镜的首帧图。',{reply:'不应重新抄写'});
  assert.deepEqual(rest.nativeExecution?.prompts,[six[0],...six.slice(3)]);
  const all='这六张图片都确认，生成视频。';
  const hold=await send('early',all,{reply:'尚未全部回填。'});
  assert.equal(hold.creativeReview.missingImages,true);
  finish(canvas.nodes.slice(3),'rest');
  const writesBefore=writes.length;
  for (const [id,text] of [['partial','这四张图片都确认，生成视频。'],['unspecified','可以，继续。']]) {
    const turn=await send(id,text,{reply:'请确认是否使用整组。'});
    assert.equal(turn.creativeReview.hold,true);
    assert.equal(turn.creativeReview.phase,'images');
  }
  canvas.nodes[1].metadata.prompt='已换成别的画面';
  canvas.revision++;
  const stale=await send('stale',all,{reply:'第一批已变更。'});
  assert.equal(stale.creativeReview.missingImages,true);
  canvas.nodes[1].metadata.prompt=six[1];
  canvas.revision++;
  const full=await send('full',all,{reply:'已收到完整首帧。'});
  assert.equal(full.creativeReview.phase,'video');
  assert.deepEqual(full.creativeReview.frames,[2,0,1,3,4,5].map(i=>({nodeId:'img'+i,resourceId:'r-img'+i})));
  assert.equal(writes.length,writesBefore);
});

test('a changed storyboard invalidates pending setup even when the modified row is outside the preview',async t=>{
  const {send,canvas,writes}=await workflow(t,six);
  await send('ask',preview,{reply:'请选模型'},8,{});
  canvas.nodes[0].metadata.storyboard.rows[5].durationSeconds=9;
  canvas.revision++;
  const changed=await send('ready','设置好了',{reply:'分镜变了。'});
  assert.equal(changed.creativeReview.changed,true);
  assert.equal(changed.nativeExecution,undefined);
  assert.deepEqual(writes,['canvas.script.prepare']);
});

test('approve a structured draft after a model switch: create and bind the exact prompts once without retyping them',async t=>{
  const {send,canvas,writes,attempts}=await workflow(t);
  const count=attempts.length;
  const approve=()=>send('confirm','这两条提示词都确认，开始出图',{reply:'不应依赖重新抄写'},8);
  const result=await approve();
  assert.equal(result.creativeReview.phase,'images');
  assert.deepEqual(result.nativeExecution?.prompts,words);
  assert.deepEqual(canvas.nodes.slice(1).map(n=>n.metadata.prompt),words);
  assert.deepEqual(canvas.nodes[0].metadata.storyboard.rows.map(r=>r.imageNodeId),['img0','img1']);
  assert.equal(attempts.length,count);
  await approve();
  assert.deepEqual(writes,['canvas.script.prepare','canvas.nodes.create','canvas.script.row.update']);
});

test('the old approval is invalid when a user edits the source after the prompt handoff',async t=>{
  const {send,canvas,writes}=await workflow(t);
  canvas.nodes[0].metadata.storyboard.rows[1].durationSeconds=5;
  canvas.revision++;
  const result=await send('confirm','这两条提示词都确认，开始出图',{reply:'已变更，请重新确认分镜。'});
  assert.equal(result.creativeReview.hold,true);
  assert.equal(result.nativeExecution,undefined);
  assert.deepEqual(writes,['canvas.script.prepare']);
  const stale=await send('again','继续',{reply:'请先确认变过的分镜。'});
  assert.equal(stale.creativeReview.hold,true);
  const typed=await send('new-words','确认现在的分镜，请写提示词',{reply:words.map(s=>'\x60\x60\x60text\n'+s+'\n\x60\x60\x60').join('\n\n')});
  assert.equal(typed.creativeReview.phase,'prompts');
  assert.equal(typed.creativeReview.hold,undefined);
  assert.equal(typed.nativeExecution,undefined);
  canvas.nodes[0].metadata.storyboard.rows[1].durationSeconds=6;
  canvas.revision++;
  const changedAgain=await send('retry','提示词通过，出图',{reply:'分镜又有调整。'});
  assert.equal(changedAgain.creativeReview.hold,true);
  assert.equal(changedAgain.creativeReview.phase,'storyboard');
  assert.deepEqual(writes,['canvas.script.prepare']);
});
