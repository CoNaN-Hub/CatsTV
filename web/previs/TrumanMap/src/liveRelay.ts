export function connectRelay(session:string,run:(input:import('./live').LiveRequest)=>Promise<unknown>,state:(connected:boolean,message?:string)=>void){
  const controller=new AbortController();
  async function post(route:string,body:object){
    const response=await fetch("http://127.0.0.1:5209/live/"+route,{
      method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({session,...body}),
      signal:controller.signal,cache:"no-store",credentials:"omit",redirect:"error"
    });
    if(!response.ok) throw new Error(await response.text());
    return response.json();
  }
  async function loop(){
    await post("join",{title:document.title});
    state(true);
    while(!controller.signal.aborted){
      const item=await post("next",{});
      if(!item.id || controller.signal.aborted) continue;
      let reply;
      try{reply={result:await run({...item.request,session})}}
      catch(error){reply={error:error instanceof Error?error.message:String(error)}}
      await post("done",{id:item.id,...reply});
    }
  }
  loop().catch(e=>{if(!controller.signal.aborted) state(false,"本地连接中断，请启动实时服务。"+e.message)});
  return ()=>{controller.abort();void fetch("http://127.0.0.1:5209/live/leave",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({session}),keepalive:true}).catch(()=>{})};
}
