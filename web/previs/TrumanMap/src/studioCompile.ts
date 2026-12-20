import { compileDirectorPlan, type DirectorPlan } from "./compileDirectorPlan";
import { createSceneDocument, type SceneDocument } from "./sceneDocument";
import { parseSceneDocument } from "./sceneValidation";
import { buildSetTemplate, setTemplates } from "./setTemplates";
import { getPerformanceClips, getPerformanceClipDuration, type PerformanceClip } from "./performanceClips";
import { getCameraShotAt, getProgramSegments, numberProgramSegments } from "./cameraDocument";
import station from "../../scene-designer/references/station.json";

type Prepared = {
  plan: DirectorPlan;
  scene?: { stageId?: string; blocking?: { who: string; at?: number[] }[] };
};
type Scope = "plan" | "acting" | "camera" | "scene";
type Span = { start: number; end: number };

async function loadSet(stageId?: string) {
  if (!stageId) return;
  if (stageId === "station") return parseSceneDocument(station);
  const template = setTemplates.find(t => t.id === stageId);
  if (!template) throw new Error("找不到已选布景 " + stageId);
  const built = await buildSetTemplate(template, createSceneDocument(), new AbortController().signal);
  // Keep model placement, not the template's demo performances.
  return parseSceneDocument({ ...built, life: undefined, cameras: undefined });
}

function portions(clips: PerformanceClip[], spans: Span[], include: boolean) {
  return clips.flatMap(clip => {
    const end = clip.start + getPerformanceClipDuration(clip);
    const cuts = [clip.start, ...spans.flatMap(s => [s.start, s.end]).filter(t => t > clip.start && t < end), end];
    return cuts.slice(0, -1).flatMap((start, i) => {
      const until = cuts[i + 1];
      if (until - start < 0.001 || spans.some(s => start >= s.start && start < s.end) !== include) return [];
      if (start === clip.start && until === end) return [clip];
      return [{ ...clip, id: start === clip.start ? clip.id : crypto.randomUUID(), start,
        sourceIn: clip.sourceIn + (start - clip.start) * clip.rate,
        sourceOut: Math.min(clip.sourceOut, clip.sourceIn + (until - clip.start) * clip.rate) }];
    });
  });
}

export async function compile(prepared: Prepared, previous?: unknown, selected?: number[], scope: Scope = "plan") {
  const { plan, scene: design } = prepared;
  const old = previous ? parseSceneDocument(previous) : undefined;
  const targets = selected?.length ? selected : undefined;
  if (old && scope === "scene" && targets && !plan.shots.every((_,i) => targets.includes(i+1))) {
    throw new Error("布景在全场共享，局部返修请改表演或机位，或在编辑器中调整布景");
  }
  const partial = !!old && scope !== "scene" && (targets !== undefined || scope === "acting" || scope === "camera");
  const actor = (o: SceneDocument["objects"][number]) => /person/i.test(o.asset.shape ?? "") && plan.cast.some(c => c.name === o.name);
  const base = partial && old ? parseSceneDocument({ ...old, cameras: undefined, life: undefined }) : await loadSet(design?.stageId);
  // The cafe template has occupied tables in its centre. Reserve the open
  // aisle just inside its front edge for a pair without explicit actor marks.
  // Partial repairs must always respect the placement already on stage.
  let blocking = partial ? undefined : design?.blocking;
  if (!partial && design?.stageId === "cafe" && plan.cast.length === 2 && !blocking?.some(a => a.at)) {
    blocking = plan.cast.map(({ name }, i) => ({ who: name, at: [i ? 0.86 : -0.86, 3.85] }));
  }
  const scene = base ?? (blocking?.some(a => !!a.at) ? createSceneDocument() : undefined);
  const compiled = compileDirectorPlan(plan, { scene, blocking });
  if (!old || !partial) return compiled;

  const { document: fresh, notes } = compiled;
  const indices = new Set(targets ?? plan.shots.map((_, i) => i + 1));
  if (!indices.size || [...indices].some(i => !Number.isInteger(i) || !plan.shots[i - 1])) throw new Error("请指定有效的返修镜号");
  const output = structuredClone(old);
  const cameras = (output.cameras ?? []).filter(c => c.enabled !== false);
  const segments = getProgramSegments(cameras, plan.duration), numbers = numberProgramSegments(cameras, segments);
  const newCuts = (fresh.cameras ?? []).flatMap(c => (c.shots ?? []).map(s => ({ c, s }))).sort((a,b) => a.s.start - b.s.start);
  if (newCuts.length !== plan.shots.length || new Set(numbers).size !== plan.shots.length)
    throw new Error("当前成片与导演计划的镜数不同，请先按当前成片复核");
  const spans: Span[] = [];
  for (const i of [...indices].sort((a,b) => a-b)) {
    const group = segments.filter((_, j) => numbers[j] === i);
    const first = group[0], last = group.at(-1);
    const src = newCuts[i - 1];
    if (!first || !last || Math.abs(src.s.start - first.start) > 0.002 || Math.abs(src.s.end - last.end) > 0.002)
      throw new Error("第 " + i + " 镜切点已改变，请保持局部返修的起止时间");
    spans.push({ start: first.start, end: last.end });
    if (scope === "acting") continue;
    const camera = cameras.find(c => c.id === first.cameraId)!;
    const shot = getCameraShotAt(camera, (first.start + first.end) / 2);
    if (!shot || Math.abs(shot.start - first.start) > 0.002 || Math.abs(shot.end - last.end) > 0.002)
      throw new Error("第 " + i + " 镜包含交叠机位，请在时间轴中手动调整以保留其余镜头");
    camera.shots = camera.shots!.map(s => s.id !== shot.id ? s : {
      ...src.s, id: shot.id, start: shot.start, end: shot.end, front: shot.front, track: src.s.track ?? src.c.track,
    });
  }
  if (scope !== "camera" && fresh.life?.tracks) {
    output.life ??= { ...fresh.life, tracks: [] };
    const tracks = output.life.tracks ??= [];
    for (const next of fresh.life.tracks) {
      const object = fresh.objects.find(o => o.id === next.objectId);
      if (!object || !actor(object)) continue;
      const existing = output.objects.find(o => o.id === object.id);
      if (!existing) throw new Error("局部返修不能新增全场演员，请在编辑器中先添加 " + object.name);
      const index = tracks.findIndex(t => t.objectId === object.id);
      const prior = tracks[index];
      const replacement = portions(getPerformanceClips(next, object), spans, true);
      if (prior && prior.controller !== next.controller && indices.size !== plan.shots.length)
        throw new Error(object.name + "的轨道控制方式改变，无法保留其他镜头的动作");
      const keep = prior ? portions(getPerformanceClips(prior, existing), spans, false) : [];
      const track = { ...(prior ?? next), controller: next.controller, clips: [...keep, ...replacement].sort((a,b) => a.start-b.start) };
      if (index < 0) tracks.push(track); else tracks[index] = track;
    }
  }
  return { document: parseSceneDocument(output), notes };
}
