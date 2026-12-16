<script setup lang="ts">
import { computed, ref, watch } from "vue";
import type { SceneDocument } from "./sceneDocument";
import type { useLive } from "./live";
import { retime } from "./curveP1";

const props = defineProps<{ scene: SceneDocument; actor: string; live: ReturnType<typeof useLive> }>();
const presets = {
  匀速: [0, 0, 1, 1], 慢入: [.42, 0, 1, 1], 慢出: [0, 0, .58, 1], 缓入缓出: [.42, 0, .58, 1],
};
const labels: Record<string, string> = {
  library:"动作库", bow:"行礼", talk:"交谈", turnBack:"回头", pick:"拾起", place:"放下", steer:"转向",
  wave: "挥手", nod: "点头", sad: "低落", look: "注视", hold: "手持", shake: "握手",
  lead: "牵手", hug: "拥抱", support: "搀扶", pass: "递物", leftHand: "左手", rightHand: "右手",
  leftFoot: "左脚", rightFoot: "右脚", door: "开合门", wheel: "转轮", lift: "升降", board: "登乘",
  seat: "就座", platform: "站上平台", grip: "抓握", exit: "离开",
};
const rows = computed(() => {
  const stage = props.scene.stage;
  if (!stage) return [];
  return [
    ...stage.acts.map(row => ({ key: "acts", row })),
    ...stage.parts.map(row => ({ key: "parts", row })),
  ].filter(({ row }) => !props.actor || row.actor === props.actor)
    .sort((a, b) => a.row.start - b.row.start);
});
const selected = ref("");
const current = computed(() => rows.value.find(item => item.row.id === selected.value) ?? rows.value[0]);
const start = ref(0), duration = ref(1), progress = ref(.5);
const curve = ref<number[]>([...presets.匀速]);
const busy = ref(false), status = ref("");
const blocked = computed(() => busy.value || props.live.taken.value ||
  props.live.locks.value.has(current.value?.row.actor ?? ""));
const end = computed(() => Number(start.value) + Number(duration.value));
const valid = computed(() => Number.isFinite(start.value) && start.value >= 0 &&
  Number.isFinite(duration.value) && duration.value > 0 && end.value > start.value && end.value <= 86400 &&
  curve.value.length === 4 && curve.value.every(n => Number.isFinite(n) && n >= 0 && n <= 1));
const seconds = computed(() => Number(start.value) + progress.value * duration.value);
const output = computed(() => retime(progress.value, curve.value));
const graph = ref<SVGSVGElement>();
let drag: { index: number; pointer: number } | undefined;

function reset() {
  drag = undefined;
  status.value = "";
  const row = current.value?.row as { start: number; end: number; curve?: number[] } | undefined;
  selected.value = current.value?.row.id ?? "";
  if (!row) return;
  start.value = row.start;
  duration.value = row.end - row.start;
  curve.value = [...(row.curve ?? presets.匀速)];
}
// Unrelated scene revisions and playback seeks must not discard local edits.
watch(() => current.value?.row.id, () => { progress.value = .5; });
watch(() => JSON.stringify(current.value), reset, { immediate: true });

