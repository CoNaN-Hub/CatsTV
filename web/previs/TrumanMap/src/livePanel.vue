<template>
  <aside class="live-dock" @pointerdown.stop @keydown.stop @wheel.stop>
    <div class="strip">
      <button @click="open=!open;stageOpen=false" :aria-expanded="open" title="查看操作、连接和空间检查">
        <i :class="{on:connected}"></i> Agent {{ revision ? '· '+revision : '' }}
      </button>
      <button @click="stageOpen=!stageOpen;open=false" :aria-pressed="stageOpen">P1 · 表演</button>
      <span role="status" v-if="label" :title="label">{{label}}</span>
      <button v-if="connected || label || open || taken" @click="takeover" :aria-pressed="taken">{{taken?'恢复协作':'接管'}}</button>
    </div>
    <section v-if="open">
      <div class="controls">
        <button @click="link">{{connected?'断开本地 Agent':joining?'取消连接':'连接本地 Agent'}}</button>
        <button v-if="empty && !taken" :disabled="testing" @click="demo">逐步试演</button>
        <button v-if="empty && !taken" :disabled="testing" @click="demoP1">P1 递物试演</button>
        <button @click="check">检查当前帧</button>
        <button v-if="selected" @click="toggle(selected)">{{locks.has(selected)?'解锁选中项':'锁定选中项'}}</button>
      </div>
      <small v-if="connected">本地会话 {{api.session.slice(0,8)}}</small>
      <button v-for="id in locks" :key="id" @click="toggle(id)">解除锁定 · {{live.nameOf(id)}}</button>
      <p v-if="details">{{details}}</p>
      <p v-if="report">青框为范围，黄线为骨骼和路径。移动后请重新检查。</p>
      <ol><li v-for="line in lines" :key="line">{{line}}</li></ol>
    </section>
    <StagePanel v-if="stageOpen" v-bind="props" @close="stageOpen=false"/>
  </aside>
  <svg v-if="open && report" class="diagnostics" viewBox="0 0 1000 1000" preserveAspectRatio="none">
    <g v-for="o in report.objects" :key="o.id">
      <polyline v-if="o.path" :points="o.path.map(p=>p.u*1000+','+p.v*1000).join(' ')" stroke="#fad26a"/>
      <rect v-if="o.screen.inFrame" v-bind="box(o.corners)" :stroke="o.blockedBy?'#ff8368':'#60e4da'"/>
      <template v-for="b in o.bones" :key="b.name">
        <line v-if="b.screen.inFrame" :x1="b.screen.u*1000" :y1="b.screen.v*1000" :x2="(o.bones.find(p=>p.name===b.parent)??b).screen.u*1000" :y2="(o.bones.find(p=>p.name===b.parent)??b).screen.v*1000" stroke="#ffd675"/>
        <circle v-if="b.screen.inFrame" :cx="b.screen.u*1000" :cy="b.screen.v*1000" r="2" fill="#fff"/>
      </template>
    </g>
  </svg>
</template>
<script setup lang="ts">
import {ref,shallowRef,onBeforeUnmount,watch} from "vue";
import StagePanel from "./stagePanel.vue";
import {demoStage} from "./stageExample";
import { rehearse } from "./liveExample";
import type { useLive } from "./live";
import type { FrameReport } from "./liveGeometry";
const stageOpen=ref(false);
const props=defineProps<{preview:(a?:import("./acting").Act)=>void;scene:import("./sceneDocument").SceneDocument;time:number;handles:(id:string)=>ReturnType<typeof import("./stageRuntime").handles>;live:ReturnType<typeof useLive>; selected:string; empty:boolean}>();
const {api,revision,connected,joining,link,locks,toggle,taken,takeover,label}=props.live;
const open=ref(false), lines=ref<string[]>([]), details=ref("");
const report=shallowRef<FrameReport>();
const testing=ref(false);
async function demoP1(){
  open.value=false;testing.value=true;
  try{await demoStage(api)}catch(e){label.value=e instanceof Error?e.message:String(e)}
  finally{testing.value=false}
}
async function demo(){
  open.value=false;
  testing.value=true;
  try{await rehearse(api)}catch(e){label.value=e instanceof Error?e.message:String(e)}
  finally{testing.value=false}
}
let sequence=0;
const off=api.subscribe(event=>{
  if(event.type==="start"){report.value=undefined;details.value=""}
  if(event.type==="rendered" || event.type==="error") lines.value=[(++sequence)+" · "+event.label,...lines.value].slice(0,8);
});
onBeforeUnmount(off);
watch([revision,open,()=>props.selected],()=>{report.value=undefined;details.value=""});
function box(points:{u:number;v:number}[]){
  const xs=points.map(p=>p.u*1000), ys=points.map(p=>p.v*1000);
  const x=Math.min(...xs), y=Math.min(...ys);
  return {x,y,width:Math.max(...xs)-x,height:Math.max(...ys)-y};
}
async function check(){
  try{
    const r=await api.run({op:"quality",args:props.selected?{ids:[props.selected]}:{}}) as {result:FrameReport & {issues:string[]}};
    report.value=r.result;
    details.value=["当前帧快照 · "+r.result.objects.length+" 个对象",...r.result.objects.slice(0,1).map(o=>o.name+" · 尺寸 "+o.size.map(n=>n.toFixed(2)).join(" × ")+" m"),...r.result.issues.slice(0,8)].join("\n");
  }catch(e){details.value=String(e)}
}
</script>
<style scoped>
.live-dock{position:absolute;bottom:calc(var(--performanceBottom,0px) + 14px);right:16px;z-index:24;max-width:calc(100% - 90px);color:#f5f7fc;background:#18222fed;border:1px solid #536274;border-radius:12px;font:13px/20px system-ui;box-shadow:0 4px 16px #0002}
.strip,.controls{display:flex;align-items:center;gap:5px;padding:4px}
.controls{flex-wrap:wrap}
.strip span{max-width:min(36vw,300px);text-overflow:ellipsis;overflow:hidden;white-space:nowrap}
button{background:transparent;border:0;color:inherit;font:inherit;cursor:pointer;padding:5px 9px;border-radius:8px;white-space:nowrap}
button:hover,button[aria-pressed=true]{background:#34485b}
i{display:inline-block;width:7px;height:7px;border-radius:50%;background:#93a6bd;margin-right:4px}
i.on{background:#63edb8}
section{max-height:36vh;overflow:auto;max-width:380px;padding:0 10px 6px;overflow-wrap:anywhere}
ol{list-style:none;padding:0;color:#cdd7e6}
p{white-space:pre-line}
.diagnostics{position:absolute;inset:0;width:100%;height:100%;pointer-events:none;fill:none;stroke-width:1.5;z-index:10}
</style>
