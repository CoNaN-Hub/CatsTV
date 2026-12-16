import assert from "node:assert/strict";
import { after, test } from "node:test";
import { Group, Vector3, Raycaster } from "three";
import { readFileSync } from "node:fs";
import { compileScript, parse } from "vue/compiler-sfc";
import { effectScope } from "vue";
import { createServer } from "vite";
const server = await createServer({root:import.meta.dirname,configFile:false,plugins:[{
  name:"rig-editor-test",
  resolveId(id){ if(id==="/src/rig-editor-test.ts") return import.meta.dirname+id; },
  load(id) {
    if(!id.endsWith("/src/rig-editor-test.ts")) return;
    const filename=id.replace("rig-editor-test.ts","assetRigEditor.vue");
    return compileScript(parse(readFileSync(filename,"utf8"),{filename}).descriptor,{id:"rig-editor-test"}).content;
  }
}],server:{middlewareMode:true,watch:null,hmr:false,ws:false},optimizeDeps:{noDiscovery:true,include:[]}});
after(()=>server.close());
const load = name=>server.ssrLoadModule("/src/"+name+".ts");
const { applyParts,partSchema } = await load("componentsP1");
const { builtinAssets } = await load("assetLibrary");
const { createModelGroup } = await load("modelGeometry");
const { createRiggedPerson } = await load("riggedPerson");
const model = id=>createModelGroup(builtinAssets.find(a=>a.id===id).model,undefined,true);
const world = node=>node.getWorldPosition(new Vector3());
const near = (a,b,tolerance=1e-6)=>assert.ok(a.distanceTo(b)<tolerance, a.toArray()+" vs "+b.toArray());
const row = (kind,fields={})=>partSchema.parse({kind,id:kind,actor:"a",start:0,end:2,...fields});

test("real doorway clears the aperture and the glass moves with its hinge",()=>{
  const door=model("p1Door"), roots=new Map([["a",door]]);
  const ray=new Raycaster(new Vector3(0,1.3,2),new Vector3(0,0,-1));
  const glass=door.getObjectByName("door0_glass");
  assert.ok(glass.material.transparent && !glass.material.depthWrite);
  assert.ok(ray.intersectObject(door).length);
  applyParts([row("door",{value:90})],roots,2);
  assert.equal(ray.intersectObject(door).length,0);
});
test("vehicle pivots, closing, wheel travel and interior",()=>{
  const car=model("p1Car");
  applyParts([row("door"),row("door",{start:1,value:0}),row("wheel",{value:180})],new Map([["a",car]]),2);
  assert.equal(car.getObjectByName("door0").rotation.y,0);
  assert.ok(Math.abs(car.getObjectByName("wheel1_1").rotation.x-Math.PI)<1e-6);
  assert.ok(car.getObjectByName("seatPad") && car.getObjectByName("windshield").material.transparent);
});
test("board under transformed parents, ride, then release to a fixed world point",()=>{
  const a=new Group(),car=model("p1Car"),p=new Group();
  p.position.x=8; p.rotation.y=.7; p.add(a);
  car.rotation.y=1; car.scale.setScalar(2);
  const roots=new Map([["a",a],["v",car]]);
  const rows=[row("board",{target:"v",value:1}),row("exit",{start:5,end:6,point:[3,0,4]})];
  for (const time of [4,1,4,5.5,7]) {
    a.position.set(0,0,0); a.quaternion.identity();
    car.position.x=time;
    applyParts(rows,roots,time);
    const seat=world(car.getObjectByName("seat1"));
    near(world(a),time===7?new Vector3(3,0,4):time===5.5?seat.lerp(new Vector3(3,0,4),.5):time===1?world(p).lerp(seat,.5):seat);
  }
});
test("native skeleton sits and reaches both steering grips",()=>{
  const a=createRiggedPerson("#abcdef"),car=model("p1Car");
  applyParts([row("seat",{target:"v"}),row("grip",{target:"v"}),row("grip",{target:"v",value:1})],new Map([["a",a],["v",car]]),1);
  near(world(a.getObjectByName("hips")),new Vector3(.44,.66,-.06));
  for(const [i,side] of ["left","right"].entries()) near(world(a.getObjectByName(side+"Hand")),world(car.getObjectByName("grip"+i)),.015);
});
test("platform uses animated base, supports local override and missing targets",()=>{
  const a=new Group(),v=model("p1Platform");
  v.position.set(5,3,2);
  const roots=new Map([["a",a],["v",v]]);
  applyParts([row("platform",{target:"v"}),row("lift",{actor:"v",value:4})],roots,1);
  near(world(a),new Vector3(5,5.2,2));
  applyParts([row("seat",{target:"v",point:[1,2,3]})],roots,2);
  near(world(a),new Vector3(6,7,5));
  applyParts([row("seat",{target:"missing"})],roots,2);
  near(world(a),new Vector3(6,7,5));
  assert.throws(()=>row("grip",{point:[0]}));
});

