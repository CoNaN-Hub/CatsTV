import assert from "node:assert/strict";
import { createServer } from "vite";
import { Group, Quaternion, Vector3 } from "three";

const server = await createServer({ configFile: false, server: { middlewareMode: true, hmr: false, watch: null }, optimizeDeps: { noDiscovery: true } });
try {
  const { createLifeObject } = await server.ssrLoadModule("/src/lifeObjectVisual.ts");
  const { sampleLifeClip } = await server.ssrLoadModule("/src/lifeClipSample.ts");
  const { createRiggedPerson } = await server.ssrLoadModule("/src/riggedPerson.ts");
  const base = { sourceDuration: 2, sourceIn: 0, sourceOut: 2, rate: 1 };
  const move = { ...base, id: "walk", kind: "move", start: 0, points: [[0,0,0], [1,0,0], [3,0,0]] };
  const pose = { ...base, id: "pose", kind: "pose", start: 2, sourceIn: 0.5, rate: 2,
    motion: { keyframes: [
      { time: 0, rotations: { head: [0,0,0] }, hipsOffset: [0,0,0] },
      { time: 2, rotations: { head: [0,120,0] }, hipsOffset: [0,-0.4,0] },
    ] } };
  const clips = [move, pose, { ...move, id: "back", start: 2.75 },
    { ...base, id: "library", kind: "pose", start: 4.75, animation: "cc0Interact" }];
  const make = () => createLifeObject(createRiggedPerson("#ffffff"), 0, 7);
  const player = make();
  function read(p) {
    const result = [];
    p.group.traverse(node => {
      if (node.isBone) result.push({ q: node.quaternion.clone(), p: node.position.clone() });
    });
    assert.equal(result.length, 24);
    return result;
  }
  function compare(actual, expected) {
    actual.forEach(({q,p}, i) => {
      assert.ok(q.clone().normalize().angleTo(expected[i].q.clone().normalize()) < 1e-6, 'rotation ' + i);
      assert.ok(p.distanceTo(expected[i].p) < 1e-6, 'position ' + i);
    });
  }
  function seek(id, t, p = player) {
    p.sampleClip(sampleLifeClip(clips, id, t));
    return read(p);
  }
  for (const [prev, end, next] of [["walk",2,"pose"], ["pose",0.75,"back"], ["back",2,"library"]]) {
    const from = seek(prev, end);
    compare(seek(next, 0), from);
    const sample = sampleLifeClip(clips, next, 0.09);
    if (next === "pose") assert.equal(sample.pose.motion.time, 0.5 + 2 * 0.09);
    player.sampleClip({ pose: sample.pose, weight: 1 });
    const to = read(player);
    assert.ok(from.some(({q}, i) => q.angleTo(to[i].q) > 0.1));
    const mid = seek(next, 0.09);
    compare(mid, from.map(({q,p}, i) => ({
      q: new Quaternion().slerpQuaternions(q, to[i].q, 0.5),
      p: new Vector3().lerpVectors(p, to[i].p, 0.5),
    })));
    const saved = player.snapshot();
    seek("library", 0.5);
    player.restore(saved);
    compare(read(player), mid);
    const fresh = make();
    compare(seek(next, 0.09, fresh), mid);
    fresh.dispose();
    for (const t of [0,0.01,0.04,0.09,0.25,0.4]) seek(next,t);
    compare(seek(next,0.09),mid);
    console.log(prev, "->", next, "blend, snapshot and seek passed");
  }
  player.dispose();
  const rig = new Group();
  rig.name = "capsuleRig";
  for (const name of ["capsuleHips", "capsuleHead", "capsuleTorso", "capsuleLeg"]) {
    const joint = new Group();
    joint.name = name;
    rig.add(joint);
  }
  const capsule = createLifeObject(rig, 0, 7);
  const hips = rig.getObjectByName("capsuleHips");
  capsule.sampleClip(sampleLifeClip(clips, "walk", Infinity));
  const endY = hips.position.y;
  capsule.sampleClip(sampleLifeClip(clips, "pose", 0.09));
  assert.ok(Math.abs(hips.position.y - (endY - 0.136) / 2) < 1e-6);
  capsule.sampleClip(sampleLifeClip(clips, "library", 0.8));
  capsule.sampleClip(sampleLifeClip(clips, "pose", 0.09));
  assert.ok(Math.abs(hips.position.y - (endY - 0.136) / 2) < 1e-6);
  capsule.dispose();
  assert.equal(hips.position.y, 0);
  console.log("capsule gait, pose, seek and dispose passed");
} finally {
  await server.close();
}
