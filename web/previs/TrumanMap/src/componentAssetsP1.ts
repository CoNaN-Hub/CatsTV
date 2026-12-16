import { Group } from "three";
import type { SceneAsset } from "./sceneDocument";
import type { ModelDefinition, RigEntry } from "./modelGeometry";

type Piece = ModelDefinition["parts"][number];
const body = "#dce3e6", trim = "#425462", rubber = "#27323b", glass = "#83b5cc";
function box(name: string, x: number, y: number, z: number, w: number, h: number, d: number, color = body): Piece {
  return { name, position: { x,y,z }, scale: { x:w,y:h,z:d }, rotation: { x:0,y:0,z:0 }, shape:"box", color,
    ...(color === glass ? { opacity: 0.24, roughness: 0.12 } : {}) };
}

const car = [
  box("floor",0,.24,0,1.88,.12,4.2,trim), box("hood",0,.61,1.48,1.88,.62,1.24),
  box("trunk",0,.61,-1.58,1.88,.62,1.04), box("roof",0,1.67,-.1,1.88,.08,2),
  box("windshield",0,1.275,.87,1.8,.71,.03,glass), box("rearGlass",0,1.275,-1.07,1.8,.71,.03,glass),
  box("dashboard",0,.88,.76,1.76,.17,.2,trim),
  { ...box("steering",.44,1.01,.36,.4,.4,.14,rubber), shape:"torus" as const },
];
car.push(box("steeringSpoke",.44,1.01,.36,.32,.03,.04,trim),
  box("steeringStem",.44,.93,.36,.03,.16,.04,trim));
const platform = [box("deck",0,.1,0,2.6,.2,2.2,trim), box("rail",0,1.2,.98,2.5,.06,.06)];
const door = [box("lintel",0,2.25,0,2.4,.1,.16), box("door0_panel",0,.45,0,1.18,.9,.07),
  box("door0_glass",0,1.53,0,1.1,1.26,.03,glass), box("door0_top",0,2.17,0,1.18,.04,.07,trim),
  box("door0_handle",.46,1.03,.07,.18,.04,.06,trim)];
for (const s of [1,-1]) {
  const prefix = s === 1 ? "door0_" : "door1_";
  car.push(box(prefix+"panel",s*.91,.61,.1,.06,.62,1.46),
    box(prefix+"glass",s*.91,1.27,.1,.03,.7,1.42,glass),
    box(prefix+"handle",s*.965,.82,-.42,.05,.045,.19,trim),
    box(prefix+"frame",s*.91,1.27,-.61,.06,.72,.05,trim),
    box("quarter",s*.91,.61,-.86,.06,.62,.44), box("quarterGlass",s*.91,1.27,-.86,.03,.7,.42,glass),
    box("seatPad",s*.44,.49,-.06,.58,.14,.52,trim), box("backrest",s*.44,.87,-.36,.58,.84,.12,trim),
    box("headrest",s*.44,1.36,-.36,.34,.22,.14,trim), box("lamp",s*.62,.75,2.1,.42,.12,.03,"#ffefbc"));
  for (const t of [1,-1]) {
    const wheel = "wheel"+s+"_"+t+"_";
    car.push(box("pillar",s*.91,1.27,t*.96-.1,.06,.72,.06),
      { ...box(wheel+"tire",s*.95,.34,t*1.45,.68,.22,.68,rubber), shape:"cylinder", rotation:{x:0,y:0,z:90} },
      box(wheel+"spoke",s*1.065,.34,t*1.45,.025,.48,.07,body));
  }
  platform.push(box("post",s*1.2,.7,.98,.06,1,.06));
  door.push(box("wall",s*.9,1.1,0,.6,2.2,.14), box("door0_edge",s*.57,1.53,0,.05,1.28,.07,trim));
}

