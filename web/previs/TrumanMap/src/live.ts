import { nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import { z } from "zod";
import { editorEvents } from "./editorEvents";
import { applyPatch, checkLocks } from "./livePatch";
import type { SceneDocument } from "./sceneDocument";
import {makeShot,shotOptions,updateStage} from "./stageCommands";
import { connectRelay } from "./liveRelay";

const native = ["editorState","editorFindAssets","editorSelect","editorPanel","editorObjects","editorAddAssets",
  "editorSetTemplate","editorWorld","editorCameras","editorPerformance","editorAutoCoverage","editorPlayback","editorHistory"] as const;
type EventName = typeof native[number];
const read = new Set(["suggestShots","joints","inspect","editorState","editorFindAssets","capture","quality","geometry","capabilities"]);
export type LiveRequest = { op:string; args?:unknown; label?:string; baseRevision?:number; operationId?:string; session?:string };
type Event = {session:string; revision:number; type:string; label:string; operationId?:string};
const copy = <T>(value:T):T => value===undefined?value:JSON.parse(JSON.stringify(value));
const frame = () => new Promise<void>((resolve,reject)=>{
  const timeout=window.setTimeout(()=>{cancelAnimationFrame(id);reject(new Error("画布没有绘制，请回到前台并重新检查当前版本"))},5000);
  const id=requestAnimationFrame(()=>{clearTimeout(timeout);resolve()});
});
const selection=z.strictObject({ids:z.array(z.string()).optional(),camera:z.string().optional()});
type Context={
  clock:()=>NonNullable<SceneDocument["time"]>;
  origin:()=>number;
  duration:()=>number;
  joints:(id:string)=>unknown;
  suggestions:(ids:string[],camera?:string)=>ReturnType<typeof import("./stageReview").shots>;
  frames:(count:number,camera:string|undefined,check:()=>void)=>Promise<unknown>;
  review:(args:unknown,check:()=>void,progress:(s:string)=>void)=>Promise<unknown>;
  current:()=>SceneDocument;
  authored:()=>SceneDocument;
  ready:()=>Promise<void>;
  busy:()=>boolean;
  commit:(value:SceneDocument)=>Promise<void>;
  settle:()=>void;
  render:()=>void;
  seconds:()=>number;
  capture:(options:{camera?:string; width?:number})=>Promise<unknown>;
  report:(ids?:string[],camera?:string,quality?:boolean)=>unknown;
  event:(name:EventName,args:never)=>Promise<unknown>;
};
export function useLive(ctx:Context){
  const session=crypto.randomUUID();
  const revision=ref(0), taken=ref(false), label=ref(""), connected=ref(false), joining=ref(false);
  const locks=shallowRef(new Set<string>());
  const receipts=new Map<string,{key:string;promise:Promise<unknown>}>();
  const subscribers=new Set<(event:Event)=>void>();
  let pending=Promise.resolve(), cancelled=0, closed=false, applying=false, disconnect:(()=>void)|undefined;
  function emit(type:string,info:string,operationId?:string) {
    const event={session,revision:revision.value,type,label:info,operationId};
    for(const fn of subscribers) {try {fn({...event})}catch(e){console.error(e)}}
  }
  watch(ctx.current,()=>{revision.value++;emit("change",applying?"Agent 编辑":"场景更新")},{flush:"sync"});
  function guard(next:SceneDocument){
    if(applying) {
      if(taken.value || closed) throw new Error("已停止 Agent 操作");
      checkLocks(ctx.current(),next,locks.value);
    }
  }
  function toggle(id:string){
    const next=new Set(locks.value);
    if(next.has(id)) next.delete(id); else next.add(id);
    locks.value=next;
    emit("locks","锁定状态更新");
  }
  function takeover(){
    taken.value=!taken.value;
    cancelled++;
    label.value=taken.value?"已接管，后续编辑已停止":"可继续编辑";
    emit("control",label.value);
  }
  async function execute(request:LiveRequest,epoch:number){
    const {op,args={},baseRevision,operationId}=request;
    const write=!read.has(op);
    const validate=()=>{
      if(closed || (request.session && request.session!==session)) throw new Error("白模工程已切换");
      if(write && (taken.value || epoch!==cancelled)) throw new Error("用户已接管");
      if(write && document.hidden) throw new Error("请将白模画布切回前台");
    };
    validate();
    await nextTick();
    await ctx.ready();
    validate();
    if(baseRevision!==undefined && baseRevision!==revision.value) throw new Error("场景已更新，请重新读取版本 "+revision.value);
    if(ctx.busy() && op!=="capabilities") throw new Error("请先结束当前编辑或导出");
    const sampledAt=ctx.seconds();
    const sampledRevision=revision.value;
    const title=request.label?.slice(0,80) || (native.includes(op as EventName)?editorEvents[op as EventName].description.split(/[：，。；（]/)[0]:op);
    if(write) {label.value=title;emit("start",title,operationId)}
    let result:unknown;
    applying=write;
    try{
      if(op==="capabilities") result={version:2,engine:"TrumanMap P1",stage:{units:"seconds, metres",assets:["p1Car","p1Door","p1Platform","p1Room","p1Book","p1Chair"],acts:["library","wave","nod","talk","turnBack","bow","sad","look","hold","pick","place","pass","hug","lead","support","shake","leftHand","rightHand","leftFoot","rightFoot"],parts:["wheel","door","steer","lift","board","seat","exit","platform","grip"]},operations:["stage","joints","frames","suggestShots","autoShot","review","apply","inspect","capture","geometry","quality","capabilities",...native],
        locks:[...locks.value],taken:taken.value,events:Object.fromEntries(native.map(n=>[n,editorEvents[n].description]))};
      else if(op==="inspect") result=ctx.authored();
      else if(op==="joints") result=ctx.joints(z.object({actor:z.string()}).parse(args).actor);
      else if(op==="frames"){
        const opt=z.strictObject({camera:z.string().optional(),count:z.number().int().min(1).max(16).default(6)}).parse(args);
        result=await ctx.frames(opt.count,opt.camera,validate);
      }else if(op==="review"){
        result=await ctx.review(args,validate,s=>{label.value=s;emit("progress",s)});
        label.value="审片完成";
      }else if(op==="suggestShots"||op==="autoShot"){
        const opt=shotOptions.parse(args);
        const choices=ctx.suggestions(opt.ids,opt.camera);
        if(op==="suggestShots")result=choices;
        else {
          const camera=makeShot(opt,choices,ctx.duration());
          const next=applyPatch(ctx.current(),{cameras:[camera]});
          guard(next);await ctx.commit(next);result=camera;
        }
      }else if(op==="stage"){
        const stage=updateStage(ctx.current(),args,ctx.origin());
        const first=stage.origin!==undefined && ctx.current().stage?.origin===undefined && !ctx.current().life?.tracks?.length && !ctx.current().cameras?.length;
        const next=applyPatch(ctx.current(),{fields:first?{stage,time:{...ctx.clock(),paused:true}}:{stage}});
        guard(next);await ctx.commit(next);result=stage;
      }else if(op==="apply"){
        const patches=Array.isArray(args)?args:[args];
        if(!patches.length || patches.length>100) throw new Error("一次事务允许 1 至 100 项修改");
        let next=ctx.current();
        for(const patch of patches) next=applyPatch(next,patch);
        guard(next);
        await ctx.commit(next);
        result={applied:patches.length};
      }else if(op==="capture"){
        result=await ctx.capture(z.strictObject({camera:z.string().optional(),width:z.number().int().min(320).max(1920).optional()}).parse(args));
      }else if(op==="geometry" || op==="quality"){
        const {ids,camera}=selection.parse(args);
        result=ctx.report(ids,camera,op==="quality");
      }else if(native.includes(op as EventName)){
        const name=op as EventName;
        if(locks.value.size && name==="editorHistory") throw new Error("请先解除锁定或手动撤销");
        result=await ctx.event(name,editorEvents[name].parameters.parse(args) as never);
      }else throw new Error("不支持的白模操作 "+op);
    }finally{applying=false}
    await nextTick();
    await ctx.ready();
    validate();
    if(write){
      if(["apply","editorAddAssets","editorSetTemplate","editorObjects"].includes(op)){
        ctx.settle();
        await nextTick();
        await ctx.ready();
        validate();
      }
      ctx.render();
      await frame();
      await frame();
      validate();
      // Give each edit a visible frame even when the caller queues steps.
      if(op!=="editorPlayback") await new Promise(resolve=>setTimeout(resolve,200));
      validate();
      ctx.render();
    }
    if(!write && sampledRevision!==revision.value) throw new Error("读取期间现场已改变，请重新读取");
    const receipt={session,operationId,revision:revision.value,renderedRevision:revision.value,time:write?ctx.seconds():sampledAt,result:copy(result)};
    emit(write?"rendered":"read",title,operationId);
    return receipt;
  }
  function run(input:LiveRequest){
    const request=copy(input);
    if(!request || typeof request.op!=="string")return Promise.reject(new Error("缺少操作名"));
    const id=request.operationId??crypto.randomUUID(), key=JSON.stringify(request);
    const prior=receipts.get(id);
    if(prior) return prior.key===key ? prior.promise : Promise.reject(new Error("操作编号已用于其他内容"));
    const epoch=cancelled;
    const promise=pending.then(()=>execute({...request,operationId:id},epoch));
    pending=promise.then(()=>{},error=>{
      if(!closed){label.value=String(error instanceof Error?error.message:error).slice(0,100);emit("error",label.value,id)}
    });
    if(request.operationId && !read.has(request.op)){
      receipts.set(id,{key,promise});
      if(receipts.size>100) receipts.delete(receipts.keys().next().value!);
    }
    return promise;
  }
  const nameOf=(id:string)=>ctx.current().objects.find(o=>o.id===id)?.name ?? ctx.current().cameras?.find(c=>c.id===id)?.name ?? id;
  const api={run,session,subscribe(fn:(event:Event)=>void){subscribers.add(fn);return ()=>subscribers.delete(fn)}};
  function link(){
    if(disconnect){disconnect();disconnect=undefined;connected.value=joining.value=false;cancelled++;return}
    joining.value=true;
    disconnect=connectRelay(session,run,(on,message)=>{
      connected.value=on;joining.value=false;
      if(message){label.value=message;disconnect=undefined}
    });
  }
  onMounted(()=>{
    Object.assign(window,{trumanLive:api});
    if(location.origin==="http://127.0.0.1:5209" && location.search==="?rehearsal") link();
  });
  onBeforeUnmount(()=>{
    closed=true;disconnect?.();subscribers.clear();receipts.clear();
    if(Reflect.get(window,"trumanLive")===api) Reflect.deleteProperty(window,"trumanLive");
  });
  return {api,nameOf,guard,revision,label,taken,takeover,locks,toggle,link,connected,joining};
}
