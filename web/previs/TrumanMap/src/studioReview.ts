import type { createSceneViewport } from "./sceneViewport";
import type { SceneDocument } from "./sceneDocument";
import type { DirectorPlan } from "./compileDirectorPlan";
import { countVideoFrames, previsFps as fps, type ProgramPlan } from "./exportRender";
import { getCameraShotAt, sampleSceneCamera, setFilmFormat, type SceneCamera } from "./cameraDocument";
import { yieldToBrowser } from "./exportBundle";
import type { Measurement } from "./studioGeometry";
// @ts-expect-error Vendored JS runtime has no TypeScript declarations.
import { reviewFrames } from "../../trumanmap-director/scripts/director.mjs";

type Viewport = ReturnType<typeof createSceneViewport>;
type Cut = DirectorPlan["shots"][number];
const seconds = (n: number) => Math.round(n * 1000)/1000;
const people = (doc: SceneDocument) => doc.objects.filter(o => /person/i.test(o.asset.shape ?? ""));

// Keep the edited timeline authoritative. DirectorPlan has no black or overlapping
// cuts, so reject gaps instead of inventing timestamps for unavailable frames.
export function currentPlan(doc: SceneDocument, program: ProgramPlan, title?: string, source?: DirectorPlan) {
  const notes: string[] = [];
  const actors = people(doc);
  const cast = new Map<string,DirectorPlan["cast"][number]>();
  const addActor = (name?: string) => {
    if (!name || name.length > 80 || cast.has(name) || cast.size >= 6) return;
    cast.set(name,source?.cast.find(c => c.name === name) ?? { name });
  };
  for (const c of source?.cast ?? []) if (actors.some(a => a.name === c.name)) addActor(c.name);
  // Template extras remain visible occluders, but must not become speaking
  // cast or displace the principals when rebuilding the plan for repairs.
  if (!cast.size) {
    for (const o of actors) if (o.asset.shape === "riggedPerson") addActor(o.name);
    for (const o of actors) addActor(o.name);
    if (actors.length > cast.size) notes.push("仅复核前六名可区分姓名的演员，其余人物未单独测量。");
  }
  let cursor = 0;
  const actions: DirectorPlan["actions"] = [];
  const shots = program.segments.map((segment, i) => {
    const original = source?.shots[i];
    const camera = program.cameras.find(c => c.id === segment.cameraId)!;
    const take = getCameraShotAt(camera, (segment.start+segment.end)/2);
    const track = take?.track ?? camera.track;
    const target = actors.find(o => o.id === track?.objectId)?.name ?? original?.who;
    const who = target && cast.has(target) ? target : undefined;
    const start = seconds(segment.start), end = seconds(segment.end);
    if (start !== cursor || seconds(end-start) < 0.3) throw new Error("请在时间轴检查第 " + (i+1) + " 镜，镜头需连续且每镜至少 0.3 秒");
    cursor = end;
    const duration = seconds(end-start);
    const size = who ? original?.size ?? (camera.name.match(/大全景|全景|中景|近景|特写/)?.[0] ?? "中景") : "全景";
    const move = take?.shake ? "手持" : track?.mode === "follow" && who ? "跟拍" :
      take?.path || take?.keys?.length || take?.aimEnd ? original?.move ?? "推" : "固定";
    const cut: Cut = { start, seconds: duration, size, angle: original?.angle ?? "平视", move };
    if (who) {
      cut.who = who;
      const side = original?.side;
      const other = side?.replace(/^过肩[:：]/, "");
      if (side && (!side.startsWith("过肩") || (other && cast.has(other) && other !== who))) cut.side = side;
    }
    const spoken = take?.note?.trim().match(/^([^:：\n]{1,80})[:：]([\s\S]+)$/);
    if (spoken && cast.has(spoken[1].trim()) && spoken[2].trim().length <= 400 && spoken[2].trim()) {
      const speaker = spoken[1].trim(), line = spoken[2].trim();
      cut.line = speaker + "：" + line;
      actions.push({ who:speaker, line, do:"说话", at:start, seconds:duration });
    } else if (take?.note) notes.push("第 " + (i+1) + " 镜的备注未识别为角色对白，保留在原工程。");
    return cut;
  });
  for (const a of source?.actions ?? []) {
    if (a.do === "说话" || !cast.has(a.who) || (a.face && !cast.has(a.face)) ||
        seconds(a.at+a.seconds) > cursor || actions.some(b => b.who === a.who && seconds(b.at+b.seconds)>a.at && b.at<seconds(a.at+a.seconds))) continue;
    if (a.do === "停下" && !actions.some(b => b.who === a.who && b.at < a.at)) continue;
    actions.push(a);
  }
  const plan: DirectorPlan = {
    version:1, title: (source?.title || title?.trim() || "白模预演").slice(0,120),
    setting:source?.setting || (doc.objects.filter(o => !/person/i.test(o.asset.shape ?? "")).map(o=>o.name).join("、").slice(0,1500) || "白模舞台"),
    format:doc.film?.format ?? "16:9", duration:cursor, cast:[...cast.values()], shots,
    actions:actions.sort((a,b) => a.at-b.at),
  };
  return { plan, notes };
}

