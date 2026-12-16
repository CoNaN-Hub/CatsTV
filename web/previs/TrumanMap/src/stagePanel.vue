<script setup lang="ts">
import {characterAnimationCatalog} from "./characterAnimations";
import CurvePanel from "./curvePanel.vue";
import AssetRigEditor from "./assetRigEditor.vue";
import {computed,ref,shallowRef,watch,onBeforeUnmount} from "vue";
import type {useLive} from "./live";
import type {SceneDocument} from "./sceneDocument";
import type {handles} from "./stageRuntime";
import type {reviewStage,shots} from "./stageReview";
type Handle=ReturnType<typeof handles>[number];
type Review=Awaited<ReturnType<typeof reviewStage>>;
const props=defineProps<{live:ReturnType<typeof useLive>;scene:SceneDocument;time:number;selected:string;handles:(id:string)=>Handle[];preview:(a?:import('./acting').Act)=>void}>();
defineEmits(["close"]);
const tabs=["表演","构件","曲线","摄影","审片"];
const animation=ref("cc0Walk"),mask=ref("full"),cycles=ref(1),travel=ref(0),fade=ref(.14);
const xyz=ref([0,.9,0]),frames=shallowRef<{time:number;dataUrl:string}[]>([]);

const actions:Record<string,string>={library:"动作库",bow:"行礼",talk:"交谈",turnBack:"回头",pick:"拾起",place:"放下",wave:"挥手",nod:"点头",sad:"低落",look:"注视",hold:"手持",shake:"握手",lead:"牵手",hug:"拥抱",support:"搀扶",pass:"递物",leftHand:"左手",rightHand:"右手",leftFoot:"左脚",rightFoot:"右脚"};
const parts:Record<string,string>={steer:"转向 · 度",door:"开合门 · 度",wheel:"车轮转动 · 度",lift:"平台升降 · 米",board:"登乘",seat:"就座",platform:"站上平台",grip:"抓握",exit:"离开"};
const joint=ref("");
const tab=ref(0),actor=ref(""),target=ref(""),prop=ref(""),side=ref("right"),weight=ref(1);
const kind=ref("wave"),part=ref("door"),amount=ref(80),start=ref(0),end=ref(2),fps=ref(24),camera=ref("");
const busy=ref(false),info=ref(""),pins=shallowRef<Handle[]>([]),show=ref(false),depth=ref(0);
const choices=shallowRef<ReturnType<typeof shots>>([]),report=shallowRef<Review>(),page=ref(0);
const subjects=computed(()=>[actor.value,target.value].filter((id,i,all)=>id&&all.indexOf(id)===i));
const others=computed(()=>props.scene.objects.filter(o=>o.id!==actor.value));
const rows=computed(()=>tab.value===0?props.scene.stage?.acts:props.scene.stage?.parts);
const names=computed(()=>tab.value===0?actions:parts);
watch(()=>props.selected,id=>{if(props.scene.objects.some(o=>o.id===id))actor.value=id;else if(!actor.value)actor.value=props.scene.objects[0]?.id??""},{immediate:true});
watch(actor,()=>{if(actor.value===target.value)target.value="";prop.value="";refresh()});
watch([actor,target,camera],()=>{choices.value=[]});
watch(prop,id=>{const p=props.scene.objects.find(o=>o.id===id)?.position;if(p)xyz.value=[p.x,p.y,p.z]});
watch(part,k=>amount.value=k==="steer"?25:k==="door"?80:k==="wheel"?360:k==="lift"?1:0);
const id=()=>crypto.randomUUID();
async function run(op:string,args:object,label:string){
  if(busy.value)return;
  busy.value=true;info.value="";
  try{
    const result=(await props.live.api.run({op,args,label,baseRevision:props.live.revision.value}) as {result:unknown}).result;
    info.value=label+" · 完成";return result;
  }catch(e){info.value=e instanceof Error?e.message:String(e)}
  finally{busy.value=false;refresh()}
}
const seek=(seconds:number)=>run("editorPlayback",{action:"seek",seconds},"定位 "+seconds.toFixed(2)+" 秒");
function add(){
  const common={id:id(),actor:actor.value,start:start.value,end:end.value};
  if(tab.value===1){
    const k=part.value;
    return run("stage",{parts:[{...common,kind:k,value:amount.value,joint:joint.value||undefined,target:["board","seat","platform","grip"].includes(k)?target.value:undefined}]},parts[k]!);
  }
  const k=kind.value;
  if(k==="library")return run("stage",{acts:[{...common,kind:k,animation:animation.value,mask:mask.value,fade:fade.value,weight:weight.value,cycles:cycles.value,travel:travel.value}]},"添加动作库片段");
  const point=["pick","place"].includes(k)?xyz.value:pins.value.find(p=>p.kind===k)?.point;
  return run("stage",{acts:[{...common,kind:k,weight:weight.value,side:side.value,fade:["hold","pass"].includes(k)?0:fade.value,
    target:["look","shake","lead","hug","support","pass"].includes(k)?target.value:undefined,
    prop:["hold","pass","pick","place"].includes(k)?prop.value:undefined,point}]},actions[k]!);
}
async function sample(){
  frames.value=(await run("frames",{camera:camera.value||undefined,count:6},"镜头对照") as typeof frames.value)??[];
}
async function scan(){
  report.value=await run("review",{ids:subjects.value,camera:camera.value||undefined,fps:fps.value},"全片审查") as Review;
  page.value=0;
}
async function suggest(){
  choices.value=(await run("suggestShots",{ids:subjects.value,camera:camera.value||undefined},"推荐构图") as ReturnType<typeof shots>)??[];
}
function shoot(index:number,follow=false){
  return run("autoShot",{index,ids:subjects.value,camera:camera.value||undefined,follow},follow?"建立跟拍":"建立机位");
}
let drag:Handle|undefined,revision=0,token="",xy=ref([0,0]);
function refresh(){if(!drag)pins.value=show.value&&tab.value===0?props.handles(actor.value):[]}
const timer=setInterval(refresh,120);
onBeforeUnmount(()=>{clearInterval(timer);props.preview()});
function begin(e:PointerEvent,h:Handle){
  if(busy.value||props.live.taken.value||props.live.locks.value.has(actor.value))return;
  (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  drag=h;revision=props.live.revision.value;token=id();xy.value=[e.clientX,e.clientY];
}
function move(e:PointerEvent,h:Handle,done=false){
  if(!drag||drag.kind!==h.kind)return;
  const point=drag.project(e.clientX,e.clientY,depth.value);
  xy.value=[e.clientX,e.clientY];
  if(!point||revision!==props.live.revision.value||props.live.taken.value){cancel();return}
  const row={id:token,actor:actor.value,start:start.value,end:end.value,kind:h.kind,point,weight:weight.value};
  if(!done){props.preview(row);return}
  cancel();void run("stage",{acts:[row]},"固定"+actions[h.kind]);
}
function cancel(){drag=undefined;props.preview()}
</script>
<template>
<div class="sheet">
<header><b>调度台</b><button @click="seek(0)">回起点</button><button @click="run('editorPlayback',{action:'play'},'播放')">播放</button><button @click="run('editorPlayback',{action:'pause'},'暂停')">暂停</button><span>{{time.toFixed(2)}} s</span><button @click="$emit('close')">收起</button></header>
<nav><button v-for="(name,i) in tabs" :key="name" :aria-pressed="tab===i" @click="tab=i">{{name}}</button></nav>
<fieldset :disabled="busy">
<label>主体<select v-model="actor"><option value="">全场审片</option><option v-for="o in scene.objects" :key="o.id" :value="o.id">{{o.name}}</option></select></label>
<label>对象<select v-model="target"><option value="">单人 / 无</option><option v-for="o in others" :key="o.id" :value="o.id">{{o.name}}</option></select></label>
<template v-if="tab<2">
<label>区间<input type="number" min="0" step=".1" v-model.number="start">至<input type="number" min=".1" step=".1" v-model.number="end"><button @click="start=+time.toFixed(2);end=start+2">从此刻</button></label>
<template v-if="tab===0">
<label>动作<select v-model="kind"><option v-for="(name,k) in actions" :value="k" :key="k">{{name}}</option></select>
<select v-model="side"><option value="right">右侧</option><option value="left">左侧</option></select></label>
<template v-if="kind==='library'">
<label>片段<select v-model="animation"><option v-for="a in characterAnimationCatalog" :key="a.id" :value="a.id">{{a.name}} · {{a.duration.toFixed(1)}}s</option></select></label>
<label>范围<select v-model="mask"><option value="full">全身</option><option value="upper">上身</option><option value="lower">下身</option><option value="left">左臂</option><option value="right">右臂</option></select></label>
<label>循环<input type="number" min="1" max="200" v-model.number="cycles">前进 m<input type="number" step=".1" v-model.number="travel"></label>
</template>
<label v-if="['hold','pass','pick','place'].includes(kind)">道具<select v-model="prop"><option value="">选择道具</option><option v-for="o in others" :key="o.id" :value="o.id">{{o.name}}</option></select></label>
<label v-if="['pick','place'].includes(kind)">落点 XYZ<input v-for="(_,i) in xyz" :key="i" v-model.number="xyz[i]" type="number" step=".05"></label>
<label>淡入淡出 s<input type="number" min="0" step=".05" v-model.number="fade"></label>
<label>权重<input type="range" v-model.number="weight" min="0" max="1" step=".05">{{Math.round(weight*100)}}%</label>
<label><input type="checkbox" v-model="show">拖动手脚固定姿态</label>
<label v-if="show">纵深 m<input type="number" v-model.number="depth" step=".05"><small>{{pins.length?"拖动青色关节点":"请选择骨骼人物"}}</small></label>
</template>
<template v-else>
<label>操作<select v-model="part"><option v-for="(name,k) in parts" :key="k" :value="k">{{name}}</option></select></label>
<label v-if="part!=='exit'">{{['door','wheel','steer','lift'].includes(part)?'幅度':'锚点 0 / 1'}}<input type="number" v-model.number="amount"></label>
<label>指定构件<input type="text" v-model="joint" placeholder="选填，如 door0"/></label>
<small>资产库搜索「交互」。登乘时选人物为主体，车辆为对象。开门选车辆为主体，设为 0 可关门。</small>
</template>
<button class="go" :disabled="!actor" @click="add">添加{{tab?'构件动作':'表演层'}}</button>
<div class="row" v-for="r in rows" :key="r.id"><button @click="seek(r.start)">{{r.start}}–{{r.end}}s · {{live.nameOf(r.actor)}} · {{names[r.kind]}}</button><button @click="run('stage',{remove:[r.id]},'移除片段')">移除</button></div>
</template>
<AssetRigEditor v-if="tab===1" :scene="scene" :live="live" :actor="actor"/>
<CurvePanel v-if="tab===2" :scene="scene" :live="live" :actor="actor"/>
<template v-else-if="tab>2">
<label>参考机位<select v-model="camera"><option value="">{{tab===3?'当前视角':'成片 / 当前视角'}}</option><option v-for="c in scene.cameras" :key="c.id" :value="c.id">{{c.name}}</option></select></label>
<template v-if="tab===3">
<button class="go" @click="suggest" :disabled="!actor">推荐构图</button>
<div v-for="(c,i) in choices.slice(0,5)" :key="i" class="row"><span>{{c.frame.focalLength.toFixed(0)}} mm · {{c.score.toFixed(0)}} 分</span><button @click="shoot(i)">建机位</button><button @click="shoot(i,true)">跟拍</button></div>
<button @click="run('stage',{cinema:!scene.stage?.cinema},'切换画质')" :aria-pressed="!!scene.stage?.cinema">精细光影 {{scene.stage?.cinema?'开':'关'}}</button>
</template>
<template v-else>
<label>采样率<select v-model.number="fps"><option v-for="n in [2,12,24,25,30,60]" :key="n" :value="n">{{n}} 帧 / 秒</option></select></label>
<button class="go" @click="sample">生成六帧对照</button>
<div class="contact"><button v-for="f in frames" :key="f.time" @click="seek(f.time)"><img :src="f.dataUrl" alt="实拍帧">{{f.time.toFixed(2)}} s</button></div>
<button class="go" @click="scan">检查完整时间轴</button>
<template v-if="report"><p>{{report.frames}} 帧 · {{report.spans.length}} 段{{report.truncated?'（已截断）':''}} · 点击定位</p>
<button class="issue" v-for="(r,i) in report.spans.slice(page*15,page*15+15)" :key="i" @click="seek(r.start)">{{r.start.toFixed(2)}}–{{r.end.toFixed(2)}} s {{r.expected?'计划接触 · ':''}}{{r.message}}</button>
<button v-if="page" @click="page--">上一页</button><button v-if="(page+1)*15<report.spans.length" @click="page++">下一页</button></template>
</template>
</template>
</fieldset>
<small role="status">{{info}}</small>
</div>
<Teleport to="body"><button v-for="h in pins" :key="h.kind" class="pin" :style="{left:(drag?.kind===h.kind?xy[0]:h.x)+'px',top:(drag?.kind===h.kind?xy[1]:h.y)+'px'}" @pointerdown.stop.prevent="begin($event,h)" @pointermove.stop="move($event,h)" @pointerup.stop="move($event,h,true)" @pointercancel="cancel">{{actions[h.kind]}}</button></Teleport>
</template>
<style scoped>
.contact{display:grid;grid-template-columns:repeat(3,1fr);gap:4px}.contact img{width:100%;display:block}
.sheet{width:min(335px,65vw);padding:10px 14px;max-height:min(56vh,calc(100vh - var(--performanceBottom,0px) - 128px));overflow:auto;border-top:1px solid #475466}
fieldset{border:0;padding:0;margin:0;min-width:0}label,nav,header,.row{display:flex;gap:7px;align-items:center;margin:7px 0;justify-content:space-between}
button,select,input{border:1px solid #455367;border-radius:7px;background:#253344;color:#ecf3ff;padding:6px;font:inherit;min-width:0}
button{cursor:pointer}button:hover,button[aria-pressed=true]{background:#345268;color:#97ffee}
button:disabled{opacity:.5}select,nav button{flex:1}input[type=number]{width:55px}
nav button{padding:5px 3px;white-space:nowrap}.go{width:100%;background:#96efdb;color:#14242c;font-weight:600;margin:6px 0}
small{color:#bfcedd;white-space:pre-wrap;overflow-wrap:anywhere}.issue{text-align:left;width:100%;margin-bottom:4px}
.pin{position:fixed;transform:translate(-50%,-50%);z-index:10000;border-radius:18px;background:#8bfbe2;color:#173537;cursor:grab;font:12px system-ui;touch-action:none}
</style>
