import type { useLive } from "./live";

// Uses the public edit path. A manual edit or takeover stops the remaining steps.
export async function rehearse(api:ReturnType<typeof useLive>["api"]){
  const state=await api.run({op:"inspect"}) as {revision:number;result:{objects:unknown[];cameras?:unknown[]}};
  if(state.result.objects.length || state.result.cameras?.length) throw new Error("请使用空场景试演");
  let revision=state.revision;
  let interrupted=false;
  const off=api.subscribe(e=>{if(e.type==="control")interrupted=true});
  async function step(label:string,op:string,args:object){
    if(interrupted) throw new Error("试演已停止");
    const ack=await api.run({op,label,args,baseRevision:revision}) as {revision:number;result:{added?:{id:string}[]}};
    revision=ack.revision;
    await new Promise(resolve=>setTimeout(resolve,750));
    return ack.result;
  }
  try{
    await step("调整观察视角","apply",{fields:{view:{position:{x:1.2,y:1.8,z:5.2},target:{x:0,y:1,z:0}}}});
    const cast=await step("放置两名演员","editorAddAssets",{items:[
      {asset:"riggedPerson",name:"旅人",position:{x:-1.2,z:0},rotation:75},
      {asset:"riggedPerson",name:"同伴",position:{x:1,z:0},rotation:-75}
    ]});
    const [a,b]=cast.added??[];
    if(!a || !b)throw new Error("请检查演员是否加载");
    await step("按角色分色","editorObjects",{action:"edit",items:[{target:a.id,color:"#7198ba"},{target:b.id,color:"#c69061"}]});
    await step("布置后景长椅","editorAddAssets",{items:[{asset:"themedModernBench",name:"长椅",position:{x:0,z:-1.4}}]});
    await step("建立双人机位","editorCameras",{action:"add",name:"双人全景"});
    await step("走近、停步并看向同伴","apply",{tracks:[{
      id:crypto.randomUUID(),objectId:a.id,name:"旅人走近",mode:"path",points:[[-1.2,0,0]],
      clips:[
        {id:crypto.randomUUID(),name:"走近",kind:"move",start:0,sourceDuration:1.2,sourceIn:0,sourceOut:1.2,rate:1,points:[[-1.2,0,0],[0,0,0]]},
        {id:crypto.randomUUID(),name:"停步",kind:"pose",start:1.2,sourceDuration:2,sourceIn:0,sourceOut:2,rate:1,target:b.id,action:"observe"}
      ]
    }]});
    await step("回到起点","editorPlayback",{action:"seek",seconds:0});
    await step("播放走位","editorPlayback",{action:"play"});
    await new Promise(resolve=>setTimeout(resolve,1200));
    await step("停在对视处","editorPlayback",{action:"pause"});
  }finally{off()}
}
