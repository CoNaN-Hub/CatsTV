import { Box3, Matrix4, Mesh, PerspectiveCamera, Raycaster, Vector2, Vector3 } from "three";
import type { Camera, Object3D, InstancedMesh, SkinnedMesh } from "three";
import { transformCollisionShape, type CollisionShape } from "./sceneCollision";

type Roots = Map<string, Object3D>;
export type Issue = {
  kind: "miss" | "penetration" | "contact" | "occlusion" | "offscreen" | "axis";
  id: string;
  otherId?: string;
  part?: string;
  message: string;
};
export type Shot = { position: number[]; target: number[]; fov: number; score: number };

const joints: Record<string, [string, number]> = {
  head: ["头部", .125], chest: ["胸部", .14], hips: ["髋部", .13],
  leftUpperArm: ["左肩", .075], rightUpperArm: ["右肩", .075],
  leftThigh: ["左髋", .08], rightThigh: ["右髋", .08],
  leftHand: ["左手", .055], rightHand: ["右手", .055],
  leftFingers: ["左指", .035], rightFingers: ["右指", .035],
  leftForeArm: ["左肘", .06], rightForeArm: ["右肘", .06],
  leftShin: ["左膝", .075], rightShin: ["右膝", .075],
  leftFoot: ["左脚", .09], rightFoot: ["右脚", .09],
  leftToe: ["左脚尖", .055], rightToe: ["右脚尖", .055],
};
const origin = new Vector3();
const identity = new Matrix4();
const up = new Vector3(0, 1, 0);

function sample(id: string, root: Object3D) {
  root.updateWorldMatrix(true, true);
  const meshes: Mesh[] = [];
  const bones = new Map<string, Object3D>();
  root.traverseVisible(node => {
    if (Object.hasOwn(joints, node.name)) bones.set(node.name, node);
    if (!(node instanceof Mesh) || node.userData.backdrop) return;
    const materials = Array.isArray(node.material) ? node.material : [node.material];
    if (materials.some(m => m.visible && m.opacity > 0)) meshes.push(node);
  });
  const parts: CollisionShape["parts"] = [];
  const labels: string[] = [];
  const points: { part: string; point: Vector3 }[] = [];
  for (const [key, bone] of bones) {
    const [label, radius] = joints[key];
    labels.push(label);
    parts.push({ bounds: new Box3().setFromCenterAndSize(origin, new Vector3().setScalar(radius * 2)), matrix: bone.matrixWorld });
    points.push({ part: label, point: new Vector3().setFromMatrixPosition(bone.matrixWorld) });
  }
  // 用沿骨段的盒子补齐关节之间的空隙，避免细道具穿过前臂或腿部时漏报。
  for (const [key, node] of bones) {
    const parent = node.parent;
    if (!parent || bones.get(parent.name) !== parent) continue;
    const start = new Vector3().setFromMatrixPosition(parent.matrixWorld);
    const end = new Vector3().setFromMatrixPosition(node.matrixWorld);
    const length = start.distanceTo(end);
    if (length < .001) continue;
    const width = 2 * Math.min(joints[key][1], joints[parent.name][1]) * node.matrixWorld.getMaxScaleOnAxis();
    const matrix = new Matrix4().lookAt(start, end, up).setPosition(start.lerp(end, .5));
    parts.push({ bounds: new Box3().setFromCenterAndSize(origin, new Vector3(width, width, length)), matrix });
    labels.push(joints[parent.name][0] + "至" + joints[key][0]);
  }
  for (const mesh of meshes) {
    // 原生蒙皮网格的静态包围盒覆盖全部姿势，以当前骨骼代替。
    if ("isSkinnedMesh" in mesh && bones.size) continue;
    const source = "isInstancedMesh" in mesh || "isSkinnedMesh" in mesh
      ? mesh as InstancedMesh | SkinnedMesh : mesh.geometry;
    if (!source.boundingBox) source.computeBoundingBox();
    if (!source.boundingBox || source.boundingBox.isEmpty()) continue;
    parts.push({ bounds: source.boundingBox, matrix: mesh.matrixWorld });
    const parent = mesh.parent?.name;
    const label = parent === "capsuleHead" ? "头部" : parent === "capsuleLeg" ? "腿部" : parent === "capsuleTorso" ? "胸部" : undefined;
    labels.push(label ?? (mesh.name || "主体"));
    if (label && !points.some(p => p.part === label))
      points.push({ part: label, point: source.boundingBox.getCenter(new Vector3()).applyMatrix4(mesh.matrixWorld) });
  }
  const body = transformCollisionShape({ bounds: new Box3(), parts }, identity);
  const center = body.bounds.getCenter(new Vector3());
  if (!points.length && parts.length) {
    for (const [part, y] of [["上部", .88], ["中部", .5], ["下部", .12]] as const)
      points.push({ part, point: center.clone().setY(body.bounds.min.y + y * (body.bounds.max.y - body.bounds.min.y)) });
  }
  return { id, meshes, labels, points, center, ...body };
}
type Subject = ReturnType<typeof sample>;