// Scan the authored path at output frame resolution; only render additional
// extrema, not every intermediate pose. Unmodelled motion still needs review.
function motionFrames(camera: SceneCamera, required: number[]) {
  const first = required[0], last = required.at(-1)!;
  const take = getCameraShotAt(camera, first/fps);
  const frames = new Set(required);
  if (!take) return required;
  for (const key of take.keys ?? []) frames.add(Math.max(first, Math.min(last, Math.round((take.start + key.at*(take.end-take.start))*fps))));
  if (take.path || take.aimEnd || take.keys?.length) {
    const extrema: { value: number; at: number }[] = [];
    for (let i = first; i <= last; i++) {
      const {position:p,target:t,focalLength:l} = sampleSceneCamera(camera,i/fps);
      [p.x,p.y,p.z,t.x,t.y,t.z,l,Math.hypot(p.x-t.x,p.y-t.y,p.z-t.z)].forEach((n,j)=>{
        for (const sign of [0,1]) {
          const k = 2*j+sign, value = sign ? -n : n;
          if (!extrema[k] || extrema[k].value < value) extrema[k] = { value, at:i };
        }
      });
    }
    for (const m of extrema) frames.add(m.at);
  }
  return [...frames].sort((a,b) => a-b);
}

export async function sampleProgram(view: Viewport, doc: SceneDocument, program: ProgramPlan, title?: string,
  source?: DirectorPlan, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const { plan, notes } = currentPlan(doc,program,title,source);
  const targets: { shot:number; frames:number[] }[] = reviewFrames(plan, fps);
  const frames: { shot:number; frame:number; url:string }[] = [];
  const evidence: (Measurement & { shot:number; frame:number })[] = [];
  const original = view.getWorldSeconds(), animationBase = performance.now()/1000;
  const actualDuration = countVideoFrames(program, true) / fps;
  if ((program.rehearsalTail ?? 0) > 1 / fps) {
    notes.push("演绎时间轴在末镜后还有 " + seconds(program.rehearsalTail!) + " 秒未覆盖，复核和整片导出均以最后一个有效镜头为止。");
  }
  const canvas = document.createElement("canvas");
  setFilmFormat(plan.format);
  view.beginCaptureBatch();
  try {
    for (const {shot,frames:required} of targets) {
      const segment = program.segments[shot-1];
      const camera = program.cameras.find(c => c.id === segment.cameraId)!;
      const focus = plan.shots[shot-1].who;
      const subjects = people(doc).filter(o => focus ? o.name === focus : plan.cast.some(c=>c.name===o.name));
      for (const frame of motionFrames(camera,required)) {
        signal?.throwIfAborted();
        const time = frame/fps;
        view.seekPerformance(program.range.start + time, "end");
        await view.whenReady();
        signal?.throwIfAborted();
        const pose = view.getCameraPose(camera.id) ?? getCameraShotAt(camera,time)?.frame ?? camera.frame;
        await view.captureCanvas(pose, 640, canvas, animationBase+time);
        frames.push({shot, frame, url:canvas.toDataURL("image/jpeg",0.84)});
        const cast = subjects.map(o => {
          const action = plan.actions.find(a => a.who===o.name && time>=a.at && time<a.at+a.seconds);
          const standing = action?.do === "站着" || !doc.life?.tracks?.some(t=>t.enabled!==false && t.objectId===o.id);
          return { id:o.id, who:o.name, standing };
        });
        for (const m of view.measureFrame(pose,canvas.width,canvas.height,cast)) {
          evidence.push({shot,frame,...m});
        }
        await yieldToBrowser();
      }
    }
  } finally {
    view.endCaptureBatch();
    view.seekPerformance(original, "start");
    view.seekPerformance(original, "end");
  }
  return { fps, actualDuration, evidence, frames, notes, plan };
}
