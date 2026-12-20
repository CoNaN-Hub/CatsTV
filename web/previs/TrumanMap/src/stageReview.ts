import {jointPosition} from "./acting";
import {diagnose,recommend,type AxisState,type Issue} from "./coverageP1";
import {getFilmFrameHeight} from "./cameraDocument";
import {z} from "zod";
import type {PerspectiveCamera,Object3D} from "three";
import type {SceneDocument} from "./sceneDocument";

const options=z.strictObject({ids:z.array(z.string()).optional(),camera:z.string().optional(),
  start:z.number().nonnegative().optional(),end:z.number().nonnegative().optional(),fps:z.number().int().min(1).max(60).default(24)});
export type Sample={roots:Map<string,Object3D>,lens:PerspectiveCamera};
const vec=([x=0,y=0,z=0]:number[])=>({x,y,z});
export function shots({roots,lens}:Sample,ids:string[]){
  return recommend(roots,lens,ids).map(s=>({...s,frame:{position:vec(s.position),target:vec(s.target),
    focalLength:Math.min(200,Math.max(12,getFilmFrameHeight(lens.aspect)/(2*Math.tan(s.fov*Math.PI/360))))}}));
}
export async function reviewStage(doc:SceneDocument,duration:number,args:unknown,sample:(t:number,camera?:string)=>Sample,check:()=>void,progress:(p:string)=>void){
  const {ids,camera,fps,start=0,end=duration}=options.parse(args);
  if(end<start||end>duration+.001)throw Error("超出成片时长");
  const count=Math.ceil((end-start)*fps-1e-6)+1;
  const names=new Map(doc.objects.map(o=>[o.id,o.name]));
  const axis:AxisState={};
  type Span=Issue & {start:number;end:number;frames:number;expected:boolean};
  const spans:Span[]=[],active=new Map<string,Span>();
  let last=performance.now(),truncated=false;
  for(let i=0;i<count;i++){
    check();
    const t=Math.min(end,start+i/fps);
    const {roots,lens}=sample(t,camera);
    const selected=ids?.length?ids:[...roots.keys()];
    const seen=new Set<string>();
    const issues=diagnose(roots,lens,selected,axis);
    for(const a of doc.stage?.acts??[]){
      if(t<a.start+(a.fade??0)||t>a.end-(a.fade??0)||!a.target||(!selected.includes(a.actor)&&!selected.includes(a.target)))continue;
      if(!["shake","lead","pass"].includes(a.kind))continue;
      if(a.kind==="pass" && Math.abs((t-a.start)/(a.end-a.start)-.5)>.05)continue;
      const l=roots.get(a.actor),r=roots.get(a.target),side=a.side??"right";
      const p=l&&jointPosition(l,side+"Hand"),q=r&&jointPosition(r,(a.kind==="shake"?side:side==="left"?"right":"left")+"Hand");
      if(!p||!q||p.distanceTo(q)>.12)issues.push({kind:"miss",id:a.actor,otherId:a.target,part:"手部",message:a.actor+" 与 "+a.target+" 双手未接触，请调整站位"});
    }
    for(const issue of issues){
      for(const id of [issue.id,issue.otherId])if(id)issue.message=issue.message.replaceAll(id,()=>names.get(id)??id);
      const expected=issue.kind==="contact" && [...(doc.stage?.acts??[]),...(doc.stage?.parts??[])].some(a=>
        t>=a.start&&t<=a.end&&[a.actor,a.target,"prop" in a?a.prop:undefined].filter(Boolean).includes(issue.id)&&
        !!issue.otherId&&[a.actor,a.target,"prop" in a?a.prop:undefined].includes(issue.otherId));
      const key=JSON.stringify([issue.kind,issue.id,issue.otherId,issue.part,expected]);
      if(seen.has(key))continue;
      seen.add(key);
      const prev=active.get(key);
      if(prev){prev.end=t;prev.frames++}
      else if(spans.length<5000){const row={...issue,start:t,end:t,frames:1,expected};active.set(key,row);spans.push(row)}
      else truncated=true;
    }
    for(const key of active.keys())if(!seen.has(key))active.delete(key);
    if(performance.now()-last>70){
      progress("审片 "+(i+1)+" / "+count);
      await new Promise(r=>setTimeout(r,0));
      last=performance.now();
    }
  }
  return {frames:count,fps,start,end,spans,truncated};
}
