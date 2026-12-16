import type {useLive} from "./live";
export async function demoStage(api:ReturnType<typeof useLive>["api"]){
  const initial=await api.run({op:"inspect"}) as {revision:number;result:{objects:unknown[];cameras?:unknown[]}};
  if(initial.result.objects.length||initial.result.cameras?.length)throw Error("请在空工程试演");
  let revision=initial.revision,stop=false;
  const off=api.subscribe(e=>{if(e.type==="control")stop=true});
  const run=async(label:string,op:string,args:object)=>{
    if(stop)throw Error("试演已停止");
    const receipt=await api.run({label,op,args,baseRevision:revision}) as {revision:number;result:{added:{id:string}[]}};
    revision=receipt.revision;
    await new Promise(r=>setTimeout(r,620));
    return receipt.result;
  };
  try{
    await run("设置观察角度","apply",{fields:{view:{position:{x:1.3,y:1.7,z:3.85},target:{x:0,y:.97,z:0}}}});
    const {added:[a,b]}=await run("安排双人站位","editorAddAssets",{items:[
      {asset:"riggedPerson",name:"来客",position:{x:-.31,z:0},rotation:90},
      {asset:"riggedPerson",name:"主人",position:{x:.31,z:0},rotation:-90}
    ]});
    await run("区分角色","editorObjects",{action:"edit",items:[{target:a.id,color:"#699aba"},{target:b.id,color:"#c59a75"}]});
    const {added:[book,door]}=await run("放置手持物和活动门","editorAddAssets",{items:[
      {asset:"p1Book",name:"书",position:{x:-1,z:0}},{asset:"p1Door",name:"玻璃门",position:{x:.8,z:-1.8}}]});
    await run("绑定右手 · 门扇缓开","stage",{acts:[{id:"hold",kind:"hold",actor:a.id,prop:book.id,start:0,end:.7}],
      parts:[{id:"open",actor:door.id,kind:"door",start:.1,end:2.3,value:75,curve:[.42,0,.58,1]}]});
    await run("编排递物和接手","stage",{acts:[
      {id:"pass",kind:"pass",actor:a.id,target:b.id,prop:book.id,start:.7,end:3.3},
      {id:"receive",kind:"hold",actor:b.id,side:"left",prop:book.id,start:3.3,end:5},
      {id:"nod",kind:"nod",actor:b.id,start:3.3,end:4.6,fade:.3,weight:.55},
      {id:"look",kind:"look",actor:a.id,target:b.id,start:0,end:5}
    ]});
    await run("定位交接瞬间","editorPlayback",{action:"seek",seconds:2});
    await run("计算双人机位","autoShot",{ids:[a.id,b.id]});
    await run("从第一帧预览","editorPlayback",{action:"seek",seconds:0});
    await run("进入摄影机","editorPlayback",{action:"preview"});
    await run("播放五秒表演","editorPlayback",{action:"play"});
    await new Promise(r=>setTimeout(r,4500));
    await run("停在接手后","editorPlayback",{action:"seek",seconds:4.2});
  }finally{off()}
}
