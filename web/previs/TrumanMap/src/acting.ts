import { Euler, MathUtils, Quaternion, Vector3, type Object3D } from "three";
import { z } from "zod";

const ref = z.string().trim().min(1);
const pairs = ["shake", "lead", "hug", "support", "pass"] as const;
const limbs = ["leftHand", "rightHand", "leftFoot", "rightFoot"] as const;
export const actSchema = z.object({
  id: ref, actor: ref, start: z.number().nonnegative(), end: z.number().positive(),
  kind: z.enum([...limbs, "wave", "nod", "sad", "look", "hold", "pick", "place", "bow", "talk", "turnBack", ...pairs]),
  target: ref.optional(), prop: ref.optional(), point: z.array(z.number()).length(3).optional(),
  fade: z.number().nonnegative().optional(),
  side: z.enum(["left", "right"]).optional(), weight: z.number().min(0).max(1).optional(),
}).superRefine((a, ctx) => {
  const issue = (path: string, message: string) => ctx.addIssue({ code: "custom", path: [path], message });
  if (a.end <= a.start) issue("end", "结束时间应晚于开始时间");
  if (pairs.some(k => k === a.kind) && !a.target) issue("target", "双人动作需要对方");
  if (a.target === a.actor) issue("target", "对方不能是自身");
  if (a.prop && (a.prop === a.actor || a.prop === a.target)) issue("prop", "道具不能是参与者");
  if (["hold", "pass", "pick", "place"].includes(a.kind) && !a.prop) issue("prop", "需要道具");
  if ((a.kind === "pick" || a.kind === "place") && !a.point) issue("point", "拾放需要世界坐标");
  if ((a.kind === "look" || a.kind.endsWith("Hand")) && !a.point && !a.target && !a.prop)
    issue("point", "需要世界坐标或目标");
});

export type Act = Omit<z.infer<typeof actSchema>, "kind" | "side"> & { kind: string; side?: string };
type Node = Object3D;
const pos = (n: Node) => n.getWorldPosition(new Vector3());
const rot = (n: Node) => n.getWorldQuaternion(new Quaternion());
function joint(root: Node, name: string) {
  return root.getObjectByName(name) ?? (name === "head" ? root.getObjectByName("capsuleHead")
    : name === "chest" ? root.getObjectByName("capsuleTorso") : undefined);
}
export function jointPosition(root: Node, kind: string): Vector3 | undefined {
  const n = joint(root, kind);
  return n && pos(n);
}

// Caller restores the base pose before worldLife. Only contact anchors survive frames.
type Pin = { q: Quaternion; p: Vector3 };
const anchors = new WeakMap<Node, Map<string, Pin>>();

function plantFeet(active: Act[], roots: Map<string, Node>) {
  const pins = new Map<Node, Map<string, Pin>>();
  const drops = new Map<Node, number>();
  const feet: { root: Node; name: string; pin: Pin; weight: number }[] = [];
  for (const row of active) {
    const name = row.kind;
    if (name !== "leftFoot" && name !== "rightFoot") continue;
    const root = roots.get(row.actor);
    if (!root) continue;
    const foot = joint(root, name), knee = foot?.parent, thigh = knee?.parent;
    if (!foot || !knee || !thigh) continue;
    const key = JSON.stringify([row.id, name, row.start, row.end, row.point]);
    const pin = anchors.get(root)?.get(key) ?? {
      p: row.point ? new Vector3().fromArray(row.point) : pos(foot), q: rot(foot),
    };
    const group = pins.get(root) ?? new Map<string, Pin>();
    group.set(key, pin);
    pins.set(root, group);
    const weight = Math.min(1, row.weight ?? 1);
    feet.push({ root, name, pin, weight });
    // Allow a small pelvis descent when a straight leg would otherwise slide.
    const hips = joint(root, "hips");
    if (!hips?.parent || hips !== thigh.parent || hips === root) continue;
    const start = pos(thigh), bend = pos(knee);
    const length = start.distanceTo(bend) + bend.distanceTo(pos(foot));
    const delta = start.sub(pin.p);
    const vertical = Math.sqrt(Math.max(0, length**2 - delta.x**2 - delta.z**2));
    const drop = delta.y - vertical;
    if (drop > 0 && drop <= length * .18) drops.set(hips, Math.max(drops.get(hips) ?? 0, drop * weight));
  }
  for (const root of roots.values()) {
    const next = pins.get(root);
    if (next) anchors.set(root, next);
    else anchors.delete(root);
  }
  for (const [hips, drop] of drops) {
    const target = pos(hips);
    target.y -= drop;
    hips.position.copy(hips.parent!.worldToLocal(target));
  }
  for (const { root, name, pin, weight } of feet) reach(root, name, pin.p, weight, pin.q);
}

