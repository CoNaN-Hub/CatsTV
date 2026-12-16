import {chromium} from "playwright";
import assert from "node:assert/strict";
import {writeFile} from "node:fs/promises";
const browser=await chromium.launch({channel:"chrome",headless:true,args:["--enable-unsafe-swiftshader"]});
try{
 const page=await browser.newPage({viewport:{width:1360,height:840}});
 const out=process.argv[2];
 const errors=[];
 page.on("pageerror",e=>{console.error(e);errors.push(e.message)});
 page.on("console",m=>{if(m.type()==="error"){console.log(m.text().slice(0,500));errors.push(m.text())}});
 await page.goto(process.argv[3]||"http://127.0.0.1:5209/?rehearsal");
 if(process.argv[3]) await page.evaluate(async()=>{const api=window.catstvStudio;await api.open(null,{projectTitle:"P1",loadModel:api.nativeLoadModel,prepareAsset:async a=>a,onSave(){},onClose(){},exportCanvas:{check(){},async deliver(b){window.video=b.previs.file;return 1}}})});
 await page.waitForFunction(()=>window.trumanLive);
 const step=async(op,args={},label=op)=>{const r=await page.evaluate(async req=>window.trumanLive.run(req),{op,args,label});console.log(op,r.revision,r.time);return r.result};
 const save=async(name,data)=>{if(out)await writeFile(out+"/"+name,JSON.stringify(data,null,2))};
 assert.equal((await step("capabilities")).engine,"TrumanMap P1");
 await step("apply",{fields:{view:{position:{x:1.8,y:1.9,z:4.5},target:{x:0,y:1,z:0}}}},"设置全景");
 const {added:[a,b,car,door,deck]}=await step("editorAddAssets",{items:[
 {asset:"riggedPerson",name:"旅人",position:{x:-.295,z:0},rotation:90},
 {asset:"riggedPerson",name:"同伴",position:{x:.295,z:0},rotation:-90},
 {asset:"p1Car",name:"双座车",position:{x:1.98,z:-.6}},
 {asset:"p1Door",name:"玻璃门",position:{x:-1.4,z:-2.1}},
 {asset:"p1Platform",name:"平台",position:{x:3.9,z:-2.6}}
 ]},"布置演员和交互构件");
 const ids=[a.id,b.id];
 const joints=()=>step("joints",{actor:a.id});
 const before=await joints();
 assert.equal(before.length,4);
 const act={actor:a.id,target:b.id,start:0,end:2};
 await step("stage",{acts:[{...act,id:"a",kind:"shake"},{...act,id:"n",kind:"nod",weight:.5},{...act,id:"w",kind:"wave",start:2.1,end:4}],parts:[{actor:door.id,id:"d",kind:"door",value:90,start:0,end:1},{actor:car.id,id:"c",kind:"door",start:1,end:2},{actor:b.id,target:car.id,id:"b",kind:"board",value:1,start:2,end:3.8},{actor:deck.id,id:"p",kind:"lift",value:1,start:0,end:4}]},"叠加握手、点头与登乘");
 const seek=seconds=>step("editorPlayback",{action:"seek",seconds},"定位 "+seconds+" 秒");
 await seek(1);
 const first=await joints();console.log("hands",before[1],first[1]);
 assert.notDeepEqual(first,before);
 await page.getByText("P1 · 表演",{exact:true}).click();
 await page.locator(".sheet select").first().selectOption(a.id);
 await page.getByText("拖动手脚固定姿态",{exact:true}).click();
 await page.locator(".pin").first().waitFor({timeout:4000});
 if(out)await page.screenshot({path:out+"/表演与姿态.png"});
 await page.getByText("摄影",{exact:true}).last().click();
 const choices=await step("suggestShots",{ids});assert.ok(choices.length);
 await step("autoShot",{ids:[...ids,car.id],follow:true},"双人跟拍");
 await step("stage",{cinema:true},"精细光影");
 await step("editorPlayback",{action:"preview"},"预览镜头");
 await seek(3.9);
 if(out)await page.screenshot({path:out+"/构件与摄影.png"});
 await step("editorPlayback",{action:"exitPreview"},"结束预览");
 await seek(1);
 const again=await joints();console.log("repeat",again[1]);
 assert.ok(Math.abs(again[1].point[1]-first[1].point[1])<.001);
 await step("stage",{cinema:false},"回到交互画质");
 const frames=await step("frames",{count:6});assert.equal(frames.length,6);if(out)for(const [i,f] of frames.entries())await writeFile(out+"/镜头-"+i+".jpg",Buffer.from(f.dataUrl.split(",")[1],"base64"));
 const result=await step("review",{ids,fps:24},"全片逐帧审查");
 console.log(result.frames,result.spans.length);assert.equal(result.frames,97);assert.ok(!result.spans.some(r=>r.kind==="miss"));
 await save("时间轴报告.json",result);
 await save("通用交互试演.json",await step("inspect"));
 await page.getByText("审片",{exact:true}).last().click();
 await page.getByText("检查完整时间轴",{exact:true}).click();
 await page.locator(".sheet p").waitFor({timeout:30000});
 if(out)await page.screenshot({path:out+"/审片定位.png"});
 await page.getByText("表演",{exact:true}).last().click();
 const pin=page.locator(".pin").first();await pin.waitFor();
 const rect=await pin.boundingBox();
 await page.mouse.move(rect.x+rect.width/2,rect.y+rect.height/2);await page.mouse.down();await page.mouse.move(rect.x+22,rect.y-45,{steps:5});await page.mouse.up();
 await page.waitForTimeout(650);
 assert.equal((await step("inspect")).stage.acts.length,4);
 if(process.argv[3]){
   await page.evaluate(()=>window.catstvStudio.export(["previs"],1280));
   const data=await page.evaluate(async()=>Array.from(new Uint8Array(await window.video.arrayBuffer())));
   assert.ok(data.length>10000);
   if(out)await writeFile(out+"/引擎预演导出.mp4",Buffer.from(data));
   console.log("export",data.length)
 }
 assert.deepEqual(errors.filter(e=>!e.includes("404")),[]);
 console.log("P1 OK");
}finally{await browser.close()}
