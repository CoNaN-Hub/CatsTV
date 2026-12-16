import {chromium} from "playwright";
import {mkdir,writeFile} from "node:fs/promises";
import assert from "node:assert/strict";
const out=process.argv[2];
if(out)await mkdir(out,{recursive:true});
const browser=await chromium.launch({channel:"chrome",headless:true,args:["--enable-unsafe-swiftshader"]});
const page=await browser.newPage({viewport:{width:1260,height:800}});
const errors=[];
page.on("pageerror",e=>errors.push(e.message));
const a=(asset,x,z,rotation=0)=>({asset,position:{x,z},rotation});
const p=(x,z,r=0)=>a("riggedPerson",x,z,r);
const table=a("easternCnSquareTable",0,0);
const face=[p(-.31,0,90),p(.31,0,-90)];
const layer=(actor,kind,start=0,end=3,extra={})=>({actor,kind,start,end,...extra});
const walk=actor=>layer(actor,"library",0,3,{animation:"cc0Walk",cycles:3,travel:2.8,curve:[.25,.1,.75,.9]});
const dining=[p(-.93,0,90),p(.93,0,-90),a("p1Chair",-.93,0,90),a("p1Chair",.93,0,-90),table];
const seats=[layer(0,"seat",0,3,{target:2}),layer(1,"seat",0,3,{target:3})];
const talk=[layer(0,"talk",0,1.6),layer(1,"nod",1.6,3),layer(1,"look",0,3,{target:0})];
const cases=[
 ["家庭餐桌",dining,talk,seats],
 ["客栈会面",[p(-.6,0,90),p(.6,0,-90),a("easternCnFoldingScreen",0,-1.35),a("easternCnGuqinDesk",0,-.75)],[layer(0,"bow"),layer(1,"bow",.6,2.6)]],
 ["站台送别",[p(-.17,0,90),p(.17,0,-90),a("p1Car",1.9,-.4)],[layer(0,"hug",0,1,{target:1,fade:.2}),layer(0,"wave",1.2,3)],[layer(2,"door",0,1),layer(1,"board",1,2.4,{target:2,value:1}),layer(2,"door",2.4,3,{value:0})]],
 ["办公室交接",[...face,a("p1Book",-1,0),a("easternCnGuqinDesk",0,-.9)],[layer(0,"pass",0,2,{target:1,prop:2}),layer(1,"hold",2,3,{side:"left",prop:2})]],
 ["走廊交谈",[p(-.52,-1.4),p(.52,-1.4),a("p1Door",0,-2.3)],[walk(0),walk(1),layer(0,"talk"),layer(1,"look",0,3,{target:0})]],
 ["餐厅入座",dining,talk,[seats[0],layer(1,"board",0,1.5,{target:3})]],
 ["庭院相送",[p(-.64,0,90),p(.64,0,-90),a("easternCnPavilion",0,-3.6)],[layer(1,"bow",0,1.4),layer(0,"turnBack",1.4,3)]],
 ["平台升降",[p(-1.85,0,90),a("p1Platform",0,0),a("p1Door",0,-1.6)],[],[layer(0,"board",0,1,{target:1}),layer(1,"lift",1,2,{value:1.1}),layer(0,"exit",2,3,{point:[1.8,0,0]})]],
 ["雨夜街头",[p(-.45,-1.5),a("p1Car",2,-2)],[walk(0),layer(0,"sad",.6,3)],[layer(1,"steer",0,1,{value:24}),layer(1,"wheel",0,3,{value:480})]],
 ["多人会议",[...dining,p(0,-.95)], [...talk,layer(5,"talk",1.5,3)],seats],
 ["建筑开口",[p(0,1,180),a("p1Room",0,-3.5)],[walk(0)],[layer(1,"door",0,.75,{value:95})]]
];
try{
 await page.goto("http://127.0.0.1:5209/studio.html");
 for(const [name,items,acts,parts=[]] of cases){
  const result=await page.evaluate(async({name,items,acts,parts})=>{
   const api=window.catstvStudio;
   const host={projectTitle:name,loadModel:api.nativeLoadModel,prepareAsset:async a=>a,onSave(){},onClose(){}};
   await api.open(null,host);
   const run=async(op,args={})=>(await api.live.run({op,args})).result;
   await run("apply",{fields:{view:{position:{x:1.1,y:1.9,z:4.8},target:{x:0,y:1,z:0}},...(name==="雨夜街头"?{weather:{condition:"rain",timeOfDay:"night",hour:21,intensity:.7,wind:.1,lighting:{sunColor:"#588ad2",ambientIntensity:.6}}}:{})}});
   const {added}=await run("editorAddAssets",{items});
   const ids=added.map(o=>o.id);
   const rows=list=>list.map(r=>({...r,id:crypto.randomUUID(),actor:ids[r.actor],target:ids[r.target],prop:ids[r.prop]}));
   await run("stage",{acts:rows(acts),parts:rows(parts)});
   const actors=ids.filter((_,i)=>items[i].asset==="riggedPerson");
   await run("editorPlayback",{action:"seek",seconds:1.5});
   await run("autoShot",{ids:actors,follow:true});
   const scene=await run("inspect");
   await api.open(scene,host);
   const frames=await run("frames",{count:3});
   const persisted=await run("inspect");
   const check=await run("review",{fps:2,ids:actors});
   return {scene:persisted,frames,check};
  },{name,items,acts,parts});
  assert.equal(result.scene.stage.acts.length,acts.length);
  assert.equal(result.scene.stage.parts.length,parts.length);
  assert.equal(result.frames.length,3);
  assert.equal(result.check.frames,7);
  if(out){
   await writeFile(out+"/"+name+"-报告.json",JSON.stringify(result.check,null,2));
   await writeFile(out+"/"+name+".json",JSON.stringify(result.scene,null,2));
   for(const [i,f] of result.frames.entries())await writeFile(out+"/"+name+"-"+i+".jpg",Buffer.from(f.dataUrl.split(",")[1],"base64"));
  }
  console.log(name,result.check.frames,result.check.spans.length);
 }
 assert.deepEqual(errors,[]);
}finally{await browser.close()}