function turn(root: Node, name: string, x: number, y = 0, z = 0) {
  const n = joint(root, name);
  if (!n || (!x && !y && !z)) return;
  // Add before converting back to a quaternion so pitch cannot wrap at 90°.
  // Clamp the combined pose, including overlapping gesture layers.
  const limits = name === "head" ? [.85, 1.35, .55] : name === "chest" ? [.85, .85, .5]
    : name.endsWith("Hand") ? [1.2, .6, .7] : [1.45, .45, .4];
  const e = new Euler().setFromQuaternion(n.quaternion, "YXZ");
  n.quaternion.setFromEuler(new Euler(MathUtils.clamp(e.x + x, -limits[0], limits[0]),
    MathUtils.clamp(e.y + y, -limits[1], limits[1]), MathUtils.clamp(e.z + z, -limits[2], limits[2]), "YXZ"));
}

function aim(n: Node, child: Node, goal: Vector3) {
  const parent = n.parent!;
  const from = parent.worldToLocal(pos(child)).sub(n.position).normalize();
  const to = parent.worldToLocal(goal.clone()).sub(n.position).normalize();
  n.quaternion.premultiply(new Quaternion().setFromUnitVectors(from, to));
}

// Solve in the upper joint's parent space, preserving segment lengths and twist.
function reach(root: Node, name: string, goal: Vector3, weight: number, footRotation?: Quaternion) {
  const tip = joint(root, name), mid = tip?.parent, upper = mid?.parent, frame = upper?.parent;
  if (!tip || !mid || !upper || !frame || upper === root || mid === root) return;
  const foot = name.endsWith("Foot");
  const start = upper.position;
  const elbow = frame.worldToLocal(pos(mid)), end = frame.worldToLocal(pos(tip));
  const a = start.distanceTo(elbow), b = elbow.distanceTo(end);
  if (Math.min(a, b) < 1e-7) return;
  const axis = frame.worldToLocal(goal.clone()).sub(start);
  // Minimum reach from maximum flexion, measured between the actual bone vectors.
  const flexion = MathUtils.degToRad(foot ? 145 : 150);
  const minReach = Math.sqrt(a*a + b*b + 2*a*b*Math.cos(flexion));
  const d = MathUtils.clamp(axis.length(), minReach, a + b);
  if (axis.lengthSq() < 1e-14) axis.copy(elbow).sub(start);
  axis.normalize();
  const along = (a*a - b*b + d*d) / (2*d);
  const sign = name.startsWith("left") ? 1 : -1;
  const pole = foot ? new Vector3(0, 0, 1) : new Vector3(sign * .65, -.9, -.55);
  pole.applyQuaternion(rot(root)).applyQuaternion(rot(frame).invert()).projectOnPlane(axis);
  if (pole.lengthSq() < 1e-8) pole.set(1, 0, 0).projectOnPlane(axis);
  const bend = start.clone().addScaledVector(axis, along)
    .addScaledVector(pole.normalize(), Math.sqrt(Math.max(0, a*a - along*along)));
  const u = upper.quaternion.clone(), m = mid.quaternion.clone();
  aim(upper, mid, frame.localToWorld(bend));
  aim(mid, tip, frame.localToWorld(start.clone().addScaledVector(axis, d)));
  upper.quaternion.slerp(u, 1 - weight);
  mid.quaternion.slerp(m, 1 - weight);
  if (footRotation) {
    tip.quaternion.slerp(rot(mid).invert().multiply(footRotation), weight);
  }
}

function offset(root: Node, origin: Vector3, x: number, y: number, z: number) {
  return origin.clone().add(new Vector3(x, y, z).multiply(root.getWorldScale(new Vector3())).applyQuaternion(rot(root)));
}
function pair(a: Node, b: Node, row: Act, side: string, t: number, w: number) {
  const other = side === "left" ? "right" : "left";
  const receiving = row.kind === "shake" ? side : other;
  const p = jointPosition(a, side + "UpperArm"), q = jointPosition(b, receiving + "UpperArm");
  if (!p || !q) return;
  if (row.kind === "hug") {
    for (const [self, partner] of [[a, b], [b, a]]) {
      const back = jointPosition(partner, "chest");
      if (!back) continue;
      for (const s of ["left", "right"]) {
        const goal = offset(partner, back, s === "left" ? -.16 : .16, self === a ? .07 : -.07, -.11);
        reach(self, s + "Hand", goal, w);
      }
    }
  } else if (row.kind === "support") {
    reach(a, side + "Hand", offset(b, q, 0, -.19, -.07), w);
    reach(b, other + "Hand", offset(a, p, 0, .04, .06), w);
  } else {
    const phase = t / (row.end - row.start);
    const drop = row.kind === "lead" ? -.38 : row.kind === "shake" ? -.22 + .045 * Math.sin(11*t) : -.17;
    const goal = row.point ? new Vector3().fromArray(row.point) : p.lerp(q, .5);
    if (!row.point) goal.y += drop * Math.min(a.getWorldScale(new Vector3()).y, b.getWorldScale(new Vector3()).y);
    const pass = row.kind === "pass";
    reach(a, side + "Hand", goal, w * (pass ? 1 - MathUtils.smoothstep(phase, .55, 1) : 1));
    reach(b, receiving + "Hand", goal, w * (pass ? MathUtils.smoothstep(phase, 0, .45) : 1));
  }
}

