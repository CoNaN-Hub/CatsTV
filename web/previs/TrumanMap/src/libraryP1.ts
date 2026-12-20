import {MathUtils,Quaternion,Vector3,type Object3D} from "three";
import {createCharacterAnimationClips,getCharacterAnimation} from "./characterAnimations";
import {z} from "zod";
const control=z.number().min(0).max(1);
export const curveSchema=z.tuple([control,control,control,control]).optional();
export const librarySchema=z.strictObject({
 id:z.string().min(1),actor:z.string().min(1),kind:z.literal("library"),
 animation:z.string().refine(id=>!!getCharacterAnimation(id),"动作库中找不到该动作"),
 start:z.number(),end:z.number(),weight:control.optional(),fade:z.number().min(0).max(60).optional(),
 mask:z.enum(["full","upper","lower","left","right"]).optional(),
 cycles:z.number().int().min(1).max(200).optional(),travel:z.number().min(-1000).max(1000).optional(),
 curve:curveSchema, target:z.never().optional(),side:z.never().optional(),prop:z.never().optional()
});
type Layer=z.infer<typeof librarySchema>;
function compile(name:string){
 const clip=createCharacterAnimationClips().find(c=>c.name===name)!;
 return {duration:clip.duration,tracks:clip.tracks.map(t=>{
   const [bone,channel]=t.name.split(".");
   return {bone:bone!,channel,sampler:t.InterpolantFactoryMethodLinear()};
 })};
}
const library=new Map<string,ReturnType<typeof compile>>();
export function applyLayer(a:Layer,root:Object3D,time:number){
 if(time<a.start)return;
 const ratio=MathUtils.clamp((time-a.start)/(a.end-a.start),0,1);
 // The supplied library is in-place. Apply the authored local stride on the root,
 // keeping the final displacement after the clip, independent of clip blending.
 if(a.travel)root.translateZ(a.travel*ratio);
 if(time>a.end)return;
 const fade=Math.min(a.fade??.16,(a.end-a.start)/2);
 const blend=(a.weight??1)*(fade?MathUtils.smoothstep(Math.min(time-a.start,a.end-time),0,fade):1);
 const clip=library.get(a.animation)??compile(a.animation);
 library.set(a.animation,clip);
 const at=clip.duration*(ratio===1?1:(ratio*(a.cycles??1))%1);
 for(const {bone,channel,sampler} of clip.tracks){
   const lower=/hips|Thigh|Shin|Foot|Toe/.test(bone);
   if(a.mask==="upper"&&lower||a.mask==="lower"&&!lower)continue;
   if((a.mask==="right"||a.mask==="left")&&(!bone.startsWith(a.mask)||lower))continue;
   const node=root.getObjectByName(bone);
   if(!node)continue;
   const values=sampler.evaluate(at);
   if(channel==="position")node.position.lerp(new Vector3().fromArray(values),blend);
   if(channel==="quaternion")node.quaternion.slerp(new Quaternion().fromArray(values),blend);
 }
 root.updateWorldMatrix(true,true);
}
