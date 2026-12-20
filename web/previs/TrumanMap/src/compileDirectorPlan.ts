import { builtinAssets } from "./assetLibrary";
import { filmAspect, filmFormats, getCameraFocalLength, setFilmFormat, type FilmFormat } from "./cameraDocument";
import { createSceneDocument, type SceneDocument } from "./sceneDocument";
import { parseSceneDocument } from "./sceneValidation";
import { lineOverrun } from "./shotList";
import { planStageActs } from "./stageDirector";
import type { StageGeometry } from "./stageSeats";
import { planExplicitShots, tidyShotOverlaps } from "./stageShots";

export type DirectorPlan = {
  version: 1;
  title: string;
  setting: string;
  format: FilmFormat;
  duration: number;
  cast: { name: string; role?: string }[];
  actions: { who: string; do: string; at: number; seconds: number; to?: string; face?: string; line?: string }[];
  shots: { who?: string; size: string; angle: string; move: string; start: number; seconds: number; side?: string; line?: string }[];
};

/**
 * 输入须已通过导演计划校验。title 和 setting 留给画布展示，文字不会自动搭景。
 * scene 可传入独立的布景，geometry 可提供对应的场景几何。禁止合并已有机位或演绎轨。
 * 角色或动作无法创建时抛错，原生镜头降级等提示见 notes。此处不渲染、不写入画布。
 */
export function compileDirectorPlan(
  plan: DirectorPlan,
  options: { scene?: SceneDocument; geometry?: StageGeometry; blocking?: { who: string; at?: number[] }[] } = {},
): { document: SceneDocument; notes: string[] } {
  if (plan.version !== 1) throw new Error("仅支持导演计划版本 1");
  const scene = options.scene ? parseSceneDocument(options.scene) : createSceneDocument();
  if (scene.cameras?.length || scene.life?.tracks?.length || scene.life?.groups?.length || scene.life?.scenarios?.length) {
    throw new Error("布景已有机位或演绎，请传入仅含布景的副本或省略 scene");
  }
  scene.film = { format: plan.format };
  const rigged = builtinAssets.find(asset => asset.shape === "riggedPerson");
  const capsule = builtinAssets.find(asset => asset.shape === "person");
  if (!rigged || !capsule) throw new Error("缺少 TrumanMap 内置人物素材");
  const createId = () => crypto.randomUUID();
  const { geometry } = options;
  // 空台默认横向排开，给“走到对方身边”留出移动空间。外部布景交给原生调度找空位。
  const marks = new Map<string, number[]>();
  for (const {who, at} of options.blocking ?? []) {
    if (!at) continue;
    if (!options.scene || !plan.cast.some(member => member.name === who) || marks.has(who)
        || at.length !== 2 || !at.every(Number.isFinite)) throw new Error(`无效的演员标记 ${who}`);
    marks.set(who, at);
  }
  const cast = plan.cast.map((member, i) => {
    const mark = marks.get(member.name);
    // 当前引擎的 at 是参考物位置。freeNear 的首选站位在它的 (+0.9,+0.9) 处。
    if (mark) return { ...member, at: [mark[0]! - 0.9, mark[1]! - 0.9] };
    return !options.scene && plan.cast.length > 1
      ? { ...member, at: [-3 + i * 6 / (plan.cast.length - 1), 0] }
      : member;
  });
  const acts = planStageActs(scene, { cast, actions: plan.actions }, { rigged, capsule, createId, geometry });
  if (acts.skipped.length) throw new Error(acts.skipped.join("\n"));

  const aspect = filmFormats[plan.format];
  // A set's editor view shows the whole building. Establish the named
  // performers in a group shot, excluding furniture and template crowds.
  const performers = acts.document.objects.filter(o => plan.cast.some(c => c.name === o.name)
    && ["riggedPerson", "person"].includes(o.asset.shape ?? ""));
  let view = acts.document.view;
  if (performers.length && (!options.scene || plan.shots.some(shot => !shot.who && shot.size === "全景"))) {
    // 没有点名主体的全景取编辑视角，按演员初始站位和画幅留出边距。
    const positions = performers.map(object => object.position);
    const xs = positions.map(p => p.x), zs = positions.map(p => p.z);
    const x = (Math.min(...xs) + Math.max(...xs)) / 2;
    const z = (Math.min(...zs) + Math.max(...zs)) / 2;
    const fov = 40;
    const radius = Math.max(1.3, (Math.max(...xs) - x + 0.85) / aspect);
    const distance = radius / Math.tan(fov * Math.PI / 360);
    view = { position: { x, y: 1.3, z: Math.max(...zs) + distance }, target: { x, y: 1, z }, fov };
    if (!options.scene) acts.document.view = view;
  }
  // 原生取景函数读取模块级画幅。同步编译后还原编辑器原值，包括抛错路径。
  const previous = (Object.keys(filmFormats) as FilmFormat[]).find(key => filmFormats[key] === filmAspect);
  setFilmFormat(plan.format);
  try {
    const shots = planExplicitShots(acts.document, plan.shots, {
      createId, startAt: 0, geometry,
      view: { ...view, focalLength: getCameraFocalLength(view.fov ?? 50, aspect) },
    });
    const document = parseSceneDocument({ ...acts.document, cameras: tidyShotOverlaps(shots.cameras) });
    const notes = [...acts.notes, ...shots.notes];
    for (const [who, at] of marks) {
      const p = document.objects.find(o => o.name === who && ["riggedPerson", "person"].includes(o.asset.shape ?? ""))?.position;
      if (!p || Math.hypot(p.x - at[0]!, p.z - at[1]!) > 0.02) notes.push(`${who} 未落在指定标记上，请复核起点和周边障碍物`);
    }
    const cuts = (document.cameras ?? []).flatMap(c => c.shots ?? []).sort((a,b) => a.start - b.start);
    cuts.forEach((shot, i) => {
      const need = lineOverrun({start: shot.start, end: shot.end, shot});
      if (need) notes.push(`第 ${i + 1} 镜对白预计需要 ${need} 秒，可调整该镜时长或停顿`);
    });
    if (Math.abs(shots.end - plan.duration) > 0.001) notes.push(`镜头结束于 ${shots.end} 秒，计划时长 ${plan.duration} 秒`);
    if (acts.seconds > shots.end + 0.001) notes.push(`演绎持续至 ${acts.seconds} 秒，超出镜头范围`);
    return { document, notes };
  } finally {
    setFilmFormat(previous);
  }
}
