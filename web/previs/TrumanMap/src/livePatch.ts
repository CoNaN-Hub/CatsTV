import {depends,pruneStage} from "./stageP1";
import { z } from "zod";
import type { SceneDocument } from "./sceneDocument";
import { parseSceneDocument } from "./sceneValidation";
import { getSceneLife } from "./lifeDocument";

const ids = z.array(z.string().min(1));
const rows = z.array(z.object({ id: z.string().min(1) }).passthrough());
const patch = z.strictObject({
  objects: rows.optional(), removeObjects: ids.optional(),
  tracks: rows.optional(), removeTracks: ids.optional(),
  cameras: rows.optional(), removeCameras: ids.optional(),
  fields: z.record(z.string(), z.unknown()).optional(),
});
function merge(old: {id:string}[] = [], incoming: {id:string}[] = [], remove: string[] = []) {
  const result = new Map(old.map(o => [o.id, o]));
  const touched = new Set(remove);
  for (const id of remove) if (!result.delete(id)) throw new Error("目标不存在：" + id);
  for (const row of incoming) {
    if (touched.has(row.id)) throw new Error("同一步重复修改：" + row.id);
    touched.add(row.id);
    result.set(row.id, row);
  }
  return [...result.values()];
}
export function applyPatch(scene: SceneDocument, args: unknown) {
  const p = patch.parse(args);
  const next = { ...scene, ...p.fields };
  if(p.fields?.life && typeof p.fields.life==="object" && "tracks" in p.fields.life)
    throw new Error("请通过 tracks 提交轨道");
  if(p.fields?.life && scene.life?.tracks && !p.tracks && !p.removeTracks)
    next.life={...getSceneLife(next.life), tracks:scene.life.tracks};
  if (p.fields && ("objects" in p.fields || "cameras" in p.fields)) throw new Error("物体和机位请按 ID 提交");
  const objects=p.objects || p.removeObjects ? merge(scene.objects, p.objects, p.removeObjects) : scene.objects;
  const tracks = p.tracks || p.removeTracks
    ? merge(scene.life?.tracks, p.tracks, p.removeTracks) : undefined;
  const normalized=tracks?.map(track=>{
    if(!("controller" in track) || track.controller!=="object" || "points" in track || !("objectId" in track))return track;
    const row=objects.find(o=>o.id===track.objectId);
    if(!row || !("position" in row))return track;
    const {x,y,z}=row.position as {x:number;y:number;z:number};
    return {...track,points:[[x,y,z]]};
  });
  return parseSceneDocument(pruneStage({
    ...next,
    objects,
    ...(p.cameras || p.removeCameras ? {cameras:merge(scene.cameras, p.cameras, p.removeCameras)} : {}),
    ...(tracks ? {life:{...getSceneLife(next.life), enabled:next.life?.enabled ?? true, tracks:normalized}} : {}),
  } as SceneDocument,scene));
}

export function checkLocks(before: SceneDocument, after: SceneDocument, locks: Set<string>) {
  const relevant = (doc: SceneDocument, id: string) => [
    [...(doc.stage?.acts??[]),...(doc.stage?.parts??[])].filter(r=>depends(r).includes(id)),
    doc.objects.find(o=>o.id===id), doc.cameras?.find(c=>c.id===id),
    doc.life?.tracks?.filter(t=>t.objectId===id || t.id===id),
    doc.objectGroups?.filter(g=>g.objectIds.includes(id)),
  ];
  for (const id of locks) {
    if (JSON.stringify(relevant(before,id)) !== JSON.stringify(relevant(after,id)))
      throw new Error("已锁定，请先在画布解除：" + id);
  }
}
