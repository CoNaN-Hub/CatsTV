import {z} from "zod";
import {stageSchema,stageEnd} from "./stageP1";
import {stageAct as actSchema,stagePart as partSchema} from "./stageP1";
import type {SceneDocument} from "./sceneDocument";
import type {shots} from "./stageReview";
export const shotOptions=z.strictObject({ids:z.array(z.string().min(1)).min(1),camera:z.string().optional(),index:z.number().int().nonnegative().default(0),follow:z.boolean().default(false)});
const change=z.strictObject({acts:z.array(actSchema).optional(),parts:z.array(partSchema).optional(),remove:z.array(z.string()).optional(),cinema:z.boolean().optional()});
export function updateStage(doc:SceneDocument,args:unknown,origin:number){
  const edit=change.parse(args);
  const touched=[...(edit.acts??[]),...(edit.parts??[])].map(r=>r.id).concat(edit.remove??[]);
  if(new Set(touched).size!==touched.length)throw Error("同一步重复修改片段");
  const stage=stageSchema.parse(doc.stage??{});
  const remove=new Set(edit.remove);
  const ids=new Set(doc.objects.map(o=>o.id));
  const existing=new Set([...stage.acts,...stage.parts].map(r=>r.id));
  for(const id of remove)if(!existing.has(id))throw Error("找不到表演 "+id);
  for(const r of edit.parts??[]){
    if(["grip","board","seat","platform"].includes(r.kind)&&(!r.target||r.actor===r.target))throw Error("请选择另一件交互资产");
  }
  for(const row of [...(edit.acts??[]),...(edit.parts??[])]){
    if(!ids.has(row.actor))throw Error("请选择主角或构件");
  }
  function merge<T extends {id:string}>(all:T[],incoming:T[]=[]){
    const map=new Map(all.filter(r=>!remove.has(r.id)).map(r=>[r.id,r]));
    for(const row of incoming)map.set(row.id,row);
    return [...map.values()];
  }
  const next=stageSchema.parse({...stage,acts:merge(stage.acts,edit.acts),parts:merge(stage.parts,edit.parts),cinema:edit.cinema??stage.cinema});
  if(stageEnd(next))next.origin=stageEnd(stage)?stage.origin??origin:origin;else delete next.origin;
  return next;
}
export function makeShot(options:z.infer<typeof shotOptions>,choices:(ReturnType<typeof shots>[number]&{point?:{x:number;y:number;z:number}})[],duration:number){
  const pick=choices[options.index];
  if(!pick)throw Error("没有合适的机位，请检查主体或换一个角度");
  const frame=pick.frame;
  const track=options.follow?{mode:"follow" as const,objectId:options.ids[0]!,point:pick.point,smooth:.35,stabilize:.65}:undefined;
  return {id:crypto.randomUUID(),name:(track?"跟拍":"构图")+" · "+(options.index+1),frame,track,
    shots:[{id:crypto.randomUUID(),start:0,end:Math.max(.2,duration),frame}]};
}
