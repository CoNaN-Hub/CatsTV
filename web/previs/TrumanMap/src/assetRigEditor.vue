<script setup lang="ts">
import {computed,ref,shallowRef,watch} from "vue";
import {Box3,Vector3} from "three";
import type {SceneDocument} from "./sceneDocument";
import type {useLive} from "./live";
import {resolveAssetModel} from "./assetModelResolver";
import {componentRig} from "./componentAssetsP1";
import {createModelGroup,modelSchema,type ModelDefinition,type RigEntry} from "./modelGeometry";
import {disposeObject} from "./sceneResources";

const props=defineProps<{scene:SceneDocument;actor:string;live:ReturnType<typeof useLive>}>();
const object=computed(()=>props.scene.objects.find(o=>o.id===props.actor));
const source=shallowRef<ModelDefinition>();
const boxes=shallowRef<Box3[]>([]);
const rows=ref<RigEntry[]>([]), index=ref(0), busy=ref(false), message=ref("");
const current=computed(()=>rows.value[index.value]);
const roles={door:"门轴",wheel:"车轮",frontWheel:"转向前轮",steering:"方向盘",seat:"座位",grip:"抓握点",platform:"站位"};
const role=ref<RigEntry["role"]>("door");
const point=(r:RigEntry["role"])=>["seat","grip","platform"].includes(r);
const views=["正视 XY","俯视 XZ","侧视 ZY"];
const view=ref(0);
const axes=computed(()=>[[0,1],[0,2],[2,1]][view.value]!);
const filter=ref("");
const signature=computed(()=>JSON.stringify(object.value?.asset));
let original="";
function load(){
  original=signature.value;
  source.value=undefined; rows.value=[]; boxes.value=[]; index.value=0; message.value=""; filter.value="";
  try {
    const asset=object.value?.asset;
    if (!asset || asset.kind!=="model") return;
    const model=resolveAssetModel(asset);
    if (!model) return;
    const flat=createModelGroup({...model,rig:[]});
    try { boxes.value=flat.children.map(child=>new Box3().setFromObject(child,true)); }
    finally { disposeObject(flat); }
    rows.value=structuredClone(modelSchema.parse({...model,rig:componentRig(model)}).rig!);
    source.value=model;
  } catch(e){message.value=String(e)}
}
watch(()=>props.actor,load,{immediate:true});
const bounds=computed(()=>boxes.value.reduce((b,v)=>b.union(v),new Box3()));
const frame=computed(()=>{
  const [u,v]=axes.value, b=bounds.value;
  const size=b.getSize(new Vector3()), c=b.getCenter(new Vector3());
  const scale=Math.min(298/Math.max(.001,size.getComponent(u)),170/Math.max(.001,size.getComponent(v)));
  return {scale,x:160-c.getComponent(u)*scale,y:96+c.getComponent(v)*scale};
});
function rect(b:Box3){
  const {scale,x,y}=frame.value,[u,v]=axes.value;
  const d=b.getSize(new Vector3());
  return {x:x+b.min.getComponent(u)*scale,y:y-b.max.getComponent(v)*scale,
    width:Math.max(1,d.getComponent(u)*scale),height:Math.max(1,d.getComponent(v)*scale)};
}
function calibrate(event:MouseEvent){
  const row=current.value, matrix=(event.currentTarget as SVGSVGElement).getScreenCTM();
  if(!row || !matrix)return;
  const pos=new DOMPoint(event.clientX,event.clientY).matrixTransform(matrix.inverse());
  const {x,y,scale}=frame.value,[u,v]=axes.value;
  row.pivot[u]=Number(((pos.x-x)/scale).toFixed(4));
  row.pivot[v]=Number(((y-pos.y)/scale).toFixed(4));
}
function add(){
  const r=role.value;
  let n=0;
  while(rows.value.some(v=>v.name===r+n))n++;
  rows.value.push({role:r,name:r+n,axis:r==="steering"?"z":r==="wheel"||r==="frontWheel"?"x":"y",
    pivot:bounds.value.getCenter(new Vector3()).toArray(),members:[]});
  index.value=rows.value.length-1;
}
function remove(i:number){
  const [old]=rows.value.splice(i,1);
  for(const row of rows.value)if(row.parent===old.name)delete row.parent;
  index.value=Math.max(0,Math.min(rows.value.length-1,index.value-(i<index.value?1:0)));
}
function toggle(i:number){
  const row=current.value;
  if(!row || point(row.role))return;
  const owner=rows.value.findIndex(r=>r.members.includes(i));
  if(owner>=0){
    const other=rows.value[owner]!;
    other.members=other.members.filter(m=>m!==i);
    if(other===row)return;
    if(!other.members.length)remove(owner);
  }
  row.members.push(i);
}
function snap(i?:number){
  const row=current.value;
  if(!row)return;
  const b=i===undefined?row.members.reduce((b,m)=>b.union(boxes.value[m]!),new Box3()):boxes.value[i]!;
  if(!b.isEmpty())row.pivot=b.getCenter(new Vector3()).toArray();
}
const parts=computed(()=>source.value?.parts.map((p,i)=>({name:p.name,i,owner:rows.value.find(r=>r.members.includes(i))?.name}))
  .filter(p=>p.name.toLowerCase().includes(filter.value.toLowerCase())) ?? []);
