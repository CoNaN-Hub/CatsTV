import { MathUtils, Object3D, Quaternion, Vector3 } from "three";
import { z } from "zod";

export const partSchema = z.object({
  id: z.string().min(1), actor: z.string().min(1),
  kind: z.enum(["door","wheel","seat","board","exit","grip","platform","lift","steer"]),
  start: z.number(), end: z.number(), target: z.string().optional(),
  joint: z.string().optional(), point: z.array(z.number()).length(3).optional(), value: z.number().optional(),
}).refine(row => row.end >= row.start, "end 必须大于或等于 start");
export type Part = Omit<z.infer<typeof partSchema>, "kind"> & { kind: string };

function progress(row:Part, time:number) {
  return row.end === row.start ? 1 : MathUtils.clamp((time-row.start)/(row.end-row.start),0,1);
}
function localPosition(actor:Object3D, world:Vector3) {
  return actor.parent ? actor.parent.worldToLocal(world) : world;
}
function rigNodes(root:Object3D,role:string) {
  const nodes:Object3D[]=[];
  root.traverse(node=>{if(node.userData.rigRole===role) nodes.push(node)});
  return nodes;
}
function rotate(node:Object3D,degrees:number,fallback:string) {
  const axis:string=node.userData.rigAxis ?? fallback;
  const angle=MathUtils.degToRad(degrees)*(axis.startsWith("-")?-1:1);
  if(axis.endsWith("x")) node.rotateX(angle);
  else if(axis.endsWith("z")) node.rotateZ(angle);
  else node.rotateY(angle);
}
function anchor(target:Object3D,row:Part,key:string) {
  if (row.point) return target.localToWorld(new Vector3().fromArray(row.point));
  const nodes=rigNodes(target,key);
  const index = Math.max(0,Math.trunc(row.value ?? 0));
  const named = row.joint && nodes.find(node=>node.name===row.joint);
  if (nodes.length) return (named || nodes[index] || nodes[0]!).getWorldPosition(new Vector3());
  return (target.getObjectByName(key+index) ?? target.getObjectByName(key) ?? target).getWorldPosition(new Vector3());
}

// A seat anchor marks the cushion surface. Keep the actor's origin at foot level.
function mount(actor:Object3D,target:Object3D,row:Part,weight:number) {
  const platform = row.kind === "platform" || (row.kind === "board" && (!!target.getObjectByName("platform") || rigNodes(target,"platform").length>0));
  const destination = anchor(target,row,platform ? "platform" : "seat");
  const orientation = target.getWorldQuaternion(new Quaternion());
  if (actor.parent) orientation.premultiply(actor.parent.getWorldQuaternion(new Quaternion()).invert());
  actor.quaternion.slerp(orientation,weight);
  const hips = actor.getObjectByName("hips");
  if (!platform && hips) {
    destination.add(new Vector3(0,.1,0).applyQuaternion(target.getWorldQuaternion(new Quaternion())));
    const offset = hips.getWorldPosition(new Vector3()).sub(actor.getWorldPosition(new Vector3()));
    destination.sub(offset);
    for (const side of ["left","right"]) {
      actor.getObjectByName(side+"Thigh")?.rotateX(-1.55*weight);
      actor.getObjectByName(side+"Shin")?.rotateX(1.55*weight);
    }
  }
  actor.position.lerp(localPosition(actor,destination),weight);
  actor.updateWorldMatrix(true,true);
}

// Solve in each joint's parent space, leaving the actor root free for seat/platform motion.
function grip(actor:Object3D,target:Object3D,row:Part) {
  const side = row.value === 1 ? "right" : "left";
  const hand = actor.getObjectByName(side+"Hand");
  const goal = anchor(target,row,"grip");
  if (!hand) {
    actor.position.copy(localPosition(actor,goal));
  } else {
    const joints = [actor.getObjectByName(side+"ForeArm"),actor.getObjectByName(side+"UpperArm")];
    for (let pass=0;pass<16;pass++) {
      if (hand.getWorldPosition(new Vector3()).distanceToSquared(goal)<1e-6) break;
      for (const joint of joints) {
        if (!joint?.parent) continue;
        const from = joint.parent.worldToLocal(hand.getWorldPosition(new Vector3())).sub(joint.position);
        const to = joint.parent.worldToLocal(goal.clone()).sub(joint.position);
        if (from.lengthSq() && to.lengthSq()) joint.quaternion.premultiply(new Quaternion().setFromUnitVectors(from.normalize(),to.normalize()));
      }
    }
  }
  actor.updateWorldMatrix(true,true);
}

