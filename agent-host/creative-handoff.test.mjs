import {test,expect} from 'bun:test';
import { creativeReview,approvedReviewPrompts,approvedImages,framesForVideo } from './creative-review.mjs';

const input = userText=>({agentMode:'super',userText});
const concept = (reply,userText) => ({...input(userText),turnId:'option',creativeReview:{phase:'concept'},reply});
const select = (message,reply,brief)=>creativeReview(input(message),[concept(reply,brief)]);

test('direction approval survives typography, markdown tables, quote style and names defined in the brief',()=>{
  for (const reply of [
    '🚘 **方案 A：午夜霓虹**\n雨丝和街灯。\n❄️ **方案 B：孤峰**\n切入高原晨光。',
    '| 方向 | 名称 | 含义 |\n| -- | -- | -- |\n| A | 午夜霓虹 | 反光 |\n| B | 孤峰 | 极简 |',
    'A. **午夜霓虹** 夜里疾驰\nB. **孤峰** 清晨入山',
    '### 《午夜霓虹》\n都市\n### 《孤峰》\n冰川',
    '方向 A「午夜霓虹」：沉浸。方向 B「孤峰」：安静。',
    '1️⃣ 午夜霓虹：光斑\n2️⃣ 孤峰：冰面'
  ]) {
    for(const choice of ['孤峰那个最适合，就它了','选《孤峰》','就按 B']) {
      expect(select(choice,reply),reply+' '+choice).toMatchObject({phase:'storyboard',sourceTurnId:'option'});
    }
    for(const wait of ['就这样','选 C','我选未知','孤峰和午夜霓虹都先留着，继续','我想选「孤峰」，等客户点头']) {
      expect(select(wait,reply),reply+' '+wait).toEqual({phase:'concept',hold:true});
    }
  }
  const fixed= '两个方案，A 叫午夜霓虹，B 叫孤峰。';
  expect(select('就选孤峰','两种方向如下。先讲午夜霓虹，再说孤峰。',fixed)?.phase).toBe('storyboard');
  expect(select('就选孤峰','两个方向分别是午夜霓虹和海洋。',fixed)?.hold).toBeTrue();
  expect(select('选孤峰，按 A 写分镜','A：午夜霓虹\nB：孤峰')?.hold).toBeTrue();
});
test('a named direction not offered cannot be inferred from generic acceptance or a quoted approval',()=>{
  const reply='方案 A 晨雾\n方案 B 午后';
  for(const msg of ['选“改成傍晚”','我只是转述“选午后”','客户想知道“午后”预算','我没说选早上，继续','我就选 C','我选“午后”和“晨雾”']) {
    expect(select(msg,reply),msg).toEqual({phase:'concept',hold:true});
  }
});
const fence = text => ['\x60\x60\x60text',text,'\x60\x60\x60'].join('\n');
const prompts = {turnId:'pt',creativeReview:{phase:'prompts'}, reply:fence('云')+'\n'+fence('海')};
const review={phase:'images',sourceTurnId:'pt'};
test('batch consent must match all and only the prompts, and count mismatches never launch a subset',()=>{
  expect(approvedReviewPrompts(review,prompts)).toEqual(['云','海']);
  for(const reply of [fence('海')+'\n\x60\x60\x60text\n云',fence('海')+'\n\x60\x60\x60\n风\n\x60\x60\x60',
    fence('云')+'\n'+fence(''),fence('云')+'\n'+fence('雪').replace('text','python')]){
    expect(approvedReviewPrompts(review,{...prompts,reply})).toBeUndefined();
  }
  expect(creativeReview(input('这三条提示词都确认，开始出图'),[prompts])).toEqual({phase:'prompts',hold:true});
  expect(creativeReview(input('这两条提示词都确认，开始出图'),[prompts])).toMatchObject(review);
});
test('a prompt draft must still match the confirmed shot count',()=>{
  expect(approvedReviewPrompts(review,{...prompts,reviewBinding:{shotCount:3}})).toBeUndefined();
  expect(approvedReviewPrompts(review,{...prompts,reviewBinding:{shotCount:2}})).toEqual(['云','海']);
});
test('delivered frames must still correspond to the accepted prompt, local job and selected output',()=>{
  const review={phase:'video',sourceTurnId:'im'};
  const source={turnId:'im',creativeReview:{phase:'images'},nativeExecution:{kind:'image',nodeIds:['shot1'],prompts:['紫色'] }};
  const node={id:'shot1',type:'image',metadata:{status:'success',prompt:'紫色',resourceId:'r',storageKey:'resource:r',
    nativeCreation:{state:'completed',assistantTurnId:'im',id:'j'}}};
  const receipt=[{nodeId:'shot1',resourceId:'r',jobId:'j'}];
  const read = (meta={})=>approvedImages(review,source,{nodes:[{...node,metadata:{...node.metadata,...meta}}]},receipt);
  expect(read()).toEqual([{nodeId:'shot1',resourceId:'r'}]);
  expect(read({prompt:'已改为黄色'})).toBeUndefined();
  expect(read({resourceId:'r2',storageKey:'resource:r2'})).toBeUndefined();
  expect(read({nativeCreation:{...node.metadata.nativeCreation,id:'j2'}})).toBeUndefined();
});

