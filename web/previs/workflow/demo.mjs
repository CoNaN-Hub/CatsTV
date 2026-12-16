// Offline fixture replay. Never used as a fallback in the product.
import {readFile, writeFile, mkdir} from 'node:fs/promises'
import {resolve, join} from 'node:path'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import assert from 'node:assert/strict'
import {skills,runPrevis} from './index.mjs'

const root=resolve(import.meta.dirname,'..')
const output=resolve(process.argv[2] || 'previs-demo-'+Date.now())
const read=async file=>JSON.parse(await readFile(join(root,file),'utf8'))
const save=(name,data)=>writeFile(join(output,name+'.json'),JSON.stringify(data,null,2)+'\n',{flag:'wx'})
await mkdir(output)
const calls=[]
const generate=async ({id})=>{
  calls.push(id)
  return read(skills.find(s=>s.id===id).example)
}
const stages=await read('scene-designer/references/stages.json')
const input={
  script:'黄昏，站台。小满走近在旧箱子旁等候的陈叔。小满：末班车走了吗？陈叔：走了。我等的是你。小满看向他。',
  duration:14,format:'16:9',stages
}
let compilation
const render=async ({plan,scene})=>{
  assert.equal(scene.stageId,'station')
  await save('plan',plan)
  await save('scene',scene)
  // The CLI only compiles a document. Actual media is produced by the separate browser test.
  const {stdout}=await promisify(execFile)(process.execPath,[
    join(root,'TrumanMap/compile-plan.mjs'),join(output,'plan.json'),
    join(output,'document.json'),join(root,'scene-designer/references/station.json'),join(output,'scene.json')
  ])
  compilation=JSON.parse(stdout)
  assert.equal(compilation.tracks,2)
  assert.equal(compilation.shots,4)
  assert.equal(compilation.duration,14)
  assert.deepEqual(compilation.notes,[])
  const doc=JSON.parse(await readFile(join(output,'document.json'),'utf8'))
  for(const {who,at} of scene.blocking) {
    const p=doc.objects.find(o=>o.name===who).position
    assert(Math.hypot(p.x-at[0],p.z-at[1])<0.02)
  }
  return {notes:compilation.notes,fps:24}
}
const result=await runPrevis(input,{generate,render,askReviewer:true})
assert.deepEqual(calls,skills.map(s=>s.id))
assert.equal(result.review.status,'unverified')
assert.equal(result.drafts.shots.length,4)
assert.equal(result.drafts.subtitles.length,2)
for (const name of ['acting','cinematography','frames','review','drafts']) await save(name,result[name])
console.log(JSON.stringify({mode:'fixture-replay',calls,output,shots:compilation.shots,seconds:compilation.duration,
  tracks:compilation.tracks,review:result.review.status,drafts:result.drafts.shots.length},null,2))
