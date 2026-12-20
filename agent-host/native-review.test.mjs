import { test, expect } from 'bun:test';
import { createHash } from 'node:crypto';
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai/utils/event-stream';
import { bindNativeReview, createNativeReview, nativeReviewBody, streamNativeReview } from './native-review.mjs';
import { publicDurableTurn } from './durable-turn-projection.mjs';

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aV0AAAAASUVORK5CYII=';
const version = createHash('sha256').update(Buffer.from(png,'base64')).digest('hex');
const model = { id:'artist',input:['text','image'],provider:'canvas',api:'openai-completions' };
const route = { localRuntime:'codex',api:model.api,modelId:model.id };
const make = (overrides={},ops=async()=>{}) => createNativeReview({...route,...overrides},ops,'https://fake.invalid/v1?key=something');
const host = make();
const source = { turnId:'previous',agentMode:'super',permissionMode:'canvas',status:'done',
  userText:'生成一张 16:9 的海报',nativeMedia:{image:{size:'16:9'}},nativeReviewModel:host.ref,
  nativeExecution:{kind:'image',nodeIds:['node-a'],prompts:['紫色小猫']} };
const output = {nodeId:'node-a',resourceId:'resource-1',jobId:'job',version,width:1920,height:1080};
const input = {continuationId:'continuation',canvasId:'board',sourceTurnId:'previous',turnId:'latest',
  selectedNodeIds:['node-a'],nativeReview:{...nativeReviewBody('previous',source).nativeReview,canvasId:'board',outputs:[output]}};
const bind = (request=input,original=source) => bindNativeReview(request,original,'board','read-only');
function evidence() {
  const identity = {canvasId:'board',nodeId:'node-a',resourceId:'resource-1',version};
  return {result:{source:identity,image:{view:'preview',width:960,height:540,originalWidth:1920,originalHeight:1080},
    content:[{source:identity,type:'image',mimeType:'image/png',sha256:version,data:png}]}};
}
function run(runtime, adapter=()=>{throw Error('unexpected provider call')}, payload=bind(), overrides={}) {
  return streamNativeReview({model, runtime, review:payload, turnId:'latest', authorize:async()=>{}, invoke:adapter,...overrides}).result();
}
const response = (content=[{type:'text',text:'预览里有一只小猫。'}])=>{
  const stream = createAssistantMessageEventStream();
  stream.push({type:'done',reason:'stop',message:{content,stopReason:'stop'}});
  return stream;
};

test('only successful original native image receipts register a bounded review, never a synthetic or public field',()=>{
  expect(host.ref.modelId).toBe('artist');
  expect(JSON.stringify(host.ref)).not.toContain('something');
  expect(publicDurableTurn({...source,nativeReview:input.nativeReview})).not.toHaveProperty('nativeReviewModel');
  expect(publicDurableTurn({...source,nativeReview:input.nativeReview})).not.toHaveProperty('nativeReview');
  expect(nativeReviewBody(source.turnId,source)).toEqual({nativeReview:{modelRef:host.ref,nodeIds:['node-a'],prompts:['紫色小猫']}});
  for(const patch of [{turnId:'not-source'},{status:'stopped'},{cancelled:true},{error:'no'},{permissionMode:'read-only'},
    {nativeExecution:{...source.nativeExecution,kind:'video'}},{nativeReviewModel:undefined},{continuationId:'again'}])
    expect(nativeReviewBody('previous',{...source,...patch})).toEqual({});
});
test('trusted review must match the local record, prompt order and read-only authority',()=>{
  expect(bind().outputs).toEqual([output]);
  expect(bindNativeReview(input,source,'board','canvas')).toBeUndefined();
  for(const patch of [{canvasId:'other'},{nodeIds:['node-b']},{prompts:['替换后的内容']},{outputs:[{...output,version:'bad'}]},
    {modelRef:{...host.ref,provider:'switched'}},{outputs:[{...output,nodeId:'other'}]}])
    expect(bind({...input,nativeReview:{...input.nativeReview,...patch}})).toBeUndefined();
  expect(bind({...input,continuationId:''})).toBeUndefined();
  expect(bind({...input,sourceTurnId:'other'})).toBeUndefined();
  expect(bind(input,{...source,undone:true})).toBeUndefined();
});
test('the provider receives only grounded local images, original brief and prompt, with valid technical data',async()=>{
  const calls=[];
  const runtime=make({},async(...args)=>{calls.push(args);return evidence();});
  const requests=[];
  const result=await run(runtime,ctx=>{requests.push(ctx);return response();});
  expect(calls.length).toBe(1);
  expect(calls[0]).toEqual(['POST','/ops/media.overview',{params:{canvasId:'board',nodeId:'node-a',resourceId:'resource-1',expectedVersion:version}},undefined,'latest']);
  expect(requests.length).toBe(1);
  expect(requests[0].tools || []).toEqual([]);
  expect(requests[0].messages.map(m=>m.role)).toEqual(['system','user']);
  expect(requests[0].messages[0].content).toContain('复核本轮已保存的图片');
  expect(requests[0].messages[0].toolsAdded || []).toEqual([]);
  const parts=requests[0].messages[1].content;
  expect(parts.filter(p=>p.type==='image')).toEqual([{type:'image',mimeType:'image/png',data:png}]);
  expect(JSON.stringify(parts)).toContain(source.userText);
  expect(JSON.stringify(parts)).toContain('紫色小猫');
  expect(result.content[0].text).toContain('1920');
  expect(result.content[0].text).toContain('预览里有一只小猫');
  expect(JSON.stringify(result)).not.toContain(png);
});
test('no calls on switched routes, text-only channels, changed or missing evidence. Report verified sizes separately',async()=>{
  let calls=0;
  const fail=async()=>{calls++;return evidence();};
  for(const runtime of [make({localRuntime:'antigravity'},fail),make({modelId:'other'},fail),createNativeReview(route,fail,'https://other.invalid/')]){
    const res=await run(runtime,fail);
    expect(res.content[0].text).toContain('画面未核实');
  }
  expect(calls).toBe(0);
  for(const mutate of [r=>r.source.version='later',r=>r.content[0].sha256='wrong',r=>r.content[0].source.nodeId='other',
    r=>r.image.originalWidth=7,r=>r.content=[],()=>{throw Error('no access');}]) {
    const data=await run(make({},async()=>{const item=structuredClone(evidence());mutate(item.result);return item;}),fail);
    expect(data.content[0].text).toContain('画面未核实');
  }
  expect(calls).toBe(0);
  const square=bind({...input,nativeReview:{...input.nativeReview,outputs:[{...output,height:1920}]}});
  const mismatch = await run(make({localRuntime:'antigravity'}),fail,square);
  expect(mismatch.content[0].text).toContain('比例不符');
});
test('approval cannot be smuggled via review, cancellation and tool requests cannot bubble into the next task',async()=>{
  const runtime=make({},async()=>evidence());
  const denied=await run(runtime,()=>response([{type:'text',text:'已重新生成'},{type:'toolCall',name:'bad'}]));
  expect(denied.content).toHaveLength(1);
  expect(denied.content[0].text).toContain('画面未核实');
  expect(denied.content[0].text).not.toContain('重新生成');
  const aborted=await run(runtime,()=>response(),bind(),{authorize:async()=>{throw Error('cancelled');}});
  expect(['aborted','error']).toContain(aborted.stopReason);
});