// Input is the current animated pose. The caller restores affected hierarchies before worldLife.
export function applyParts(rows:Part[],roots:Map<string,Object3D>,time:number):void {
  const active = rows.filter(row => row.start <= time && row.end >= row.start).sort((a,b)=>a.start-b.start);
  const rides = new Map<string,Part>();
  const exits = new Map<string,Part>();
  const steering = new Map<Object3D,number>();
  const rolling = new Map<Object3D,number>();
  const angles = new Map<Object3D,number>();
  for (const row of active) {
    const actor = roots.get(row.actor);
    if (!actor) continue;
    const t = progress(row,time);
    if (row.kind === "door") {
      // value is the absolute opening angle in degrees. A later zero closes the door.
      const doors = rigNodes(actor,"door");
      if (!doors.length) actor.traverse(n=>{if (/^door(?:[01]|[._-][lr])?$/i.test(n.name)) doors.push(n)});
      for (const node of doors) if (!row.joint || node.name===row.joint) {
        const angle = (row.value ?? 80) * (node.userData.direction ?? 1);
        angles.set(node,MathUtils.lerp(angles.get(node) ?? 0,angle,MathUtils.smoothstep(t,0,1)));
      }
    } else if (row.kind === "steer") {
      for (const node of [...rigNodes(actor,"frontWheel"),...rigNodes(actor,"steering")]) {
        steering.set(node,MathUtils.lerp(steering.get(node) ?? 0,row.value ?? 0,MathUtils.smoothstep(t,0,1)));
      }
    } else if (row.kind === "wheel") {
      const wheels=[...rigNodes(actor,"wheel"),...rigNodes(actor,"frontWheel")];
      if (!wheels.length) actor.traverse(n=>{if (/^wheel(?:-?1_-?1|[._-]?[a-z0-9]+)?$/i.test(n.name)) wheels.push(n)});
      for (const node of wheels) if (!row.joint || node.name===row.joint)
        rolling.set(node,(rolling.get(node) ?? 0)+(row.value ?? 360)*t);
    } else if (row.kind === "lift") {
      actor.position.y += (row.value ?? 1)*t;
    } else if (row.kind === "exit") {
      exits.set(row.actor,row);
    } else if (["seat","platform","board"].includes(row.kind)) {
      rides.set(row.actor,row);
      exits.delete(row.actor);
    }
  }
  for (const [door,degrees] of angles) rotate(door,degrees,"y");
  // Steering yaw precedes local axle spin, regardless of timeline row order.
  for (const [node,degrees] of steering) {
    if (node.userData.rigRole==="frontWheel") node.rotateY(MathUtils.degToRad(degrees));
    else rotate(node,degrees*12,"z");
  }
  for (const [wheel,degrees] of rolling) rotate(wheel,degrees,"x");
  // Blend from the exit destination in place of the animated base so a distant
  // worldLife path cannot pull the passenger off course midway through release.
  for (const [id,row] of exits) {
    const actor = roots.get(id)!;
    if (!row.point) continue;
    const ride = rides.get(id);
    const mounted = ride?.target && roots.has(ride.target);
    actor.position.lerp(localPosition(actor,new Vector3().fromArray(row.point)),
      mounted ? 1 : MathUtils.smoothstep(progress(row,time),0,1));
  }
  for (const [id,row] of rides) {
    const actor = roots.get(id)!;
    const target = row.target && roots.get(row.target);
    const exit = exits.get(id);
    if (!target || target === actor || (exit && time >= exit.end)) continue;
    const weight = row.kind === "board" ? MathUtils.smoothstep(progress(row,time),0,1) : 1;
    const release = exit ? MathUtils.smoothstep(progress(exit,time),0,1) : 0;
    mount(actor,target,row,weight*(1-release));
  }
  for (const row of active) {
    if (row.kind !== "grip" || time > row.end || exits.has(row.actor)) continue;
    const actor = roots.get(row.actor), target = row.target && roots.get(row.target);
    if (actor && target && actor !== target) grip(actor,target,row);
  }
  for (const id of new Set(active.map(row => row.actor))) roots.get(id)?.updateWorldMatrix(true,true);
}
