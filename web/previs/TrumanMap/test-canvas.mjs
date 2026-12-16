// 以真实 Vue 编辑器测试回传。用内存里的页面代替画布站点，不连接模型或远端服务。
import { build } from 'vite'
import { createRequire } from 'node:module'
import { extname, resolve } from 'node:path'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
const { chromium } = createRequire(import.meta.url)('playwright')
const root = import.meta.dirname
const outputDir = resolve(process.argv[2] || 'canvas-test-' + Date.now())
// 可指定 workflow/demo.mjs 生成的工作目录，以同一套测试复现带布景的横屏预演。
const trial = process.argv[3] ? resolve(process.argv[3]) : null
const readJSON = async path => JSON.parse(await readFile(path, 'utf8'))
const sample = await readJSON(trial ? resolve(trial, 'plan.json') : resolve(root, '../接入用例/面包店-导演计划.json'))
const sceneInput = trial ? await readJSON(resolve(trial, 'document.json')) : null
const entry=`
import {createApp,h,shallowRef,nextTick,onMounted} from 'vue'
import 'element-plus/dist/index.css'
import 'element-plus/theme-chalk/dark/css-vars.css'
import Scene from './sceneStudio.vue'
import './local.css'
import {loadModel,prepareAsset,importModel} from './storage'
import {parseSceneDocument} from './sceneValidation'
import {compileDirectorPlan} from './compileDirectorPlan'
import {validatePlan} from '../../trumanmap-director/scripts/director.mjs'
const plan=${JSON.stringify(sample)}
const existing=${JSON.stringify(sceneInput)}
const issues=validatePlan(plan)
if (issues.length)throw Error(JSON.stringify(issues))
const {document:doc,notes}=existing ? {document:parseSceneDocument(existing),notes:[]} : compileDirectorPlan(plan)
const scene=shallowRef(doc), ref=shallowRef()
const out={notes}
const bridge={
check(needs){out.needs=needs},
async deliver(b,sig,progress){
out.aborted=sig.aborted;out.script=b.script;out.sheet=b.sheet?.file.size;out.frames=b.shots.map(x=>x.frame.file.size);out.video=[b.previs?.file.type,b.previs?.file.size]
globalThis.__movieURL=URL.createObjectURL(b.previs.file)
const files=[b.sheet,...b.shots.map(x=>x.frame),b.previs].filter(Boolean)
for(let i=0;i<files.length;i++){await globalThis.storeTest(i,await new Promise(resolve=>{const r=new FileReader();r.onload=()=>resolve(r.result);r.readAsDataURL(files[i].file)}));progress?.()}
return files.length+(b.script?1:0)
}}
createApp({setup(){
onMounted(async()=>{try{
await nextTick()
const ed=ref.value;await ed.hostReady()
const t=await ed.runHostEvent('editorPlayback',{action:'seek',seconds:5.5});out.at=t.playhead
const pic=await ed.runHostEvent('editorCapture',{shot:3,width:640});out.pic=pic.files[0].file.size
ed.flushView();await nextTick();out.format=parseSceneDocument(JSON.parse(JSON.stringify(scene.value))).film.format
out.result=await ed.runHostEvent('editorExport',{items:['frames','script','previs'],longEdge:1280,to:'canvas'})
globalThis.__test=out
}catch(e){globalThis.__test={err:String(e.stack)}}})
return ()=>h(Scene,{ref,modelValue:scene.value,'onUpdate:modelValue':v=>{scene.value=v},loadModel,prepareAsset,importModel,exportCanvas:bridge,projectTitle:plan.title})
}}).mount('#app')`
const {output}=await build({root,logLevel:'error',plugins:[{name:'trial-entry',enforce:'pre',load(id){if(id===resolve(root,'src/main.ts'))return entry}}],build:{write:false}})
const files=new Map(output.map(a=>['/'+a.fileName,a.code??a.source]))
const browser=await chromium.launch({channel:'chrome',headless:true,args:['--enable-unsafe-swiftshader']})
try{
const page=await browser.newPage({viewport:{width:1280,height:850}})
await page.route('**/*',r=>{const url=new URL(r.request().url());const path=url.pathname
if(!files.has(path)||url.hostname!=='127.0.0.1')return r.abort()
return r.fulfill({status:200,body:files.get(path),contentType:({'.js':'text/javascript','.css':'text/css','.html':'text/html'})[extname(path)]})})
page.on('pageerror',e=>console.error(e.message.slice(0,360)))
const names = ['sheet.jpg', 'shot-1.jpg', 'shot-2.jpg', 'shot-3.jpg', 'shot-4.jpg', 'previs.mp4']
await mkdir(outputDir)
await page.exposeFunction('storeTest', async (i, data) => {
  assert(names[i])
  const name = i === 5 && data.startsWith('data:video/webm') ? 'previs.webm' : names[i]
  await writeFile(resolve(outputDir, name), Buffer.from(data.split(',')[1], 'base64'), { flag: 'wx' })
})
await page.goto('http://127.0.0.1:5178/index.html',{timeout:30000})
const result=await (await page.waitForFunction(()=>globalThis.__test,null,{timeout:210000})).jsonValue()
if (result.err) throw Error(result.err)
assert.deepEqual(result.notes, [])
assert.equal(result.aborted, false)
assert.equal(result.format,sample.format)
assert.equal(result.frames.length,4)
assert(result.frames.every(n=>n>500))
assert(result.pic>500 && result.sheet>500 && result.video[1]>10000 && result.script)
assert.equal(result.result.nodes,7)
await writeFile(resolve(outputDir, 'script.txt'), result.script, {flag:'wx'})
const seconds = await page.evaluate(async () => {
  const v = document.createElement('video')
  v.src = globalThis.__movieURL
  await new Promise((resolve,reject) => {v.onloadedmetadata = resolve;v.onerror=()=>reject(Error('无法读取导出时长'))})
  return v.duration
})
assert(Math.abs(seconds - sample.duration) <= 1 / 24, '导出时长不符')
console.log(JSON.stringify({outputDir,seconds,format:result.format,frames:result.frames.length,video:result.video,nodes:result.result.nodes,notes:result.notes}))
}finally{await browser.close()}