test("room has two walkable levels, stairwell, glass and a clear open entrance",()=>{
  const room=model("p1Room");
  const front=new Raycaster(new Vector3(0,1,5),new Vector3(0,0,-1),0,2);
  assert.ok(front.intersectObject(room).length);
  applyParts([row("door",{value:90})],new Map([["a",room]]),2);
  assert.equal(front.intersectObject(room).length,0);
  assert.ok(room.getObjectByName("window").material.transparent);
  const down=(x,z)=>new Raycaster(new Vector3(x,7,z),new Vector3(0,-1,0)).intersectObject(room);
  assert.equal(down(0,0)[0].object.name,"upper");
  assert.ok(down(0,0).some(hit=>hit.object.name==="ground"));
  for(let i=0;i<16;i++) assert.equal(down(-3.15,2.85-i*.3)[0].object.name,"step"+(i+1));
});
test("chair seats a live skeleton, book passes between real hands",async()=>{
  const {applyActing}=await load("acting");
  const a=createRiggedPerson("#bac5d3"),b=createRiggedPerson("#bac5d3"),book=model("p1Book");
  b.position.z=.6;
  const roots=new Map([["a",a],["b",b],["chair",model("p1Chair")],["book",book]]);
  applyParts([row("seat",{target:"chair"})],roots,1);
  near(world(a.getObjectByName("hips")),new Vector3(0,.56,0));
  for(const [t,person,hand] of [[.2,a,"rightHand"],[1.8,b,"leftHand"]]){
    applyActing([{actor:"a",id:"pass",kind:"pass",target:"b",prop:"book",start:0,end:2}],roots,t);
    const palm=world(person.getObjectByName(hand)).lerp(world(person.getObjectByName(hand.replace("Hand","Fingers"))),.83);
    near(world(book.getObjectByName(hand==="leftHand"?"grip1":"grip0")),palm);
    assert.ok(world(book).distanceTo(world(person.getObjectByName(hand)))>.09);
  }
});
test("steer pivots both front axles before spin, moves steering grips and leaves rear axles straight",()=>{
  for(const reverse of [false,true]){
    const car=model("p1Car"),rows=[row("wheel",{value:90}),row("steer",{value:15})];
    applyParts(reverse?rows.reverse():rows,new Map([["a",car]]),2);
    for(const s of [1,-1]){
      const axle=t=>new Vector3(1,0,0).applyQuaternion(car.getObjectByName("wheel"+s+"_"+t).quaternion);
      near(axle(1),new Vector3(Math.cos(Math.PI/12),0,-Math.sin(Math.PI/12)));
      near(axle(-1),new Vector3(1,0,0));
    }
    near(world(car.getObjectByName("grip0")),new Vector3(.28,1.01,.36));
  }
});
test("editor splits duplicate named parts, persists pivots and anchors via live apply, and preserves sibling objects",async()=>{
  const {default:editor}=await load("rig-editor-test");
  const {createSceneDocument,createSceneObject}=await load("sceneDocument");
  const {applyPatch}=await load("livePatch");
  const {modelSchema}=await load("modelGeometry");
  const asset={...builtinAssets.find(a=>a.id==="p1Chair"),id:"custom"};
  asset.model={...asset.model,name:"custom"};
  const scene=createSceneDocument();
  const o=createSceneObject(asset,{x:2,y:0,z:0}), other=createSceneObject(asset,{x:0,y:0,z:0});
  scene.objects=[o,other];
  let next;
  const live={revision:{value:7},api:{run(req){
    assert.equal(req.op,"apply"); assert.equal(req.baseRevision,7);
    next=applyPatch(scene,JSON.parse(JSON.stringify(req.args)));
  }}};
  const scope=effectScope();
  try{
    const vm=scope.run(()=>editor.setup({actor:o.id,scene,live},{expose(){}}));
    vm.add(); vm.toggle(2); vm.toggle(3); vm.current.value.pivot=[0,0,0];
    vm.role.value="grip"; vm.add(); vm.current.value.pivot=[1,0,0]; vm.current.value.parent="door0";
    await vm.save();
    assert.ok(next,vm.message.value);
    const edited=next.objects[0].asset.model;
    assert.equal(next.objects[0].id,o.id);
    assert.equal(next.objects[1].asset.model.rig,undefined);
    const group=createModelGroup(edited,undefined,true);
    assert.equal(group.getObjectByName("door0").children.filter(n=>n.name==="leg").length,2);
    applyParts([row("door",{value:90})],new Map([["a",group]]),2);
    near(world(group.getObjectByName("grip0")),new Vector3(0,0,-1));
    assert.throws(()=>modelSchema.parse({...edited,rig:[...edited.rig,{...edited.rig[0],name:"door2"}]}));
  }finally{scope.stop()}
});