function grip(root: Node, side: string, prop: Node, w: number) {
  const hand = joint(root, side + "Hand");
  if (!hand || prop === root) return;
  const p = pos(hand), q = rot(hand);
  // A marked prop is held at the calibrated edge against the palm, not its origin.
  const anchor=prop.getObjectByName(side==="left"?"grip1":"grip0")??prop.getObjectByName("grip0");
  if(anchor){
    const finger=joint(root,side+"Fingers");
    if(finger)p.lerp(pos(finger),.83);
    q.multiply(new Quaternion().setFromAxisAngle(new Vector3(0,0,1),side==="left"?-Math.PI/2:Math.PI/2));
  }
  if (prop.parent) {
    prop.parent.worldToLocal(p);
    q.premultiply(rot(prop.parent).invert());
  }
  if(anchor){
    const delta=prop.worldToLocal(pos(anchor)).multiply(prop.scale).applyQuaternion(q);
    p.sub(delta);
  }
  prop.position.lerp(p, w);
  prop.quaternion.slerp(q, w);
  turn(root, side + "Fingers", -.85*w);
}

function poseWeight(r: Act, time: number) {
  const fade = Math.min(r.fade ?? 0, (r.end - r.start) / 2);
  const edge = Math.min(time - r.start, r.end - time);
  return Math.min(1, r.weight ?? 1) * (fade > 0 ? MathUtils.smoothstep(edge, 0, fade) : 1);
}

function setWorldPoint(prop: Node, point: Vector3, weight: number) {
  const local = prop.parent ? prop.parent.worldToLocal(point.clone()) : point;
  prop.position.lerp(local, weight);
}

// The contact point is the pickup source or placement destination. Keep the
// prop upright and interpolate in world space even under transformed parents.
function transfer(a: Node, prop: Node, side: string, point: Vector3, pick: boolean,
  phase: number, weight: number, strength: number) {
  const hand = side + "Hand";
  const shoulder = jointPosition(a, side + "UpperArm");
  if (!shoulder || !joint(a, hand)) return;
  const carry = offset(a, shoulder, side === "left" ? -.08 : .08, -.23, .29);
  const u = pick ? phase : 1 - phase;
  const close = MathUtils.smoothstep(u, .25, .39);
  const lift = MathUtils.smoothstep(u, .39, 1);
  const path = point.clone().lerp(carry, lift);
  path.y += .06 * Math.sin(Math.PI * lift) * a.getWorldScale(new Vector3()).y;
  if (weight && u > 0) reach(a, hand, path, weight * MathUtils.smoothstep(u, 0, .25));
  turn(a, side + "Fingers", -.85 * weight * close);
  setWorldPoint(prop, path, strength * (pick ? MathUtils.smoothstep(u, 0, .25) : 1));
}

function layer(k: string) {
  if (["sad", "bow", "turnBack"].includes(k)) return 0;
  if (k === "look") return 1;
  if (["nod", "talk", "wave"].includes(k)) return 2;
  return limbs.some(l => l === k) ? 4 : 3;
}