function frame(roots: Roots, camera: Camera, ids: string[]) {
  camera.updateWorldMatrix(true, false);
  const all = new Map<string, Subject>();
  for (const [id, root] of roots) {
    if (!root.visible || root === camera) continue;
    const item = sample(id, root);
    if (!item.bounds.isEmpty()) all.set(id, item);
  }
  const selected = [...new Set(ids)].flatMap(id => all.get(id) ?? []);
  return { all, selected };
}

function sight(subject: Subject, all: Map<string, Subject>, camera: Camera) {
  const issues: Issue[] = [];
  const ray = new Raycaster();
  ray.layers.mask = camera.layers.mask;
  const { id } = subject;
  for (const { part, point } of subject.points) {
    const p = point.clone().project(camera);
    if (!(Math.max(Math.abs(p.x), Math.abs(p.y), Math.abs(p.z)) <= 1)) {
      issues.push({ kind: "offscreen", id, part, message: id + " 的" + part + "出画" });
      continue;
    }
    ray.setFromCamera(new Vector2(p.x, p.y), camera);
    ray.near = ray.ray.origin.distanceTo(new Vector3(p.x, p.y, -1).unproject(camera));
    ray.far = ray.ray.origin.distanceTo(point) - .001;
    let blocker: string | undefined;
    for (const other of all.values()) {
      if (other === subject || !ray.ray.intersectsBox(other.bounds)) continue;
      const hit = ray.intersectObjects(other.meshes, false).find(h => {
        const m = (h.object as Mesh).material;
        const material = Array.isArray(m) ? m[h.face?.materialIndex ?? 0] : m;
        return material?.visible && (!material.transparent || material.opacity >= .5);
      });
      if (hit) {
        blocker = other.id;
        ray.far = hit.distance;
      }
    }
    if (blocker) issues.push({ kind: "occlusion", id, otherId: blocker, part, message: id + " 的" + part + "被 " + blocker + " 遮挡" });
  }
  return issues;
}

function contacts(a: Subject, b: Subject) {
  const found = new Map<string, Issue>();
  if (!a.bounds.clone().expandByScalar(.012).intersectsBox(b.bounds)) return [];
  a.parts.forEach(({ obb, bounds }, i) => {
    const near = bounds.clone().expandByScalar(.012);
    const padded = obb.clone();
    padded.halfSize.addScalar(.012);
    b.parts.forEach((other, j) => {
      if (!near.intersectsBox(other.bounds) || !padded.intersectsOBB(other.obb)) return;
      const part = a.labels[i];
      const key = part + "/" + b.labels[j];
      if (found.get(key)?.kind === "penetration") return;
      const deep = obb.intersectsOBB(other.obb);
      const pair = a.id + " 的" + part + "与 " + b.id + " 的" + b.labels[j];
      found.set(key, { kind: deep ? "penetration" : "contact", id: a.id, otherId: b.id, part,
        message: pair + (deep ? "疑似穿模" : "接触") });
    });
  });
  return [...found.values()];
}

function side(subjects: Subject[], eye: Vector3) {
  if (subjects.length < 2) return 0;
  const [a, b] = subjects;
  const axis = b.center.clone().sub(a.center).setY(0).normalize();
  const distance = axis.cross(eye.clone().sub(a.center)).y;
  return Math.abs(distance) < .02 ? 0 : Math.sign(distance);
}

