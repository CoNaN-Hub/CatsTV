import {createServer} from "node:http";
import {randomUUID} from "node:crypto";
import {readFile} from "node:fs/promises";
import {extname} from "node:path";
import {spawn} from "node:child_process";

const host="127.0.0.1:5209", base="http://"+host;
const sessions=new Map();
const mime={".html":"text/html;charset=utf-8",".js":"text/javascript",".css":"text/css",".json":"application/json",".wasm":"application/wasm",".txt":"text/plain"};
const send=(res,value,status=200)=>{
  if(!res.destroyed && !res.writableEnded){
    res.writeHead(status,{"Content-Type":"application/json"});
    res.end(JSON.stringify(value));
  }
};
function drop(s){
  sessions.delete(s.id);
  if(s.poll) send(s.poll,{},410);
  if(s.task) send(s.task.reply,{error:"编辑器已离线，请读取实际状态"},410);
}
setInterval(()=>{for(const s of sessions.values()) if(Date.now()-s.at>(s.task?120000:35000)) drop(s)},5000).unref();
async function handle(req,res){
  res.setHeader("Cache-Control","no-store");
  res.setHeader("X-Content-Type-Options","nosniff");
  res.setHeader("Content-Security-Policy","frame-ancestors 'self'");
  if(req.headers.host!==host) return send(res,{},403);
  const path=new URL(req.url,base).pathname;
  if(req.method==="GET" && /^\/(index\.html|studio\.html|notices\.txt|assets\/[\w.-]+)?$/.test(path)){
    const file=path==="/"?"/index.html":path;
    const data=await readFile(new URL("./dist"+file,import.meta.url));
    res.writeHead(200,{"Content-Type":mime[extname(file)]||"application/octet-stream"});
    return res.end(data);
  }
  const browser=path.startsWith("/live/");
  if(browser){
    const origin=req.headers.origin;
    if(!origin || !/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) return send(res,{},403);
    res.setHeader("Access-Control-Allow-Origin",origin);
    res.setHeader("Access-Control-Allow-Headers","Content-Type");
    res.setHeader("Access-Control-Allow-Methods","POST");
    if(req.method==="OPTIONS") return res.writeHead(204).end();
  }else if(req.headers.origin || req.headers["sec-fetch-site"] || req.headers["x-truman-client"]!=="local") return send(res,{},403);
  if(req.method!=="POST" || req.headers["content-type"]!=="application/json") return send(res,{},400);
  const chunks=[];
  let bytes=0;
  for await(const chunk of req){
    if((bytes+=chunk.length)>32*1024*1024) return send(res,{error:"单步数据超限"},413);
    chunks.push(chunk);
  }
  const body=JSON.parse(Buffer.concat(chunks).toString());
  if(path==="/sessions") return send(res,[...sessions.values()].map(({id,title})=>({session:id,title})));
  const id=body.session;
  if(typeof id!=="string" || !/^[a-f0-9-]{36}$/.test(id)) return send(res,{error:"请指定画布会话"},400);
  if(path==="/live/join"){
    if(sessions.has(id)) return send(res,{error:"请勿重复连接"},409);
    sessions.set(id,{id,title:String(body.title).slice(0,160),origin:req.headers.origin,at:Date.now()});
    return send(res,{});
  }
  const s=sessions.get(id);
  if(!s || (browser && s.origin!==req.headers.origin)) return send(res,{error:"未找到会话"},404);
  if(path==="/run"){
    if(s.task || !s.poll) return send(res,{error:"画布忙或已离线"},409);
    const job={id:randomUUID(),request:body.request};
    s.task={id:job.id,reply:res};
    send(s.poll,job);
    s.poll=null;
    return;
  }
  s.at=Date.now();
  if(path==="/live/next"){
    if(s.poll) send(s.poll,{});
    s.poll=res;
    const timer=setTimeout(()=>{if(s.poll===res){s.poll=null;send(res,{})}},15000);
    res.once("close",()=>{clearTimeout(timer);if(s.poll===res)s.poll=null});
    return;
  }
  if(path==="/live/done" && s.task && body.id===s.task.id){
    send(s.task.reply,body.error?{error:body.error}:body.result,body.error?422:200);
    s.task=null;
    return send(res,{});
  }
  if(path==="/live/leave"){drop(s);return send(res,{})}
  send(res,{},404);
}
createServer((req,res)=>handle(req,res).catch(()=>send(res,{error:"无法处理请求"},400)))
 .listen(5209,"127.0.0.1",()=>{
   console.log("实时白模 "+base+"/?rehearsal");
   if(process.argv.includes("--open")) spawn("open",["-a","Google Chrome",base+"/?rehearsal"],{stdio:"ignore"}).unref();
 });
