import assert from "node:assert/strict";
import { after, test } from "node:test";
import { BoxGeometry, Group, Mesh, PerspectiveCamera, Vector3 } from "three";
import { createServer } from "vite";

const server = await createServer({
  root: import.meta.dirname, configFile: false,
  server: { middlewareMode: true, watch: null, hmr: false, ws: false },
  optimizeDeps: { noDiscovery: true, include: [] },
});
after(() => server.close());
const { diagnose, recommend, follow } = await server.ssrLoadModule("/src/coverageP1.ts");
const { createRiggedPerson } = await server.ssrLoadModule("/src/riggedPerson.ts");
const box = (x, y, z) => new Mesh(new BoxGeometry(x, y, z));
function scene() {
  const camera = new PerspectiveCamera(45, 16 / 9, .01, 100);
  camera.position.set(0, 1, 6);
  const actor = box(1, 2, 1);
  actor.position.y = 1;
  return { camera, actor, roots: new Map([["A", actor]]) };
}

test("native skeleton tracks multiple moving parts in world space", () => {
  const { roots, camera } = scene();
  const actor = createRiggedPerson("#ffffff");
  roots.set("A", actor);
  const parent = new Group();
  parent.position.x = .4;
  parent.add(actor);
  for (const name of ["leftHand", "rightFoot"]) {
    const marker = box(.04, .04, .04);
    actor.getObjectByName(name).getWorldPosition(marker.position);
    roots.set(name, marker);
  }
  const check = () => diagnose(roots, camera, ["A"]).filter(x => x.kind === "penetration");
  assert.ok(check().some(x => x.part === "左手" && x.otherId === "leftHand"));
  assert.ok(check().some(x => x.part === "右脚" && x.message.includes("穿模")));
  actor.getObjectByName("leftHand").position.x += 1;
  assert.ok(!check().some(x => x.part === "左手"));
});

test("contact, overlap, separation and hidden objects", () => {
  const { roots, camera } = scene();
  const floor = box(5, .2, 5);
  roots.set("B", floor);
  const check = () => diagnose(roots, camera, ["A", "B", "A"]).filter(x => ["contact", "penetration"].includes(x.kind)).map(x => x.kind);
  floor.position.y = -.1;
  assert.deepEqual(check(), ["contact"]);
  floor.position.y = -.05;
  assert.deepEqual(check(), ["penetration"]);
  floor.position.y = -.3;
  assert.deepEqual(check(), []);
  floor.position.y = 0;
  floor.visible = false;
  assert.deepEqual(check(), []);
});

test("nearest blocker only, no self or background occlusion, offscreen", () => {
  const { roots, camera, actor } = scene();
  for (const z of [-2, 2, 3]) {
    const screen = box(.4, .15, .1);
    screen.position.set(0, 1, z);
    roots.set(String(z), screen);
  }
  const check = () => diagnose(roots, camera, ["A"]);
  assert.deepEqual(check().map(x => [x.kind, x.otherId]), [["occlusion", "3"]]);
  roots.get("3").visible = roots.get("2").visible = false;
  assert.deepEqual(check(), []);
  actor.position.z = 8;
  assert.ok(check().every(x => x.kind === "offscreen") && check().length);
});

test("portrait framing avoids wall, ranks candidates and preserves input", () => {
  const { roots, camera } = scene();
  camera.aspect = 9 / 16;
  camera.updateProjectionMatrix();
  const wall = box(1, 4, .1);
  wall.position.set(0, 1, 1);
  roots.set("wall", wall);
  const shots = recommend(roots, camera, ["A"]);
  assert.ok(shots.length >= 3 && shots.every((s, i) => !i || s.score <= shots[i-1].score));
  const best = shots[0];
  assert.deepEqual(camera.position.toArray(), [0, 1, 6]);
  camera.position.fromArray(best.position);
  camera.lookAt(...best.target);
  assert.deepEqual(diagnose(roots, camera, ["A"]), []);
  for (const x of [-.5, .5]) for (const y of [0, 2]) for (const z of [-.5, .5]) {
    const p = new Vector3(x, y, z).project(camera);
    assert.ok(Math.max(Math.abs(p.x), Math.abs(p.y)) <= .841);
  }
});

test("axis continuity through neutral frame and independent runs", () => {
  const { roots, camera, actor } = scene();
  actor.position.x = -1;
  const b = actor.clone();
  b.position.x = 1;
  roots.set("B", b);
  const ids = ["A", "B"];
  const state = {};
  const crossings = () => diagnose(roots, camera, ids, state).filter(i => i.kind === "axis").length;
  assert.equal(crossings(), 0);
  const shots = recommend(roots, camera, ids);
  assert.ok(shots.length && shots.every(s => s.position[2] > 0));
  camera.position.z = 0;
  assert.equal(crossings(), 0);
  camera.position.z = -5;
  assert.equal(crossings(), 1);
  assert.equal(crossings(), 0);
  assert.ok(!diagnose(roots, camera, ids, {}).some(i => i.kind === "axis"));
});

test("follow translates both eye and target, missing selection returns no shot", () => {
  const { roots, camera, actor } = scene();
  const first = follow(roots, camera, ["A"]);
  actor.position.x += 2;
  const second = follow(roots, camera, ["A"], first);
  for (const key of ["position", "target"]) assert.deepEqual(second[key], [2, ...first[key].slice(1)]);
  assert.deepEqual(recommend(roots, camera, ["missing"]), []);
  assert.equal(follow(roots, camera, []), undefined);
});

test("two subjects moving past the initial camera keep their framing side", () => {
  const { roots, camera, actor } = scene();
  actor.position.x = -1;
  const b = actor.clone();
  b.position.x = 1;
  roots.set("B", b);
  const ids = ["A", "B"];
  const first = follow(roots, camera, ids);
  actor.position.z = b.position.z = 10;
  const next = follow(roots, camera, ids, first);
  assert.ok(next.position[2] > 10);
  assert.ok(Math.abs(next.position[2] - first.position[2] - 10) < 1e-9);
});
