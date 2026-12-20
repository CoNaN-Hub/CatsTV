import {readFile,writeFile} from "node:fs/promises";
import {createInterface} from "node:readline";
async function post(path,body){
  const response=await fetch("http://127.0.0.1:5209/"+path,{
    method:"POST",headers:{"Content-Type":"application/json","X-Truman-Client":"local"},
    body:JSON.stringify(body),signal:AbortSignal.timeout(125000),redirect:"error"
  });
  const value=await response.json();
  if(!response.ok) throw new Error(value.error??"操作失败");
  return value;
}
async function run(request){
  const sessions=await post("sessions",{});
  if(!request || request.op==="sessions") return sessions;
  const selected=sessions.filter(s=>!request.session || s.session.startsWith(request.session));
  if(selected.length!==1) throw new Error("请连接唯一画布，或通过 session 指定目标");
  const session=selected[0].session;
  return post("run",{session,request:{...request,session}});
}
async function mcp(){
  const input=createInterface({input:process.stdin});
  for await(const line of input){
    let id;
    try{
      const msg=JSON.parse(line);
      id=msg.id;
      if(id===undefined)continue;
      let result;
      if(msg.method==="initialize")result={protocolVersion:"2024-11-05",capabilities:{tools:{}},serverInfo:{name:"truman-live",version:"1.0.0"}};
      else if(msg.method==="ping") result={};
      else if(msg.method==="tools/list") result={tools:[{name:"truman_live",description:"Live visible TrumanMap. Start with sessions, capabilities and editorState. Send one operation per step. Use capture and quality to review.",inputSchema:{type:"object",required:["op"],properties:{op:{type:"string"},session:{type:"string"},operationId:{type:"string"},baseRevision:{type:"integer"},label:{type:"string"},args:{type:["object","array"]}}}}]};
      else if(msg.method==="tools/call" && msg.params.name==="truman_live"){
        const reply=await run(msg.params.arguments);
        const url=reply.result?.dataUrl;
        if(url)delete reply.result.dataUrl;
        result={content:[{type:"text",text:JSON.stringify(reply)}]};
        if(url)result.content.push({type:"image",mimeType:"image/jpeg",data:url.split(",")[1]});
      }else {console.log(JSON.stringify({jsonrpc:"2.0",id,error:{code:-32601,message:"Unknown method"}}));continue}
      console.log(JSON.stringify({jsonrpc:"2.0",id,result}));
    }catch(e){console.log(JSON.stringify({jsonrpc:"2.0",id:id??null,error:{code:-32000,message:e.message}}))}
  }
}
const [, ,arg,out]=process.argv;
if(arg==="--mcp")await mcp();
else{
  const reply=await run(arg?JSON.parse(arg.startsWith("@")?await readFile(arg.slice(1),"utf8"):arg):null);
  if(out && reply.result?.dataUrl){
    await writeFile(out,Buffer.from(reply.result.dataUrl.split(",")[1],"base64"));
    delete reply.result.dataUrl;
  }
  console.log(JSON.stringify(reply));
}
