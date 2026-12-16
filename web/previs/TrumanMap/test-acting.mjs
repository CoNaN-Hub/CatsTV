import assert from "node:assert/strict";
import { test, after } from "node:test";
import { Group, Quaternion, Vector3 } from "three";
import { createServer } from "vite";

const vite = await createServer({
  root: import.meta.dirname, configFile: false,
  server: { middlewareMode: true, watch: null, hmr: false, ws: false },
  optimizeDeps: { noDiscovery: true, include: [] },
});
after(() => vite.close());
const { actSchema, applyActing, jointPosition: at } = await vite.ssrLoadModule("/src/acting.ts");
const { createRiggedPerson } = await vite.ssrLoadModule("/src/riggedPerson.ts");
const person = () => createRiggedPerson("#888888");
const row = (kind, options = {}) => ({ id: kind, actor: "a", start: 0, end: 2, kind, ...options });
const near = (a, b) => assert.ok(a.distanceTo(b) < 1e-6, a.toArray() + " vs " + b.toArray());
const rotation = n => n.getWorldQuaternion(new Quaternion());
function snapshot(root) {
  const reset = [];
  root.traverse(n => {
    const q = n.quaternion.clone(), p = n.position.clone();
    reset.push(() => { n.quaternion.copy(q); n.position.copy(p); });
  });
  return () => reset.forEach(fn => fn());
}

test("schema checks timing, references and numeric ranges", () => {
  for (const r of [row("bad"), row("wave", { start: 2 }), row("nod", { weight: 2 }),
    row("pass", { target: "b" }), row("hold"), row("hug", { target: "a" }), row("shake"),
    row("look", { point: [1, 2] }), row("leftFoot", { point: [0, Infinity, 0] })])
    assert.equal(actSchema.safeParse(r).success, false);
  assert.ok(actSchema.parse(row("rightFoot")));
});

test("world IK on rotated scaled parent, saturated reach and missing joints", () => {
  const a = person(), parent = new Group();
  parent.add(a);
  parent.rotation.y = .7;
  parent.scale.setScalar(1.4);
  parent.position.set(2, 3, 4);
  const roots = new Map([["a", a]]);
  const p = a.localToWorld(new Vector3(.31, 1.24, .3));
  applyActing([row("leftHand", { point: p.toArray() })], roots, 1);
  near(at(a, "leftHand"), p);
  applyActing([row("rightHand", { point: [90, 12, 56] })], roots, 1);
  const distance = at(a, "rightHand").distanceTo(at(a, "rightUpperArm"));
  assert.ok(distance > .66 && distance < .68);
  assert.equal(at(new Group(), "leftHand"), undefined);
});

test("foot anchors survive caller reset and release outside clip", () => {
  const a = person(), reset = snapshot(a), roots = new Map([["a", a]]);
  const p = at(a, "leftFoot"), rows = [row("leftFoot")];
  applyActing(rows, roots, 0);
  reset();
  a.position.x = .15;
  a.rotation.y = .15;
  applyActing(rows, roots, 1);
  near(at(a, "leftFoot"), p);
  assert.ok(rotation(a.getObjectByName("leftFoot")).angleTo(new Quaternion()) < 1e-6);
  reset();
  a.position.x = 1;
  applyActing([], roots, 3);
  applyActing(rows, roots, 0);
  near(at(a, "leftFoot"), p.add(new Vector3(1, 0, 0)));
});

test("posture, gaze, nod and wave layer over animation without restoring it", () => {
  const a = person(), roots = new Map([["a", a]]);
  const hand = at(a, "rightHand"), head = a.getObjectByName("head");
  const rows = [row("wave"), row("nod"), row("sad"), row("look", { point: [2, 1.6, 3] })];
  const reset = snapshot(a);
  applyActing(rows.filter(r => r.kind !== "nod"), roots, 1);
  const gaze = head.getWorldDirection(new Vector3());
  near(gaze, new Vector3(2, 1.6, 3).sub(at(a, "head")).normalize());
  reset();
  applyActing(rows, roots, 1);
  assert.ok(at(a, "rightHand").y > hand.y + .6);
  assert.ok(head.getWorldDirection(new Vector3()).y < gaze.y - .12);
  assert.ok(a.getObjectByName("chest").rotation.x > .1);
  const q = head.quaternion.clone();
  applyActing([], roots, 3);
  assert.ok(q.equals(head.quaternion));
});

for (const kind of ["shake", "lead", "hug", "support", "pass", "hold"]) test(kind, () => {
  const a = person(), b = person(), prop = new Group(), parent = new Group();
  parent.add(prop);
  parent.rotation.y = .45;
  parent.position.x = 3;
  if (kind === "lead" || kind === "support") b.position.x = -.72;
  else { b.position.z = kind === "hug" ? .3 : .55; b.rotation.y = Math.PI; }
  const roots = new Map([["a", a], ["b", b], ["p", prop]]);
  const r = row(kind, { target: kind === "hold" ? undefined : "b", prop: ["pass", "hold"].includes(kind) ? "p" : undefined });
  const before = snapshot(a), resetB = snapshot(b);
  const run = t => applyActing([actSchema.parse(r)], roots, t);
  run(1);
  if (kind === "shake" || kind === "lead" || kind === "pass")
    near(at(a, "rightHand"), at(b, kind === "shake" ? "rightHand" : "leftHand"));
  if (kind === "hug") for (const [self, partner] of [[a,b],[b,a]]) {
    for (const side of ["left","right"]) assert.ok(at(self, side+"Hand").distanceTo(at(partner,"chest")) < .24);
  }
  if (kind === "support") {
    assert.ok(at(a,"rightHand").distanceTo(at(b,"leftUpperArm")) < .22);
    assert.ok(at(b,"leftHand").distanceTo(at(a,"rightUpperArm")) < .09);
  }
  if (kind === "pass" || kind === "hold") {
    for (const t of [.2, 1.8]) {
      before();
      resetB();
      run(t);
      const hand = kind === "pass" && t > 1 ? b.getObjectByName("leftHand") : a.getObjectByName("rightHand");
      near(prop.getWorldPosition(new Vector3()), hand.getWorldPosition(new Vector3()));
      assert.ok(rotation(prop).angleTo(rotation(hand)) < 1e-6);
      assert.equal(prop.parent, parent);
    }
  }
});