test('an image stage cannot silently swap its original jobs or relink a storyboard after saving',()=>{
  const source={turnId:'i',creativeReview:{phase:'images'},nativeExecution:{kind:'image',nodeIds:['a'],prompts:['北风']},
    reviewBinding:{boards:[{nodeId:'board',rowIds:['r']}]},nativeReviewModel:{modelId:'approved-route'}};
  const review={phase:'video',sourceTurnId:'i'};
  const frame={id:'a',type:'image',metadata:{prompt:'北风',status:'success',storageKey:'resource:real',
    nativeCreation:{id:'job',state:'completed',assistantTurnId:'i'}}};
  const evidence=[{nodeId:'a',resourceId:'real',jobId:'job'}];
  const board={id:'board',type:'script',metadata:{storyboard:{rows:[{id:'r',imageNodeId:'a'}]}}};
  const canvas={nodes:[frame,board]};
  const read=receipt=>approvedImages(review,source,canvas,receipt);
  expect(read(evidence)).toEqual([{nodeId:'a',resourceId:'real'}]);
  expect(read()).toBeUndefined();
  frame.metadata.storageKey='resource:stale';
  expect(read(evidence)).toBeUndefined();
  frame.metadata.storageKey='resource:real';
  board.metadata.storyboard.rows[0].imageNodeId='substituted';
  expect(read(evidence)).toBeUndefined();
});

test('each batch needs its own matching output receipt and a unique, unchanged slot on the same board',()=>{
  const binding={turnId:'board',shotCount:2,boards:[{nodeId:'s',rowIds:['r1','r2'],hash:'current'}]};
  const promptTurn={...prompts,reviewBinding:binding};
  const batch=n=>({turnId:'i'+n,creativeReview:{phase:'images',sourceTurnId:'pt',shots:[n]},reviewBinding:binding,
    nativeReviewModel:{modelId:'approved'},nativeExecution:{kind:'image',nodeIds:['n'+n],prompts:[n===1?'云':'海']}});
  const receipt=n=>({reviewedOutput:{sourceTurnId:'i'+n,outputs:[{nodeId:'n'+n,resourceId:'res'+n,jobId:'j'+n}]}});
  const rows=[1,2].map(n=>({id:'r'+n,imageNodeId:'n'+n}));
  const frames=[1,2].map(n=>({id:'n'+n,type:'image',metadata:{prompt:n===1?'云':'海',status:'success',
    storageKey:'resource:res'+n,nativeCreation:{id:'j'+n,state:'completed',assistantTurnId:'i'+n}}}));
  const canvas={nodes:[{id:'s',type:'script',metadata:{storyboard:{rows}}},...frames]};
  const first=batch(1), last=batch(2);
  const read=(earlier=first,proof=receipt(1))=>framesForVideo({phase:'video',sourceTurnId:'i2'},last,canvas,
    [promptTurn,earlier,proof,last,receipt(2)]);
  expect(read()).toEqual([{nodeId:'n1',resourceId:'res1'},{nodeId:'n2',resourceId:'res2'}]);
  expect(read(first,{})).toBeUndefined();
  expect(read(first,{...receipt(1),undone:true})).toBeUndefined();
  expect(read({...first,cancelled:true})).toBeUndefined();
  expect(read({...first,creativeReview:{...first.creativeReview,shots:[2]}})).toBeUndefined();
  expect(read({...first,reviewBinding:{...binding,turnId:'different'}})).toBeUndefined();
  frames[0].metadata.nativeCreation.id='swapped';
  expect(read()).toBeUndefined();
  frames[0].metadata.nativeCreation.id='j1';
  rows[0].imageNodeId='n2';
  expect(read()).toBeUndefined();
});
