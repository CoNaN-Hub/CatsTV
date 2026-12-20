<template>
  <sceneStudio ref="editor" :key="id" :projectTitle="name" v-if="scene" v-model="scene" :loadModel="loadModel"
    :importModel="importModel" :prepareAsset="prepareAsset" :saving="saving"
    :statusMessage="status" @save="perform(() => save(true))">
    <template #project="{ disabled }">
      <div class="projectControls">
        <el-popover v-model:visible="open" trigger="click" placement="bottom-start" :showArrow="false" :width="248" popperClass="projectPopover">
          <template #reference>
            <button type="button" class="projectTitle" aria-label="工程菜单" :disabled="disabled || saving" title="切换、导入和下载工程">
              <IconBox :size="20" stroke="1.7"/><b>{{ name }}</b><IconChevronDown :size="14"/>
            </button>
          </template>
          <div class="projectMenu">
            <small>TrumanMap　/　本地工程</small>
            <button @click="newProject"><IconPlus/>新建空场景</button>
            <button @click="newSample"><IconMovie/>新建《归来》示例</button>
            <button @click="open=false; picker?.click()"><IconFolderOpen/>导入工程 JSON</button>
            <button @click="perform(download)"><IconDownload/>下载当前工程 JSON</button>
            <button @click="rename"><IconPencil/>重命名</button>
            <template v-if="entries.length">
              <small>本机已保存</small>
              <div class="recent">
                <button v-for="it in entries" :key="it.id" :class="{current: id === it.id}" @click="switchTo(it)">
                  <IconCheck v-if="id === it.id"/><IconFile v-else/><span>{{ it.name }}</span>
                </button>
              </div>
            </template>
          </div>
        </el-popover>
        <button class="blank" title="新建空场景，粘贴剧本或选择布景" :disabled="disabled || saving" @click="newProject"><IconPlus :size="15"/>新建</button>
      </div>
    </template>
  </sceneStudio>
  <input ref="picker" hidden type="file" accept="application/json,.json" @change="fromFile"/>
</template>
<script setup lang="ts">
import { ref, shallowRef, nextTick, onMounted, onBeforeUnmount } from 'vue'
import { ElPopover, ElMessage, ElMessageBox } from 'element-plus'
import { IconBox, IconCheck, IconChevronDown, IconFile, IconMovie, IconPlus, IconDownload, IconFolderOpen, IconPencil } from '@tabler/icons-vue'
import sceneStudio from './sceneStudio.vue'
import { createSceneDocument, type SceneDocument } from './sceneDocument'
import { createSample } from './sample'
import { loadScene, saveScene, importModel, prepareAsset, loadModel, importProject, exportProject } from './storage'

type Entry = {id:string; name:string}
const indexKey = 'trumanMap.projects.v1'
const entries = ref<Entry[]>([])
const scene = shallowRef<SceneDocument>()
const editor = shallowRef<InstanceType<typeof sceneStudio>>()
const picker = ref<HTMLInputElement>()
const id = ref('')
const name = ref('')
const status = ref('')
const saving = ref(false)
const open = ref(false)
let saved: SceneDocument | undefined
function report(error: unknown) {
  ElMessage.error({message: error instanceof Error ? error.message : String(error), duration: 5500, showClose:true})
}
async function perform(task: () => Promise<void>) {
  open.value = false
  try { await task() } catch (error) { report(error) }
}
function setProject(doc:SceneDocument, item:Entry, fromDisk=false) {
  id.value=item.id
  name.value=item.name
  document.title = item.name + ' · TrumanMap 白模预演'
  scene.value=doc
  saved=fromDisk ? doc : undefined
  status.value=''
}
function remember() {
  const all = [{id:id.value, name:name.value}, ...entries.value.filter(e => e.id !== id.value)]
  localStorage.setItem(indexKey, JSON.stringify(all))
  entries.value=all
}
async function save(notify=false) {
  if (!scene.value || saving.value) return
  const snapshot = scene.value
  saving.value=true
  try {
    await saveScene(snapshot, id.value)
    remember()
    saved = snapshot
    status.value = '已保存 ' + new Date().toLocaleTimeString('zh-CN',{hour:'2-digit', minute:'2-digit',second:'2-digit'})
    if (notify) ElMessage.success({message:'工程已保存在当前浏览器', duration:1700})
  } finally { saving.value=false }
}
async function leave() {
  if (saving.value) throw new Error('正在保存，请稍候再切换')
  editor.value?.flushView()
  await nextTick()
  if (scene.value && scene.value!==saved) await save()
}
function create(doc:SceneDocument, label:string) {
  let title = label, n=1
  while (entries.value.some(e=>e.name===title)) title=label+' '+(++n)
  setProject(doc, {id:crypto.randomUUID(), name:title})
}
function newSample() {
  perform(async()=>{ await leave(); create(createSample(), '归来 · 庭院') })
}
function newProject() {
  perform(async()=>{ await leave(); create(createSceneDocument(), '未命名场景') })
}
function switchTo(item:Entry) {
  perform(async()=>{
    if (id.value===item.id) return
    const doc=await loadScene(item.id)
    if (!doc) throw new Error('未找到这个工程')
    await leave()
    setProject(doc,item,true)
    remember()
  })
}
async function rename() {
  open.value=false
  const result=await ElMessageBox.prompt('工程名称','重命名',{inputValue:name.value,confirmButtonText:'保存',cancelButtonText:'取消',inputPattern:/^.{1,60}$/,inputErrorMessage:'请输入 1–60 个字符'}).catch(()=>null)
  if (!result?.value?.trim()) return
  await perform(async()=>{
    name.value=result.value.trim()
    document.title=name.value+' · TrumanMap 白模预演'
    editor.value?.flushView()
    await nextTick()
    await save(true)
  })
}
function fromFile(event: Event) {
  const input=event.target as HTMLInputElement
  const file=input.files?.[0]
  input.value=''
  if(file) perform(async()=>{
    const next = await importProject(file)
    await leave()
    create(next,file.name.replace(/\.json$/i,'').slice(0,60) || '导入场景')
    await nextTick()
    await save()
  })
}
async function download() {
  editor.value?.flushView()
  await nextTick()
  if (!scene.value) return
  const link=document.createElement('a')
  link.download=name.value+'.json'
  link.href=URL.createObjectURL(await exportProject(scene.value))
  link.click()
  setTimeout(()=>URL.revokeObjectURL(link.href),30000)
}
function unload(e:BeforeUnloadEvent) {
  if (scene.value !== saved && (scene.value?.objects.length || saved)) {
    e.preventDefault()
    e.returnValue=true
  }
}
onMounted(async()=>{
  window.addEventListener('beforeunload',unload)
  try {
    entries.value=JSON.parse(localStorage.getItem(indexKey) ?? '[]')
    if(location.origin==="http://127.0.0.1:5209" && location.search==="?rehearsal"){
      create(createSceneDocument(),"实时排演");
      saved=scene.value;
      return
    }
    const first=entries.value[0]
    if (first) {
      const doc=await loadScene(first.id)
      if (doc) { setProject(doc,first,true); return }
    }
  } catch (e) { report(e) }
  create(createSample(),'归来 · 庭院')
  saved=scene.value
})
onBeforeUnmount(()=>window.removeEventListener('beforeunload',unload))
</script>
