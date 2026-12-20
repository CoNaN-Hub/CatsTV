import { chromium } from "playwright"
import { resolve, sep } from "node:path"
import { readFile,writeFile,mkdir,readdir } from "node:fs/promises"
import assert from "node:assert/strict"
import { checkEvidence } from "../previs-reviewer/scripts/review.mjs"
import { validatePlan } from "../trumanmap-director/scripts/director.mjs"
const root = resolve(import.meta.dirname, "dist")
const plan = JSON.parse(await readFile(resolve(root, "../../trumanmap-director/references/example.json"), "utf8"))
// Optional output folder is separate from the product's project and asset store.
const out = process.argv[2] && resolve(process.argv[2])
if(out) await mkdir(out,{recursive:true})
const loaded = new Map()
for(const entry of await readdir(root,{recursive:true,withFileTypes:true})) {
  if(entry.isFile()) {
    const file = resolve(entry.parentPath,entry.name)
    loaded.set(file,await readFile(file))
  }
}
const browser = await chromium.launch({channel:"chrome",headless:true,args:["--enable-unsafe-swiftshader"]})
try {
  const page = await browser.newPage({viewport:{width:1280,height:850}})
  await page.route("**/*",r=>{
    const url = new URL(r.request().url())
    const path = resolve(root, "." + url.pathname)
    if(url.hostname!=="127.0.0.1" || !path.startsWith(root+sep)) return r.abort()
    if(!loaded.has(path)) return r.abort()
    return r.fulfill({status:200,body:loaded.get(path),contentType:({js:"text/javascript",css:"text/css",html:"text/html",wasm:"application/wasm"})[path.split(".").at(-1)]})
  })
  page.on("pageerror",e=>console.error(e.message.slice(0,360)))
  await page.goto("http://127.0.0.1:5178/studio.html")
  await page.waitForFunction(()=>window.catstvStudio)
  if(out) await page.exposeFunction("storeProof", async (file, data) => {
    assert(/^(station|bakery|original|camera)-[a-z]+\.(mp4|webm|jpg|json)$/.test(file))
    await writeFile(resolve(out,file),Buffer.from(data.split(",")[1],"base64"))
  })
  await page.evaluate((enabled)=>{
    window.proof = async (name,plan) => {
      if (!enabled) return
      const api = window.catstvStudio
      const store = async (kind,extension,blob) => {
        const data = await new Promise((resolve,reject)=>{
          const reader = new FileReader()
          reader.onload=()=>resolve(reader.result)
          reader.onerror=()=>reject(reader.error)
          reader.readAsDataURL(blob)
        })
        await window.storeProof(name+"-"+kind+"."+extension,data)
      }
      await api.export(["frames","previs","clips","script","views","overview"],1280)
      const b = window.files
      if(!b.previs || !b.shots.every(s=>s.frame?.file.size>500 && s.views?.file.size>500 && s.clip?.file.size>1000)) throw Error("缺少导出项")
      const duration = async file => {
        const vid=document.createElement("video")
        vid.src=URL.createObjectURL(file)
        try {
          await new Promise((res,rej)=>{vid.onloadedmetadata=res;vid.onerror=rej})
          return vid.duration
        } finally { URL.revokeObjectURL(vid.src) }
      }
      const real=await duration(b.previs.file)
      if(Math.abs(real-plan.duration)>1/24) throw Error("导出时长与时间轴不匹配 "+real+" / "+plan.duration)
      if(b.shots.length!==plan.shots.length) throw Error("导出镜数不匹配")
      for (const [i,s] of plan.shots.entries()) {
        const actual=Math.round((await duration(b.shots[i].clip.file))*24)
        const expected=Math.ceil((s.start+s.seconds)*24-1e-8)-Math.ceil(s.start*24-1e-8)
        if(actual!==expected) throw Error("分镜帧数不匹配 "+i+" "+actual+" / "+expected)
      }
      await store("movie",b.previs.file.type.includes("webm")?"webm":"mp4",b.previs.file)
      await store("sheet","jpg",b.sheet.file)
      await store("views","jpg",b.shots[0].views.file)
      await store("plan","json",new Blob([JSON.stringify({plan,subtitles:b.subtitles},null,2)]))
    }
  }, !!out)
  const result = await page.evaluate(async plan => {
    const api = window.catstvStudio
    const host = window.host = {
      projectTitle:"测试",
      loadModel:api.nativeLoadModel,prepareAsset:async a=>a,
      importModel:async()=>{throw Error("未提供外部模型")},
      exportCanvas:{check(){},async deliver(bundle){window.files=bundle;return 1}},
      onSave(){},onClose(){}
    }
    await api.open(null,host)
    const {document:d,notes,plan:localPlan} = await api.local("傍晚，门口。\n夏川：下雨了。\n叶子：一起走吧。","9:16",6)
    await api.open(d,host)
    const saved = await api.snapshot()
    await api.seek(1,0)
    await window.proof("original",localPlan)
    const output = await api.export(["frames","script"],1280)
    return {notes,format:d.film?.format,actorCount:d.objects.length,cameras:saved.cameras?.length,output,bytes:window.files?.script?.length}
  },plan)
  console.log("local",result)
  assert(result.actorCount>0 && result.cameras>0 && result.bytes>0)
  assert.equal(result.format,"9:16")
  const scene = JSON.parse(await readFile(resolve(root, "../../scene-designer/references/example.json"), "utf8"))
  const data = await page.evaluate(async prepared => {
    const api = window.catstvStudio
    const {document:d,notes} = await api.compile(prepared)
    await api.open(d,window.host)
    const canceled = async (fn) => {
      const c = new AbortController()
      setTimeout(() => c.abort(), 0)
      try { await fn(c.signal) } catch { return c.signal.aborted }
      return false
    }
    const stopped = await canceled(s=>api.sample(prepared.plan,s)) && await canceled(s=>api.export(["previs"],1280,s))
    const {frames,...sample}=await api.sample(prepared.plan)
    await window.proof("station",sample.plan)
    const before = await api.snapshot()
    const changed = structuredClone(prepared)
    changed.plan.shots[0].angle = "俯拍"
    const repaired = await api.compile(changed,before,[1],"camera")
    const acting = await api.compile(prepared,before,[2],"acting")
    const selected = before.cameras.flatMap(c=>c.shots).find(s=>s.start===0)
    const rest = doc=>doc.cameras.flatMap(c=>c.shots).filter(s=>s.id!==selected?.id)
    const same = (a,b)=>JSON.stringify(a)===JSON.stringify(b)
    api.dispose()
    return { notes, ...sample,
      stopped,keptCamera:same(before.cameras,acting.document.cameras),
      images:frames.map(f=>[f.shot,f.frame,f.url.length]),
      retained:same(rest(before),rest(repaired.document))&&same(before.life,repaired.document.life),
      changed:!same(before.cameras,repaired.document.cameras),
    }
  },{plan,scene})
  const check = checkEvidence(data.plan,data.fps,data.evidence)
  console.log("station",JSON.stringify({images:data.images,measurement:data.evidence[0],review:check.status,
    unchecked:check.unchecked.length,retained:data.retained,changed:data.changed}))
  assert.deepEqual(validatePlan(data.plan),[])
  assert(data.images.length>=data.plan.shots.length*3)
  assert(data.images.every(f=>f[2]>1000))
  assert(data.evidence.some(e=>Number.isFinite(e.headTop)))
  assert(data.evidence.some(e=>Number.isFinite(e.footY)))
  assert(data.retained && data.changed)
  assert(data.stopped && data.keptCamera,"取消操作后应能继续复核，表演返修应保留机位")
  const bakery = JSON.parse(await readFile(resolve(root, "../../接入用例/面包店-导演计划.json"),"utf8"))
  const portrait = await page.evaluate(async plan=>{
    const api=window.catstvStudio
    const {document} = await api.compile({plan})
    await api.open(document,window.host)
    const comparable=d=>JSON.stringify({...d,view:null})
    const initial=await api.snapshot()
    await api.seek(3,140)
    const seeked=await api.snapshot()
    const sample = await api.sample(plan)
    const reviewed=await api.snapshot()
    await window.proof("bakery",sample.plan)
    const after=await api.snapshot()
    const stats={seekStable:comparable(initial)===comparable(seeked),sampleStable:comparable(initial)===comparable(reviewed),
      exportStable:comparable(initial)===comparable(after),actual:sample.actualDuration,firstTime:initial.time,seekedTime:seeked.time,seekedLife:seeked.life?.time}
    // Camera-only projects have an editor rehearsal minimum of ten seconds, even for a shorter cut.
    // Deliver only the frames covered by the user's timeline from zero through the last shot.
    const cameraOnly={...document,life:undefined,timeline:undefined}
    await api.open(cameraOnly,window.host)
    const emptyRange = await api.sample(plan)
    stats.cameraOnlyDuration=emptyRange.actualDuration
    await window.proof("camera",emptyRange.plan)
    const cut = document.cameras.flatMap(c=>c.shots).find(t=>t.note)
    if(!cut) throw Error("找不到面包店对白")
    cut.note = "林姐：你来晚了一点。"
    await api.open(document,window.host)
    const {plan:edited} = await api.sample()
    if(!edited.shots.some(s=>s.line===cut.note)) throw Error("未读取手动编辑的对白")
    await api.export(["script"],1280)
    if(!window.files.subtitles.some(s=>s.text===cut.note&&s.start===cut.start)) throw Error("字幕时码未同步")
    api.dispose()
    return {...stats,format:sample.plan.format,shots:sample.plan.shots.length,frames:sample.frames.length}
  },bakery)
  console.log("bakery",portrait)
  assert(portrait.seekStable && portrait.sampleStable && portrait.exportStable)
  assert.equal(portrait.actual,9)
  assert.equal(portrait.cameraOnlyDuration,9)
  assert.equal(portrait.format,"9:16")
  assert(portrait.frames>=portrait.shots*3)
} finally { await browser.close() }