// 同一镜头按时间顺序复用，越过轴线上中性帧仍保留上次明确的侧别。
export type AxisState = { pair?: string; side?: number };
export function diagnose(roots: Roots, camera: Camera, ids: string[], state?: AxisState): Issue[] {
  const { all, selected } = frame(roots, camera, ids);
  const issues: Issue[] = [];
  const seen = new Set<Subject>();
  for (const a of selected) {
    seen.add(a);
    issues.push(...sight(a, all, camera));
    for (const b of all.values()) if (!seen.has(b)) issues.push(...contacts(a, b));
  }
  if (state && selected.length >= 2) {
    const pair = JSON.stringify(selected.slice(0, 2).map(s => s.id));
    const current = side(selected, camera.getWorldPosition(new Vector3()));
    const [a, b] = selected;
    if (pair !== state.pair) Object.assign(state, { pair, side: 0 });
    if (current && state.side && current !== state.side)
      issues.push({ kind: "axis", id: a.id, otherId: b.id, message: "摄影机越过 " + a.id + " 与 " + b.id + " 的轴线" });
    if (current) state.side = current;
  }
  return issues;
}

function candidates(roots: Roots, camera: Camera, ids: string[], previous?: Shot) {
  const { all, selected } = frame(roots, camera, ids);
  if (!selected.length) return [];
  const box = new Box3();
  const corners: Vector3[] = [];
  for (const { bounds } of selected) {
    box.union(bounds);
    for (const x of [bounds.min.x, bounds.max.x])
      for (const y of [bounds.min.y, bounds.max.y])
        for (const z of [bounds.min.z, bounds.max.z]) corners.push(new Vector3(x, y, z));
  }
  const target = box.getCenter(new Vector3());
  const eye = camera.getWorldPosition(new Vector3());
  const offset = previous ? new Vector3().fromArray(previous.position).sub(new Vector3().fromArray(previous.target)) : eye.clone().sub(target);
  const reference = side(selected, previous ? target.clone().add(offset) : eye);
  const aspect = Math.abs(camera.projectionMatrix.elements[5] / camera.projectionMatrix.elements[0]) || 1;
  const fov = previous?.fov ?? (camera instanceof PerspectiveCamera ? camera.getEffectiveFOV() : 45);
  const probe = new PerspectiveCamera(fov, aspect, (camera as PerspectiveCamera).near || .01, (camera as PerspectiveCamera).far || 2000);
  probe.layers.mask = camera.layers.mask;
  const tan = Math.tan(fov * Math.PI / 360);
  const base = offset.clone().setY(0).normalize();
  if (!base.lengthSq()) base.z = 1;
  const shots: Shot[] = [];
  for (const angle of [0, 30, -30, 60, -60, 90, -90, 120, -120, 150, -150, 180]) {
    const back = base.clone().applyAxisAngle(up, angle * Math.PI / 180);
    back.y = previous ? offset.y / Math.max(.001, Math.hypot(offset.x, offset.z)) : .12;
    back.normalize();
    const right = up.clone().cross(back).normalize();
    const vertical = back.clone().cross(right);
    let distance = previous ? offset.length() : .1;
    // 逐角解透视投影约束，四边各留至少 8%。
    for (const corner of corners) {
      const v = corner.clone().sub(target);
      const extent = Math.max(Math.abs(v.dot(right)) / aspect, Math.abs(v.dot(vertical)));
      distance = Math.max(distance, v.dot(back) + Math.max(probe.near + .01, extent / (.84 * tan)));
    }
    if (previous && !angle && distance <= offset.length() + 1e-9)
      probe.position.copy(target).add(offset);
    else probe.position.copy(target).addScaledVector(back, distance);
    if (reference && side(selected, probe.position) !== reference) continue;
    if ([...all.values()].some(s => s.parts.some(p => p.obb.containsPoint(probe.position)))) continue;
    probe.lookAt(target);
    probe.updateMatrixWorld();
    const loss = selected.reduce((sum, item) => sum + sight(item, all, probe).length / item.points.length, 0) / selected.length;
    const score = Math.max(0, 100 - loss * 85 - Math.abs(angle) / 12);
    shots.push({ position: probe.position.toArray(), target: target.toArray(), fov, score });
    if (previous && score === 100) break;
  }
  return shots.sort((a, b) => b.score - a.score);
}

export function recommend(roots: Roots, camera: Camera, ids: string[]): Shot[] {
  return candidates(roots, camera, ids);
}

/** 每帧传回上一帧结果。跟拍侧别随主体一起平移。 */
export function follow(roots: Roots, camera: Camera, ids: string[], previous?: Shot): Shot | undefined {
  return candidates(roots, camera, ids, previous)[0];
}
