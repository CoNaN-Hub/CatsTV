import { asset, part } from "./assetModelParts";
import { builtinAssets } from "./assetLibrary";
import { easternAssets } from "./easternAssets";
import { getCharacterAnimation } from "./characterAnimations";
import { getSceneLife } from "./lifeDocument";
import type { PerformanceClip } from "./performanceClips";
import { createSceneDocument, createSceneObject, type SceneAsset, type SceneCamera, type SceneDocument } from "./sceneDocument";
import { parseSceneDocument } from "./sceneValidation";
import { getSceneTime } from "./worldTime";

const xyz = (x: number, y: number, z: number) => ({ x, y, z });

/** 《归来》——仅用本地几何和内置骨骼动作，三段镜头共十二秒。 */
export function createSample(): SceneDocument {
  const scene = createSceneDocument();
  const place = (source: SceneAsset, name: string, x: number, z: number, yaw = 0, scale = 1, height = 0) => {
    const item = createSceneObject(source, xyz(x, height, z));
    item.name = name;
    item.rotation.y = yaw;
    item.scale = xyz(scale, scale, scale);
    item.gravityEnabled = false;
    scene.objects.push(item);
    return item;
  };
  const prop = (key: string) => easternAssets.find(a => a.id === "easternCn" + key)!;

  // 一整块可挪动的青石地坪，人物动线两侧留出反打空间。
  const tiles = ["#aaaba3", "#b4b3a9", "#b0b0a7", "#b9b7ac"];
  const paving = asset("courtyardPaving", "院中青石板", "中式", "建筑", [
    part("灰缝", "box", "#737668", [0, 0.02, 0], [15.6, 0.04, 10.8]),
    ...Array.from({ length: 117 }, (_, i) => part("青石板", "box", tiles[(i * 3 + Math.floor(i / 9)) % tiles.length]!,
      [(i % 13 - 6) * 1.2, 0.045, (Math.floor(i / 13) - 4) * 1.2], [1.185, 0.01, 1.185])),
  ]);
  place(paving, "青石院落", 0, 0, 0, 1, -0.046);
  place(prop("CourtyardHouse"), "正厅", 0, -5.7);
  for (const side of [-1, 1]) {
    place(prop("CourtyardHouse"), side < 0 ? "西厢" : "东厢", side * 7.7, -0.55, -side * 90);
    place(prop("Lantern"), "檐下灯", side * 1.42, -3.44, 0, 0.62, 2.23);
    place(prop("LotusPot"), "荷花", side * 1.86, -2.85, 0, 0.87);
    place(prop("BambooGrove"), "翠竹", side * 3.62, -3.3, side * 28, 1.03);
    place(prop("WaterJar"), "水缸", side * 4.86, -1.83);
    place(prop("Pine"), "老松", side * 4.71, -5.4, side * 38, side < 0 ? 1.3 : 1.12);
    place(prop("BambooGrove"), "翠竹", side * 5.04, 2.35, side * 70);
  }
  const person = builtinAssets.find(a => a.shape === "riggedPerson")!;
  const traveler = place(person, "阿远", -4.5, 0, 90);
  const host = place(person, "阿宁", 1.5, 0, -90, 0.96);
  traveler.color = "#28788d";
  host.color = "#cd5633";

  function pose(name: string, start: number, end: number, target: string, animation = "cc0Idle"): PerformanceClip {
    const duration = getCharacterAnimation(animation)!.duration;
    return { id: crypto.randomUUID(), name, kind: "pose", start, sourceDuration: duration,
      sourceIn: 0, sourceOut: duration, rate: duration / (end - start), animation, target };
  }
  scene.life = {
    ...getSceneLife(), enabled: true, running: true,
    tracks: [
      { id: "arrival", objectId: traveler.id, name: traveler.name, points: [[-4.5, 0, 0], [-0.42, 0, 0]], mode: "path",
        clips: [
          { id: "cross", name: "走进院子", kind: "move", start: 0, sourceDuration: 3.5, sourceIn: 0, sourceOut: 3.5,
            rate: 1, mode: "path", points: [[-4.5, 0, 0], [-0.42, 0, 0]] },
          pose("说：这盏灯，你还留着？", 3.5, 7, host.id, "cc0Talk"),
          pose("听她回答", 7, 11.5, host.id),
        ] },
      { id: "waiting", objectId: host.id, name: host.name, points: [[1.5, 0, 0]], mode: "path",
        clips: [
          pose("在院中等候", 0, 3.5, traveler.id),
          pose("听他说话", 3.5, 7, traveler.id),
          pose("说：你说过，灯亮着，就认得路。", 7, 11.5, traveler.id, "cc0Talk"),
        ] },
    ],
  };

  // 三台机位始终在两人连线同一侧。首镜随阿远右移，反打保留前景肩线。
  const wide = { position: xyz(-1.4, 2.2, 7.8), target: xyz(-1.45, 1.28, 0), focalLength: 32 };
  const left = { position: xyz(2.72, 1.55, 0.76), target: xyz(0.06, 1.34, 0), focalLength: 61 };
  const right = { position: xyz(-1.64, 1.57, 0.76), target: xyz(1.02, 1.32, 0), focalLength: 61 };
  const cameras: SceneCamera[] = [
    { id: "cam-a", name: "分镜·庭院双人", frame: wide, shots: [
      { id: "intro", start: 0, end: 3.5, frame: wide, path: [wide.position, xyz(0.42, 1.6, 5.1)], aimEnd: xyz(0.54, 1.08, 0), easing: "smooth" },
    ] },
    { id: "cam-b", name: "分镜·阿远", frame: left, shots: [
      { id: "question", start: 3.5, end: 7, frame: left, note: "阿远：这盏灯，你还留着？" },
    ] },
    { id: "cam-c", name: "分镜·阿宁", frame: right, shots: [
      { id: "reply", start: 7, end: 12, frame: right, note: "阿宁：你说过，灯亮着，就认得路。", easing: "smooth",
        path: [right.position, xyz(-1.38, 1.54, 0.69)], aimEnd: xyz(1.08, 1.37, 0) },
    ] },
  ];
  scene.cameras = cameras;
  scene.film = { format: "16:9" };
  scene.display = { axesVisible: false, shadowsEnabled: true };
  scene.time = { ...getSceneTime(scene), date: "2026-09-01", hour: 16, paused: true };
  scene.weather = { condition: "clear", timeOfDay: "day", intensity: 0.12, wind: 0.1,
    lighting: { sunAzimuth: 135, sunElevation: 41, sunColor: "#ffe0b9", ambientColor: "#dce7ff" } };
  scene.view = { position: xyz(-2.35, 4.58, 8.66), target: xyz(-0.60, 0.23, -0.84), fov: 47 };
  return parseSceneDocument(scene);
}
