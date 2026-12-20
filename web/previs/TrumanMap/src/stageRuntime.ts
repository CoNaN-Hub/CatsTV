import {Plane,Raycaster,Vector2,Vector3,type Object3D,type PerspectiveCamera} from "three";
import {applyActing,jointPosition} from "./acting";
import {applyLayer} from "./libraryP1";
import {retime} from "./curveP1";
function timed<T extends {start:number;end:number;curve?:number[]}>(row:T,time:number){
  if(!row.curve||time<=row.start||time>=row.end)return row;
  const length=row.end-row.start,at=(time-row.start)/length;
  const shift=(at-retime(at,row.curve))*length;
  return {...row,start:row.start+shift,end:row.end+shift};
}
import {applyParts} from "./componentsP1";
import {depends,type Stage} from "./stageP1";

export function stageRuntime(){
  // Keep manual transforms made between render ticks. Only roll back a channel
  // when it still carries our last sampled pose.
  let restore:(()=>void)[]=[];
  const dynamic=new Set<string>();
  function reset(){
    for(const undo of restore)undo();
    restore=[];
    dynamic.clear();
  }
  function apply(stage:Stage,time:number,roots:Map<string,Object3D>){
    for(const row of [...stage.parts,...stage.acts])for(const id of depends(row))dynamic.add(id);
    const saved:{node:Object3D;p:Vector3;q:import("three").Quaternion}[]=[];
    for(const id of dynamic)roots.get(id)?.traverse(n=>{
      if(n===roots.get(id)||n.type==="Bone"||n.userData.rigRole||/^(door|wheel)/i.test(n.name))
        saved.push({node:n,p:n.position.clone(),q:n.quaternion.clone()});
    });
    const acts=stage.acts.map(a=>timed(a,time));
    for(const row of acts){
      const actor=roots.get(row.actor);
      if(actor&&row.kind==="library")applyLayer(row,actor,time);
    }
    applyParts(stage.parts.map(p=>timed(p,time)),roots,time);
    applyActing(acts.filter(a=>a.kind!=="library"),roots,time);
    for(const {node,p,q} of saved){
      if(!node.position.equals(p)){
        const final=node.position.clone();restore.push(()=>{if(node.position.equals(final))node.position.copy(p)});
      }
      if(!node.quaternion.equals(q)){
        const final=node.quaternion.clone();restore.push(()=>{if(node.quaternion.equals(final))node.quaternion.copy(q)});
      }
    }
    for(const id of dynamic)roots.get(id)?.updateWorldMatrix(true,true);
  }
  return {reset,apply,dynamic};
}
export function handles(root:Object3D,camera:PerspectiveCamera,canvas:HTMLCanvasElement){
  camera.updateMatrixWorld(true);
  const rect=canvas.getBoundingClientRect();
  const eye=camera.getWorldDirection(new Vector3());
  return ["leftHand","rightHand","leftFoot","rightFoot"].flatMap(kind=>{
    const origin=jointPosition(root,kind);
    if(!origin)return [];
    const pt=origin.clone().project(camera);
    if(Math.abs(pt.z)>1)return [];
    const plane=new Plane().setFromNormalAndCoplanarPoint(eye,origin);
    return [{kind,x:rect.x+(pt.x+1)*rect.width/2,y:rect.y+(1-pt.y)*rect.height/2,point:origin.toArray(),
      project(x:number,y:number,depth=0){
        const ray=new Raycaster();
        ray.setFromCamera(new Vector2((x-rect.x)/rect.width*2-1,1-(y-rect.y)/rect.height*2),camera);
        return ray.ray.intersectPlane(plane,new Vector3())?.addScaledVector(eye,depth).toArray();
      }}];
  });
}