function begin(e: PointerEvent, index: number) {
  if (blocked.value || !e.isPrimary) return;
  graph.value?.setPointerCapture(e.pointerId);
  drag = { index, pointer: e.pointerId };
}
function move(e: PointerEvent) {
  if (!drag || drag.pointer !== e.pointerId || blocked.value) return;
  status.value = "";
  const matrix = graph.value?.getScreenCTM();
  if (!matrix) return;
  const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(matrix.inverse());
  const unit = (n: number) => Math.round(Math.min(1, Math.max(0, n)) * 1000) / 1000;
  curve.value[drag.index] = unit(p.x / 240);
  curve.value[drag.index + 1] = unit(1 - p.y / 120);
}
async function apply(save: boolean) {
  const item = current.value;
  if (!item || blocked.value || !valid.value) return;
  const at = seconds.value;
  const unchanged = start.value === item.row.start && duration.value === item.row.end - item.row.start;
  const row = { ...item.row, start: start.value, end: unchanged ? item.row.end : end.value, curve: [...curve.value] };
  busy.value = true;
  status.value = "";
  let saved = false;
  try {
    if (save) {
      await props.live.api.run({ op: "stage", args: { [item.key]: [row] },
        label: "调整曲线与时段", baseRevision: props.live.revision.value });
      saved = true;
    }
    if (current.value?.row.id !== row.id) return;
    await props.live.api.run({ op: "editorPlayback", args: { action: "seek", seconds: at },
      label: "定位动作预览", baseRevision: props.live.revision.value });
    if (current.value?.row.id === row.id)
      status.value = (saved ? "已应用，" : "") + "已定位至 " + at.toFixed(3) + " 秒";
  } catch (error) {
    if (current.value?.row.id === row.id)
      status.value = (saved ? "已应用，定位失败。 " : "") + (error instanceof Error ? error.message : String(error));
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <fieldset class="curves" :disabled="busy" @input="status = ''">
    <legend>动作与构件曲线</legend>
    <small v-if="!current">暂无可编辑时段，请先添加动作或构件。</small>
    <template v-else>
      <select v-model="selected" aria-label="编辑时段">
        <option v-for="{ key, row } in rows" :key="row.id" :value="row.id">
          {{ key === 'acts' ? '动作' : '构件' }} · {{ labels[row.kind] ?? row.kind }}
          {{ row.start.toFixed(2) }}–{{ row.end.toFixed(2) }} s
          {{ actor ? '' : scene.objects.find(o => o.id === row.actor)?.name ?? row.actor }}
        </option>
      </select>
      <div class="pair">
        <label>开始（秒）<input type="number" min="0" step="0.01" v-model.number="start"></label>
        <label>时长（秒）<input type="number" min="0" step="0.01" v-model.number="duration"></label>
      </div>
      <div class="buttons">
        <button type="button" v-for="(values, name) in presets" :key="name"
          :aria-pressed="values.every((n, i) => n === curve[i])"
          @click="curve = [...values]; status = ''">{{ name }}</button>
      </div>
      <svg ref="graph" viewBox="-12 -12 264 144" aria-label="横轴为时间，纵轴为动作进度，拖动两个圆点调整曲线"
        @pointermove="move" @lostpointercapture="drag = undefined" @pointercancel="drag = undefined">
        <path d="M0 0H240V120H0Z M60 0V120 M120 0V120 M180 0V120 M0 30H240 M0 60H240 M0 90H240 M0 120L240 0" stroke="#37485d" fill="none"/>
        <g v-if="valid">
          <path :d="'M0 120 C' + curve[0]*240 + ' ' + (1-curve[1])*120 + ' ' + curve[2]*240 + ' ' + (1-curve[3])*120 + ' 240 0'"
            stroke="#96efdb" stroke-width="2.5" fill="none"/>
          <path :d="'M'+progress*240+' 120V'+(1-output)*120+'H0'" stroke="#f6cf87" stroke-dasharray="3 3" fill="none"/>
          <circle :cx="progress*240" :cy="(1-output)*120" r="4" fill="#f6cf87"/>
          <g v-for="i in [0,2]" :key="i">
            <line :x1="i ? 240 : 0" :y1="i ? 0 : 120" :x2="curve[i]*240" :y2="(1-curve[i+1])*120" stroke="#a4bbdb"/>
            <circle :cx="curve[i]*240" :cy="(1-curve[i+1])*120" r="6" fill="#151f30" stroke="#96efdb" stroke-width="2"/>
            <circle :cx="curve[i]*240" :cy="(1-curve[i+1])*120" r="11" fill="transparent" class="handle"
              @pointerdown.prevent.stop="begin($event,i)"/>
          </g>
        </g>
      </svg>
      <div class="pair">
        <label v-for="(name,i) in ['时间 1','进度 1','时间 2','进度 2']" :key="name">
          {{ name }}<input type="number" min="0" max="1" step="0.01" v-model.number="curve[i]">
        </label>
      </div>
      <label class="scrub">预览 {{ valid ? seconds.toFixed(3) + ' 秒 · 进度 ' + (output*100).toFixed(1) + '%' : '' }}
        <input aria-label="预览位置" type="range" min="0" max="1" step="0.001" v-model.number="progress">
      </label>
      <div class="buttons">
        <button type="button" @click="reset">还原</button>
        <button type="button" :disabled="blocked || !valid" @click="apply(false)">仅定位</button>
        <button type="button" class="save" :disabled="blocked || !valid" @click="apply(true)">应用并定位</button>
      </div>
      <small role="status">{{ !valid ? '开始时间须非负，时长须大于零，结束不超过 86400 秒，控制点范围为 0–1。'
        : blocked && !busy ? '当前已接管或主体已锁定。' : status || '仅定位使用已保存的动作，应用后可预览新曲线。' }}</small>
    </template>
  </fieldset>
</template>

<style scoped>
.curves { min-width:0; margin:10px 0; padding:8px 0; border:0; border-top:1px solid #475466; color:#ecf3ff; font:13px/1.45 system-ui }
legend { padding:0 6px 0 0; font-weight:600 }
.pair,.buttons { display:flex; gap:6px; margin:8px 0 }
label,button { flex:1; min-width:0 }
select,input,button { box-sizing:border-box; min-width:0; border:1px solid #455367; border-radius:6px; padding:5px 3px; background:#253344; color:inherit; font:inherit }
input,select,svg { display:block; width:100%; margin-top:3px; accent-color:#96efdb }
svg { background:#162131; border-radius:8px }
.handle { cursor:grab; touch-action:none }
button { cursor:pointer; white-space:nowrap }
button[aria-pressed=true],button:hover { background:#345268; color:#97ffee }
button.save { flex:1.6; background:#96efdb; color:#14242c; font-weight:600 }
button:disabled { opacity:.5; cursor:default }
small { color:#bfcedd; overflow-wrap:anywhere; font-size:12px }
</style>