// Pass the entire timeline, including completed placements, for random access.
export function applyActing(rows: Act[], roots: Map<string, Object3D>, time: number): void {
  const active: Act[] = [];
  const owners = new Map<string, Act>();
  const previousOwner = new Map<string, Act>();
  for (const r of rows) {
    if (time < r.start || r.end <= r.start || (r.weight ?? 1) <= 0) continue;
    if (r.prop && ["hold", "pick", "place", "pass", "leftHand", "rightHand"].includes(r.kind)) {
      const old = owners.get(r.prop);
      if (!old || old.start <= r.start) {
        if (old) previousOwner.set(r.prop, old);
        owners.set(r.prop, r);
      } else if ((previousOwner.get(r.prop)?.start ?? -1) <= r.start) {
        previousOwner.set(r.prop, r);
      }
    }
    if (time <= r.end) active.push(r);
  }
  for (const [id, owner] of owners) {
    const prop = roots.get(id);
    const placed = time > owner.end ? owner : previousOwner.get(id);
    if (!prop || placed?.kind !== "place" || !placed.point || placed.end > time) continue;
    if (owner === placed || placed.end <= owner.start)
      setWorldPoint(prop, new Vector3().fromArray(placed.point), placed.weight ?? 1);
  }
  plantFeet(active.filter(r => r.kind.endsWith("Foot")).map(r => ({ ...r, weight: poseWeight(r, time) })), roots);
  const grips: (() => void)[] = [];
  for (const r of active.sort((a, b) => layer(a.kind) - layer(b.kind))) {
    const a = roots.get(r.actor), b = roots.get(r.target ?? ""), prop = roots.get(r.prop ?? "");
    if (!a || (r.target && !b) || (r.prop && !prop)) continue;
    if (r.prop && owners.has(r.prop) && r.kind !== "look" && owners.get(r.prop) !== r) continue;
    const t = time - r.start, w = poseWeight(r, time);
    const phase = t / (r.end - r.start);
    const side = r.side === "left" ? "left" : "right";
    const point = r.point ? new Vector3().fromArray(r.point) : undefined;
    const goal = point ?? (b ? jointPosition(b, "head") ?? pos(b) : prop && pos(prop));
    const k = r.kind;
    if ((k === "pick" || k === "place") && prop && point) {
      transfer(a, prop, side, point, k === "pick", phase, w, r.weight ?? 1);
      continue;
    }
    if (!w) continue;
    if (k === "bow") {
      const depth = w * MathUtils.smoothstep(Math.min(phase, 1 - phase), 0, .4);
      turn(a, "chest", .75 * depth);
      turn(a, "head", .22 * depth);
    } else if (k === "turnBack") {
      const yaw = (side === "left" ? 1 : -1) * w;
      turn(a, "chest", 0, .78 * yaw * MathUtils.smoothstep(phase, .08, .55));
      turn(a, "head", .04*w, 1.23 * yaw * MathUtils.smoothstep(phase, 0, .32));
    } else if (k === "talk") {
      const beat = Math.sin(8*t) + .45*Math.sin(13*t);
      turn(a, "head", (.055 + .07*beat)*w, .085*Math.sin(4*t)*w);
      turn(a, side + "ForeArm", -(.65 + .17*beat)*w);
      turn(a, side + "Hand", 0, 0, .17*beat*w);
    } else if (k === "nod") turn(a, "head", (.14 - .2*Math.cos(8*t))*w);
    else if (k === "sad") {
      turn(a, "chest", .22*w);
      turn(a, "head", .35*w, 0, .08*w);
    } else if (k === "look" && goal) {
      const head = joint(a, "head");
      if (!head?.parent) continue;
      const v = head.parent.worldToLocal(goal).sub(head.position);
      const yaw = MathUtils.clamp(Math.atan2(v.x, v.z), -1.25, 1.25);
      const pitch = MathUtils.clamp(-Math.atan2(v.y, Math.hypot(v.x, v.z)), -.7, .7);
      head.quaternion.slerp(new Quaternion().setFromEuler(new Euler(pitch, yaw, 0, "YXZ")), w);
    } else if (k === "wave") {
      const shoulder = jointPosition(a, side + "UpperArm");
      if (!shoulder) continue;
      const swing = Math.sin(10*t);
      reach(a, side + "Hand", offset(a, shoulder, (side === "left" ? 1 : -1)*(.17 + .11*swing), .29, .15), w);
      turn(a, side + "Hand", 0, 0, .4*swing*w);
    } else if (k === "hold" && prop) {
      if (point) reach(a, side + "Hand", point, w);
      grips.push(() => grip(a, side, prop, w));
    } else if (k === "leftHand" || k === "rightHand") {
      if (goal) reach(a, k, goal, w);
      if (prop) grips.push(() => grip(a, k === "leftHand" ? "left" : "right", prop, w));
    } else if (b && b !== a && pairs.some(kind => kind === k)) {
      pair(a, b, r, side, t, w);
      if (k === "pass" && prop) {
        const receive = t >= (r.end - r.start)/2;
        grips.push(() => grip(receive ? b : a, receive ? (side === "left" ? "right" : "left") : side, prop, w));
      }
    }
  }
  grips.forEach(f => f());
}
