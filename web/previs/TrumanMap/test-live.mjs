import { chromium } from "playwright";
import { readFile } from "node:fs/promises";
import { resolve,extname } from "node:path";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
const root=resolve(import.meta.dirname,"../../dist/previs-studio");
const names=["trumanmap-director","scene-designer","acting-director","cinematography"];
const examples=await Promise.all(names.map(async n=>JSON.parse(await readFile(new URL("../"+n+"/references/example.json",import.meta.url),"utf8"))));
const hostModule=execFileSync("bun",["build","src/components/canvas/previs/live.ts","--target=browser"],{cwd:resolve(import.meta.dirname,"../.."),encoding:"utf8"});
const browser=await chromium.launch({channel:"chrome",headless:true,args:["--enable-unsafe-swiftshader"]});
try{
 const page=await browser.newPage({viewport:{width:1360,height:840}});
 page.setDefaultTimeout(20000);
 const errors=[];
 page.on("pageerror",e=>{errors.push(e.message); console.log(e.message.slice(0,180))});
 page.on("console",m=>{if(m.type()==="log")console.log(m.text().slice(0,220))});
 await page.route("**/*",async route=>{
   const url=new URL(route.request().url()), p=url.pathname;
   if(url.hostname!=="127.0.0.1")return route.abort();
   if(p==="/")return route.fulfill({contentType:"text/html",body:'<style>*{margin:0;border:0}iframe{width:100%;height:100%}</style><iframe src="/previs-studio/studio.html"></iframe>'});
   if(p==="/host.js")return route.fulfill({contentType:"text/javascript",body:hostModule});
   if(!p.startsWith("/previs-studio/"))return route.abort();
   return route.fulfill({path:resolve(root,p.slice(15)),contentType:({".html":"text/html",".js":"text/javascript",".css":"text/css"})[extname(p)]});
 });
 await page.goto("http://127.0.0.1:5178/");
 await page.waitForFunction(()=>document.querySelector("iframe").contentWindow.catstvStudio);
 if(process.argv[3]) await page.exposeFunction("saveStep",index=>page.screenshot({path:resolve(process.argv[3],"step-"+index+".png")}));
 const result=await page.evaluate(async ([plan,scene,acting,cinematography])=>{
   const {Rehearsal,inspect}=await import("/host.js");
   const w=document.querySelector("iframe").contentWindow;
   const studio=w.catstvStudio;
   const host={projectTitle:"联调",loadModel:studio.nativeLoadModel,prepareAsset:async a=>a,onClose(){},onSave(){},
     exportCanvas:{check(){},async deliver(bundle){w.bundle=bundle;return 1}}};
   await studio.open(null,host);
   const live=studio.live, events=[];
   live.subscribe(e=>{if(e.type==="rendered") events.push(e.label)});
   const run=new Rehearsal(studio,new AbortController().signal,(await inspect(live)).document);
   const prepared={version:1,plan};
   const counts=[];
   async function step(name,input){
     await run.step(name,input);
     const {objects,cameras,life}=run.document;
     counts.push([objects.length,life?.tracks?.length||0,cameras?.length||0]);
     console.log(name,JSON.stringify(counts.at(-1)));
     if(window.saveStep) await window.saveStep(counts.length);
   }
   await step("总导演",prepared);
   await step("场景设计师",{...prepared,scene});
   Object.assign(plan,{actions:acting.actions,cast:acting.cast,setting:scene.setting});
   await step("表演导演",{...prepared,scene,acting});
   plan.shots=cinematography.shots;
   await step("摄影指导",{...prepared,scene,acting,cinematography});
   const target=run.document.objects[0];
   const call=(op,args={})=>live.run({op,args});
   const seek=seconds=>call("editorPlayback",{action:"seek",seconds});
   async function measure(){
     await seek(1);
     const frame=(await call("quality",{ids:[target.id],camera:run.document.cameras[0].id})).result;
     return frame.objects[0];
   }
   const first=await measure();
   await seek(2);
   const repeat=await measure();
   const snap=await call("capture",{width:640});
   if(!snap.result.dataUrl.startsWith("data:image/jpeg") || snap.result.dataUrl.length<1500)throw Error("未取得画面");
   const prior=await inspect(live);
   const copy={...target,name:"测试重命名"};
   const op={op:"apply",operationId:"twice",baseRevision:prior.revision,args:[{objects:[copy]},{fields:{gridVisible:!prior.document.gridVisible}}]};
   const a=await live.run(op), b=await live.run(op);
   if(a.revision!==b.revision)throw Error("重复提交");
   const rejects=async request=>{try{await live.run(request);return false}catch{return true}};
   if(!await rejects({...op,operationId:"stale"})) throw Error("过期版本");
   await call("editorHistory",{action:"undo"});
   const restored=(await inspect(live)).document;
   if(restored.objects[0].name!==target.name || restored.gridVisible!==prior.document.gridVisible)throw Error("分组撤销");
   await call("editorSelect",{objects:[target.id]});
   const click=text=>{
     const button=[...w.document.querySelectorAll(".live-dock button")].find(b=>b.innerText.includes(text));
     if(!button)throw Error("没有按钮 "+text);
     button.click();
   };
   click("Agent");
   await new Promise(r=>setTimeout(r,50));
   click("锁定选中项");
   if(!await rejects({op:"apply",args:{objects:[copy]}}))throw Error("锁定失败");
   click("接管");
   if(!await rejects({op:"editorCameras",args:{action:"add"}}))throw Error("接管失败");
   click("恢复协作");
   click("检查当前帧");
   await new Promise(r=>setTimeout(r,360));
   return {counts,events,bones:first.bones.length,delta:Math.max(...first.position.map((x,i)=>Math.abs(x-repeat.position[i]))),
     boneError:Math.max(...first.bones.flatMap((b,j)=>b.position.map((x,i)=>Math.abs(x-repeat.bones[j].position[i]))))};
 },examples);
 console.log(result);
 if(process.argv[2])await page.screenshot({path:process.argv[2]});
 assert.deepEqual(result.events.slice(0,4),["总导演","场景设计师","表演导演","摄影指导"]);
 assert.ok(result.counts[3][2]>0 && result.counts[2][1]>0 && result.bones>0);
 assert.ok(result.delta<.001 && result.boneError<.001);
 const boundaries=await page.evaluate(async()=>{
   const w=document.querySelector("iframe").contentWindow, studio=w.catstvStudio;
   await studio.open(null,{projectTitle:"轨道联调",loadModel:studio.nativeLoadModel,prepareAsset:async a=>a,onClose(){},onSave(){},
      exportCanvas:{check(){},async deliver(bundle){w.lastBundle=bundle;return 1}}});
   const run=async(op,args={})=>(await studio.live.run({op,args})).result;
   await run("editorAddAssets",{items:[{asset:"riggedPerson",name:"行人",position:{x:0,z:0}},{asset:"themedModernBench",name:"平台",position:{x:0,z:-1}}]});
   const [actor,base]=(await run("inspect")).objects;
   const clip=(id,start,duration,extra)=>({id,name:id,start,sourceIn:0,sourceOut:duration,sourceDuration:duration,rate:1,...extra});
   const track=(objectId,clips)=>({id:"t"+objectId,objectId,controller:"object",clips});
   await run("apply",{tracks:[
      track(base.id,[clip("drive",0,4,{kind:"move",points:[[0,0,-1],[4,0,-1]],easing:"easeInOut"})]),
      track(actor.id,[clip("ride",1,2,{kind:"attach",targetId:base.id,keepWorld:true,detachAtEnd:true})])
   ]});
   const values=[];
   for(const seconds of [3.5,0,1,2,3,3.5]){
     await run("editorPlayback",{action:"seek",seconds});
     const g=await run("geometry",{ids:[actor.id,base.id]});
     values.push(g.objects.map(o=>Number(o.position[0].toFixed(4))));
   }
   return values;
 });
 console.log("binding",boundaries);
 assert.deepEqual(boundaries.map(v=>v[0]),[3,0,0,1.5,3,3]);
 await page.evaluate(async()=>{
   const w=document.querySelector("iframe").contentWindow, studio=w.catstvStudio;
   await studio.open(null,{projectTitle:"试演",loadModel:studio.nativeLoadModel,prepareAsset:async a=>a,onSave(){},onClose(){}});
   w.demoSteps=[];
   studio.live.subscribe(e=>{if(e.type==="rendered" || e.type==="error") w.demoSteps.push(e.label)});
 });
 const frame=page.frameLocator("iframe");
 await frame.getByRole("button",{name:/Agent/}).click();
 await frame.getByRole("button",{name:"逐步试演"}).click();
 await page.waitForFunction(()=>{const steps=document.querySelector("iframe").contentWindow.demoSteps;
    return steps.length>=9 || steps.at(-1)?.includes("版本")},{},{timeout:30000});
 const demo=await page.evaluate(()=>document.querySelector("iframe").contentWindow.demoSteps);
 console.log("demo",demo);
 assert.equal(demo.at(-1),"停在对视处");
 assert.deepEqual(errors,[]);
}finally{await browser.close()}