async function save(){
  const o=object.value;
  if(!o || !source.value || busy.value)return;
  if(original!==signature.value){message.value="模型已更新，请重新载入再编辑";return}
  busy.value=true;
  const actor=props.actor;
  try{
    const model=modelSchema.parse({...source.value,rig:rows.value});
    const asset={...o.asset,model};
    delete asset.recipe; delete asset.blueprint; delete asset.path; delete asset.url;
    await props.live.api.run({op:"apply",args:{objects:[{...o,asset}]},label:"保存构件校准",baseRevision:props.live.revision.value});
    if(props.actor===actor){load();message.value="构件已保存"}
  }catch(e){message.value=e instanceof Error?e.message:String(e)}
  finally{busy.value=false}
}
</script>

<template>
  <details class="rig-editor">
    <summary>构件分组与交互点校准</summary>
    <fieldset v-if="source" :disabled="busy">
      <div class="line">
        <select v-model="role" aria-label="新增类型"><option v-for="(label,key) in roles" :key="key" :value="key">{{label}}</option></select>
        <button type="button" @click="add">新增</button>
        <button type="button" @click="load">重新载入</button>
      </div>
      <template v-if="current">
        <div class="line">
          <select v-model="index" aria-label="当前构件"><option v-for="(r,i) in rows" :key="r.name" :value="i">{{roles[r.role]}} · {{r.name}}</option></select>
          <button type="button" @click="remove(index)">删除标注</button>
        </div>
        <div class="line">
          <select v-model="view" aria-label="校准视图"><option v-for="(v,i) in views" :key="v" :value="i">{{v}}</option></select>
          <label v-if="!point(current.role)">转轴
            <select v-model="current.axis"><option v-for="a in ['x','y','z','-x','-y','-z']" :key="a">{{a}}</option></select>
          </label>
          <select v-else v-model="current.parent" aria-label="跟随构件">
            <option :value="undefined">跟随模型</option>
            <option v-for="r in rows.filter(g=>!point(g.role))" :key="r.name" :value="r.name">跟随 {{r.name}}</option>
          </select>
        </div>
        <svg viewBox="0 0 320 192" aria-label="点击校准轴心或交互点" @click="calibrate">
          <rect v-for="(b,i) in boxes" :key="i" v-bind="rect(b)" :class="{chosen:current.members.includes(i)}"/>
          <g v-for="r in rows" :key="r.name" :transform="'translate('+(frame.x+r.pivot[axes[0]]*frame.scale)+' '+(frame.y-r.pivot[axes[1]]*frame.scale)+')'">
            <circle :r="r===current?4:2" :fill="r===current?'#ffb94c':'#5cd5cb'"/>
            <path v-if="r===current" d="M-10 0H10 M0 -10V10" stroke="#ffb94c"/>
          </g>
        </svg>
        <small>点击图中位置校准，切换视图调整第三轴。坐标单位为米。</small>
        <div class="line"><label v-for="(a,i) in ['X','Y','Z']" :key="a">{{a}}
          <input v-model.number="current.pivot[i]" type="number" step="0.01" min="-100" max="100">
        </label></div>
        <div class="line">
          <input v-model="filter" placeholder="筛选部件" aria-label="筛选部件">
          <button v-if="current.members.length" type="button" @click="snap()">分组中心</button>
        </div>
        <small v-if="!point(current.role)">勾选部件加入当前组，已分组的部件会移入当前组。</small>
        <div class="pieces">
          <div v-for="p in parts" :key="p.i" class="line">
            <label><input v-if="!point(current.role)" type="checkbox" :checked="current.members.includes(p.i)" @change="toggle(p.i)">
              {{p.i+1}} · {{p.name}} {{p.owner}}</label>
            <button type="button" @click="snap(p.i)">取中心</button>
          </div>
        </div>
      </template>
      <button type="button" @click="save">{{busy?'保存中…':'保存到当前物件'}}</button>
    </fieldset>
    <p v-else>请选择含部件定义的模型、配方或蓝图物件。</p>
    <output aria-live="polite">{{message}}</output>
  </details>
</template>

<style scoped>
.rig-editor{margin:8px 0;font-size:12px;overflow-wrap:anywhere}
summary,button{cursor:pointer}
fieldset{border:0;padding:4px 0;min-width:0;margin:0}
.line{display:flex;align-items:center;gap:5px;flex-wrap:wrap;margin:5px 0}
.line>label,.line>select,.line>input{flex:1;min-width:0}
input[type=number]{width:calc(100% - 18px);min-width:0}
.pieces{max-height:155px;overflow:auto;margin:6px 0}
svg{display:block;width:100%;background:#172431;cursor:crosshair;border-radius:6px}
rect{fill:#a6c6da0d;stroke:#8297a8;stroke-width:.6}
rect.chosen{fill:#4ee9c955;stroke:#60efd4;stroke-width:1.5}
output{display:block;max-height:90px;overflow:auto}
</style>
