import assert from "node:assert/strict";
import { after, test } from "node:test";
import { Group, Scene, Vector3 } from "three";
import { createServer } from "vite";

const server = await createServer({
  root: import.meta.dirname, configFile: false,
  server: { middlewareMode: true, watch: null, hmr: false, ws: false },
  optimizeDeps: { noDiscovery: true, include: [] },
});
after(() => server.close());
const { performanceAnimationTrackSchema, performanceToolTrackSchema, validatePerformanceReferences } = await server.ssrLoadModule("/src/performanceDocument.ts");
const { createWorldObjectAnimation } = await server.ssrLoadModule("/src/worldObjectAnimation.ts");

function clip(id, start, duration, fields) {
  return { id, name: id, start, sourceDuration: duration, sourceIn: 0, sourceOut: duration, rate: 1, ...fields };
}
function move(id, start, duration, end, fields = {}) {
  return clip(id, start, duration, { kind: "move", points: [[0, 0, 0], [end, 0, 0]], ...fields });
}
function setup(t, child, carrier, parentX = 0) {
  const scene = new Scene(), parent = new Group();
  parent.position.x = parentX;
  scene.add(parent);
  const models = new Map([["child", new Group()], ["carrier", new Group()]]);
  parent.add(models.get("child"));
  scene.add(models.get("carrier"));
  scene.updateMatrixWorld(true);
  const objects = [...models.keys()].map(id => ({ id, visible: true, asset: { id }, position: { x: 0, y: 0, z: 0 } }));
  const tracks = [child, carrier].map((clips, i) => {
    const id = objects[i].id;
    const input = performanceAnimationTrackSchema.parse({ id, objectId: id, controller: "object", clips });
    return performanceToolTrackSchema.parse({ ...input, points: [[0, 0, 0]] });
  });
  validatePerformanceReferences(tracks, objects);
  const animation = createWorldObjectAnimation(scene);
  t.after(() => animation.dispose());
  animation.sync({ objects }, tracks, models);
  animation.setClock(0, 0);
  function at(time, expected, attached = false) {
    animation.render(time, true);
    assert.deepEqual(animation.getErrors(), []);
    const actual = models.get("child").getWorldPosition(new Vector3());
    assert.ok(actual.distanceTo(new Vector3(...expected)) < 1e-6, time + "s " + actual.toArray() + " vs " + expected);
    assert.equal(animation.getAttachedIds().has("child"), attached);
  }
  return { at, animation, models };
}
const ride = clip("ride", 1, 2, { kind: "attach", targetId: "carrier", keepWorld: true, detachAtEnd: true });

test("move / attach / hold / relative move / reattach supports random seek and snapshots", t => {
  const { at, animation } = setup(t, [
    move("walk", 0, 1, 3), ride, move("leave", 4, 1, 4, { relative: true }),
    { ...ride, id: "again", start: 5 },
  ], [move("drive", 0, 10, 20)], 12);
  at(8, [15, 0, 0]);
  at(1, [3, 0, 0], true);
  at(2, [5, 0, 0], true);
  const saved = animation.snapshot();
  at(3, [7, 0, 0]);
  at(3.5, [7, 0, 0]);
  at(4.5, [9, 0, 0]);
  at(6, [13, 0, 0], true);
  animation.reset();
  assert.equal(animation.restore(saved), true);
  at(4, [7, 0, 0]);
  at(0, [0, 0, 0]);
});
test("rotating target carries offset and orientation through release", t => {
  const { at, models } = setup(t, [move("approach", 0, 1, 2), ride], [
    clip("turn", 1, 2, { kind: "transform", keyframes: [{ time: 0, rotation: [0, 0, 0] }, { time: 2, rotation: [0, 90, 0] }] }),
  ]);
  at(4, [0, 0, -2]);
  assert.ok(Math.abs(models.get("child").rotation.y - Math.PI / 2) < 1e-6);
  at(2, [Math.SQRT2, 0, -Math.SQRT2], true);
});
test("source trims, rate, easing and curved path", t => {
  const { at } = setup(t, [
    move("trim", 0, 4, 16, { sourceIn: 1, sourceOut: 3, rate: 2, easing: "easeIn" }),
    move("bend", 2, 2, 0, { points: [[0, 0, 0], [1, 1, 0], [2, 0, 0]], curve: "catmullRom" }),
  ], [move("drive", 0, 1, 1)]);
  at(0, [1, 0, 0]);
  at(0.5, [4, 0, 0]);
  at(1, [9, 0, 0]);
  at(3, [1, 1, 0]);
  at(4, [2, 0, 0]);
});
test("legacy attachment stays attached after end and tracks eased transforms", t => {
  const { at } = setup(t, [clip("seat", 0, 1, { kind: "attach", targetId: "carrier", position: [2, 0, 0] })], [
    clip("drive", 0, 4, { kind: "transform", keyframes: [{ time: 0, position: [0, 0, 0], easing: "easeOut" }, { time: 4, position: [8, 0, 0] }] }),
  ]);
  at(2, [8, 0, 0], true);
});
test("reject conflicting offsets and navigation-only track with direct motion", () => {
  const track = { id: "a", objectId: "a", controller: "object", clips: [{ ...ride, position: [1, 0, 0] }] };
  assert.equal(performanceAnimationTrackSchema.safeParse(track).success, false);
  assert.equal(performanceAnimationTrackSchema.safeParse({ ...track, controller: undefined, clips: [move("a", 0, 1, 1, { relative: true })] }).success, false);
});

test("early handoff freezes a moving carrier at the new clip start", t => {
  const { at } = setup(t, [
    move("walk", 0, 1, 3), { ...ride, detachAtEnd: false },
    move("leave", 2, 1, 3, { relative: true }),
  ], [move("drive", 0, 10, 20)]);
  at(5, [8, 0, 0]);
  at(2, [5, 0, 0]);
  at(1.5, [4, 0, 0], true);
});
test("live carrier boundary samples survive restore and clear on reset", t => {
  const { at, models, animation } = setup(t, [ride], [{ ...move("off", 0, 1, 1), enabled: false }]);
  const target = models.get("carrier");
  target.position.x = 3;
  at(1, [0, 0, 0], true);
  target.position.x = 5;
  at(2, [2, 0, 0], true);
  target.position.x = 7;
  at(3, [4, 0, 0]);
  const saved = animation.snapshot();
  target.position.x = 11;
  at(4, [4, 0, 0]);
  animation.reset();
  at(1, [0, 0, 0], true);
  animation.restore(saved);
  at(5, [4, 0, 0]);
});