// Front is +Z. The stairwell stays clear of the upper slab up to the landing.
const room = [
  box("ground",0,.08,0,8,.16,7),
  box("upper",.8,3.08,0,6.4,.16,7),
  box("landing",-3.2,3.08,-2.65,1.6,.16,1.7),
  box("back",0,3.16,-3.43,8,6,.14),
  box("left",-3.93,3.16,0,.14,6,7),
  box("right",3.93,3.16,0,.14,6,7),
  box("header",0,4.26,3.43,8,3.8,.14),
  box("door0_panel",0,1.25,3.43,1.38,2.18,.07,trim),
  box("door0_handle",.54,1.2,3.5,.18,.045,.08,"#c39552"),
];
for (const s of [-1,1]) {
  room.push(box("jamb",s*1.05,1.26,3.43,.7,2.2,.14),
    box("outer",s*3.6,1.26,3.43,.8,2.2,.14),
    box("sill",s*2.3,.61,3.43,1.8,.9,.14),
    box("window",s*2.3,1.71,3.43,1.8,1.3,.025,glass));
}
for (let i=0;i<16;i++) {
  const h=(i+1)*3/16;
  room.push(box("step"+(i+1),-3.15,.16+h/2,2.85-i*.3,1.42,h,.3, i%2 ? body : "#cad2d7"));
}
const chair = [box("cushion",0,.42,0,.52,.08,.52,trim),box("backrest",0,.7,-.235,.52,.54,.05)];
for (const x of [-.21,.21]) for (const z of [-.21,.21]) chair.push(box("leg",x,.19,z,.045,.38,.045));
const book = [box("pages",0,.014,0,.16,.022,.235,"#fff3d9"),box("spine",-.081,.014,0,.008,.028,.24,trim),
  box("cover",0,.0265,0,.165,.003,.24,trim),box("backCover",0,.0015,0,.165,.003,.24,trim),
  box("title",0,.0285,.04,.1,.001,.026,"#e4bc79")];

function asset(id:string, name:string, parts:Piece[], itemType:SceneAsset["itemType"]):SceneAsset {
  return { id,name,kind:"model",category:"道具",theme:"现代",itemType,normalize:false, tags:["P1","交互",id],
    model:{ name:id, parts } };
}
export const componentAssets = [
  {...asset("p1Room","交互双层房间",room,"建筑"),category:"建筑" as const},
  asset("p1Chair","交互座椅",chair,"家具"),asset("p1Book","交互书本",book,"器物"),
  asset("p1Car","交互双座汽车",car,"交通"), asset("p1Door","交互玻璃门",door,"构件"),
  asset("p1Platform","交互升降平台",platform,"设施"),
];

// Coordinates and member indices refer to the original flat model, before viewport centering.
export function componentRig(model:ModelDefinition):RigEntry[] {
  if (model.rig) return model.rig;
  const rig:RigEntry[] = [];
  function add(role:RigEntry["role"],name:string,pivot:RigEntry["pivot"],axis:RigEntry["axis"]="y",prefix?:string,parent?:string) {
    const members = prefix ? model.parts.flatMap((part,i)=>part.name.startsWith(prefix)?[i]:[]) : [];
    if (!prefix || members.length) rig.push({role,name,pivot,axis,members,...(parent?{parent}:{})});
  }
  if (model.name==="p1Car") {
    add("steering","steeringWheel",[.44,1.01,.36],"z","steering");
    for (const s of [1,-1]) {
      const i = s === 1 ? 0 : 1;
      add("door","door"+i,[s*.91,0,.83],s===1?"-y":"y","door"+i+"_");
      add("seat","seat"+i,[s*.44,.56,-.06]);
      add("grip","grip"+i,[.44+s*.16,1.01,.36],"y",undefined,"steeringWheel");
      for (const t of [1,-1]) {
        const key = "wheel"+s+"_"+t;
        add(t===1?"frontWheel":"wheel",key,[s*.95,.34,t*1.45],"x",key+"_");
      }
    }
  } else if (model.name==="p1Door" || model.name==="p1Room") {
    add("door","door0",model.name==="p1Room"?[-.69,.16,3.43]:[-.59,0,0],"y","door0_");
  } else if (model.name==="p1Platform") {
    add("platform","platform",[0,.2,0]);
    add("grip","grip0",[.26,1.2,.98]);
    add("grip","grip1",[-.26,1.2,.98]);
  } else if (model.name==="p1Chair") add("seat","seat0",[0,.46,0]);
  else if (model.name==="p1Book") {
    add("grip","grip0",[.07,.014,0]);
    add("grip","grip1",[-.07,.014,0]);
  }
  return rig;
}

export function rigComponent(model:Group,rig:RigEntry[]) {
  const parts = [...model.children], joints = new Map<string,Group>();
  for (const entry of rig) {
    const joint = new Group();
    joint.name = entry.name;
    joint.userData.rigRole = entry.role;
    joint.userData.rigAxis = entry.axis;
    joint.position.fromArray(entry.pivot);
    for (const i of entry.members) {
      const part = parts[i]!;
      part.position.sub(joint.position);
      joint.add(part);
    }
    joints.set(entry.name,joint);
    model.add(joint);
  }
  for (const entry of rig) if (entry.parent) {
    const joint = joints.get(entry.name)!, parent = joints.get(entry.parent);
    if (parent) {
      joint.position.sub(parent.position);
      parent.add(joint);
    }
  }
  model.updateMatrixWorld(true);
}
