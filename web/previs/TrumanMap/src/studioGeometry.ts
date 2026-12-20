import { Box3, Raycaster, Vector3, SkinnedMesh, type Object3D, type PerspectiveCamera } from "three";

// Use the rendered skeleton. The editor's broad-phase bounds deliberately include
// space for raised arms and cannot be used to measure headroom or foot contact.
function landmarks(root: Object3D) {
  const mesh = root.getObjectByName("riggedPersonBody");
  if (!(mesh instanceof SkinnedMesh)) return;
  const head = mesh.skeleton.getBoneByName("head");
  if (!head) return;
  const positions = mesh.geometry.getAttribute("position");
  const point = new Vector3(), top = new Vector3(0, -Infinity, 0), foot = new Vector3(0, Infinity, 0);
  // Select head and foot vertices in the procedural figure's bind pose,
  // then evaluate their skinned positions at the current time.
  for (let i = 0; i < positions.count; i++) {
    const y = positions.getY(i);
    if (y < 1.43 && y > 0.18) continue;
    mesh.getVertexPosition(i, point).applyMatrix4(mesh.matrixWorld);
    if (y >= 1.43 && point.y > top.y) top.copy(point);
    if (y <= 0.18 && point.y < foot.y) foot.copy(point);
  }
  if (Number.isFinite(top.y) && Number.isFinite(foot.y)) return { top, foot, head: head.getWorldPosition(point) };
}

type Probe = {
  surface(x:number, z:number, fromY:number): { top:number; up:boolean } | undefined;
  inside(x:number, y:number, z:number): boolean;
};
export type Measurement = {
  who?: string;
  cameraInside: boolean;
  visible?: boolean;
  footY?: number;
  surfaceY?: number;
  contact?: boolean;
  headTop?: number;
};

export function measureGeometry(
  camera: PerspectiveCamera,
  cast: { id: string; who: string; standing: boolean }[],
  objects: Map<string, Object3D>,
  probe: Probe,
  ground: (x:number,z:number) => number,
  visibleHit: (hit: ReturnType<Raycaster["intersectObjects"]>[number]) => boolean,
): Measurement[] {
  const { x,y,z } = camera.position;
  const cameraInside = probe.inside(x,y,z) || y < ground(x,z);
  if (!cast.length) return [{ cameraInside }];
  const measurements: Measurement[] = [];
  for (const { id, who, standing } of cast) {
    const root = objects.get(id);
    if (!root) continue;
    const data = landmarks(root);
    if (!data) { measurements.push({ who, cameraInside }); continue; }
    const { top, head, foot } = data;
    const ndc = head.clone().project(camera);
    let visible = [ndc.x,ndc.y,ndc.z].every(v => Math.abs(v) <= 1);
    if (visible) {
      const direction = head.clone().sub(camera.position);
      const ray = new Raycaster(camera.position, direction.clone().normalize(), camera.near, direction.length());
      const obstacles = [...objects.values()].filter(o => o !== root && new Box3().setFromObject(o).intersectsBox(new Box3().setFromPoints([camera.position, head])));
      visible = !ray.intersectObjects(obstacles,true).some(visibleHit);
    }
    const surface = probe.surface(foot.x, foot.z, foot.y + 0.45);
    const terrainY = ground(foot.x, foot.z);
    const surfaceY = !surface ? terrainY : surface.up ? Math.max(surface.top, terrainY) : undefined;
    const projectable = top.clone().applyMatrix4(camera.matrixWorldInverse).z < -camera.near;
    measurements.push({ who, cameraInside, visible,
      ...(projectable ? { headTop: (1-top.project(camera).y)/2 } : {}),
      footY: foot.y, surfaceY,
      ...(standing ? {contact:true} : {}),
    });
  }
  return measurements;
}