test("pickup and placement require prop and point, fade is nonnegative", () => {
  for (const kind of ["pick", "place"]) {
    const fields = { prop: "p", point: [0, 1, 0], fade: .1 };
    assert.equal(actSchema.parse(row(kind, fields)).fade, .1);
    for (const invalid of [{ prop: undefined }, { point: undefined }, { fade: -.1 }, { fade: Infinity }])
      assert.equal(actSchema.safeParse(row(kind, { ...fields, ...invalid })).success, false);
  }
});

test("pick and place follow world path across resets, seeks and subsequent takeover", () => {
  const a = person(), parent = new Group(), p = new Group();
  parent.add(p);
  parent.position.set(4, 1, 3);
  parent.rotation.y = .7;
  parent.scale.setScalar(1.3);
  const source = new Vector3(-.3, 1.03, .17), dest = new Vector3(-.35, 1.05, .2);
  p.position.copy(parent.worldToLocal(source.clone()));
  const roots = new Map([["a", a], ["p", p]]);
  const reset = snapshot(a), resetProp = snapshot(parent);
  const pick = row("pick", { prop: "p", point: source.toArray() });
  const place = row("place", { prop: "p", start: 2, end: 4, point: dest.toArray(), fade: .2 });
  const hold = row("hold", { prop: "p", side: "left", start: 6, end: 7 });
  function sample(t, rows = [hold, place, pick]) {
    reset();
    resetProp();
    applyActing(rows, roots, t);
    return p.getWorldPosition(new Vector3());
  }
  near(sample(5), dest);
  near(sample(0), source);
  near(sample(.6), source);
  near(at(a, "rightHand"), source);
  const lifted = sample(1.25);
  near(lifted, at(a, "rightHand"));
  assert.ok(lifted.y > source.y + .04);
  near(sample(1.9999), sample(2));
  const halfway = sample(2.7);
  near(halfway, at(a, "rightHand"));
  assert.ok(halfway.distanceTo(dest) > .01);
  near(sample(3.5), dest);
  near(sample(4), dest);
  near(sample(6.5), at(a, "leftHand"));
  near(sample(8), source);
  near(sample(5), dest);
  near(sample(5, []), source);
  const next = { ...pick, id: "again", start: 6, end: 8, point: dest.toArray() };
  near(sample(6, [next, place]), dest);
  assert.ok(sample(7.6, [next, place]).y > dest.y);
  assert.equal(p.parent, parent);
});

test("generic gestures affect the intended joints and fade symmetrically in seconds", () => {
  const a = person(), roots = new Map([["a", a]]), reset = snapshot(a);
  const chest = a.getObjectByName("chest"), head = a.getObjectByName("head");
  function run(kind, time, options = {}) {
    reset();
    applyActing([actSchema.parse(row(kind, options))], roots, time);
  }
  run("bow", 1);
  assert.ok(chest.rotation.x > .6 && head.rotation.x > .15);
  run("bow", 2);
  assert.ok(Math.abs(chest.rotation.x) < 1e-6);
  run("talk", .1);
  const wrist = at(a, "rightHand");
  run("talk", .55);
  assert.ok(wrist.distanceTo(at(a, "rightHand")) > .03);
  for (const side of ["left", "right"]) {
    run("turnBack", 1.3, { side });
    const view = head.getWorldDirection(new Vector3());
    assert.ok(view.z < 0 && view.x * (side === "left" ? 1 : -1) > 0);
    assert.ok(a.quaternion.equals(new Quaternion()));
  }
  for (const [t, scale] of [[0,0],[.2,.5],[.4,1],[1.8,.5],[2,0]]) {
    run("sad", t, { fade: .4, weight: .8 });
    assert.ok(Math.abs(chest.rotation.x - .22*.8*scale) < 1e-6);
  }
});

test("near-zero IK reach respects elbow and knee flexion, repeated layers stay bounded", () => {
  const a = person(), roots = new Map([["a", a]]);
  for (const [upper, mid, end, max] of [["leftUpperArm","leftForeArm","leftHand",150],
    ["rightThigh","rightShin","rightFoot",145]]) {
    const start = at(a, upper);
    applyActing([row(end, { point: start.toArray() })], roots, 1);
    const angle = at(a, mid).sub(start).angleTo(at(a, end).sub(at(a, mid))) * 180 / Math.PI;
    assert.ok(angle <= max + 1e-5 && angle >= max - .01, String(angle));
  }
  applyActing(Array.from({length: 8}, (_, i) => row("bow", { id: String(i) })), roots, 1);
  assert.ok(Math.abs(a.getObjectByName("chest").rotation.x - .85) < 1e-6);
  assert.ok(Math.abs(a.getObjectByName("head").rotation.x - .85) < 1e-6);
});
