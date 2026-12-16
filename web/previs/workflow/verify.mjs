// Run from any directory with Node 24. No model, browser or npm install required.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { skills, runPrevis, preparePrevis, finishPrevis, runSkill, checkEvidence, reviewFrames, SkillError } from './index.mjs'
const read=async name=>JSON.parse(await readFile(new URL('../'+name,import.meta.url),'utf8'))
const output=Object.fromEntries(await Promise.all(skills.map(async s=>[s.id,await read(s.example)])))
const generate=async ({id})=>structuredClone(output[id])
const stages=await read('scene-designer/references/stages.json')
const input={script:'测试回放',format:'16:9',duration:14,stages}
const sample=await runPrevis(input,{generate,askReviewer:true})
assert.equal(sample.drafts.mode,'draft')
assert.equal(sample.drafts.shots.length,4)
assert.equal(sample.drafts.subtitles.length,2)
assert.equal(sample.drafts.review.status,'unverified')
assert.equal(sample.frames.at(-1).frames.at(-1),335)
assert.equal(sample.scene.stageId,'station')
const plan=sample.plan
const cases=[
  ['trumanmap-director',input,r=>r.actions[0].to='不存在的门'],
  ['scene-designer',{plan,stages},r=>r.blocking[0].at[0]++],
  ['scene-designer',{plan,stages},r=>r.stageId='missing'],
  ['acting-director',{plan},r=>r.actions[2].line='改过的台词'],
  ['acting-director',{plan,lockedShots:[1]},r=>r.actions[0].do='跑到'],
  ['acting-director',{plan},r=>r.cues[0].who='旁观者'],
  ['cinematography',{plan},r=>r.shots[2].start=7],
  ['cinematography',{plan,lockedShots:[2]},r=>r.shots[1].move='推'],
  ['previs-reviewer',{plan,fps:24},r=>{r.status='pass';r.unchecked=[]}],
  ['previs-reviewer',{plan,fps:24},r=>{r.status='revise';r.issues=[{shot:2,frame:244,owner:'host',problem:'待查',fix:'复查'}]}],
  ['video-director',{plan},r=>r.shots[1].references.push({id:'a',kind:'frame',target:''})],
  ['video-director',{plan},r=>r.shots[2].continuityIn='突然换位置'],
  ['video-director',{plan},r=>r.shots[0].seconds++],
  ['video-director',{plan},r=>r.mode='submit']
]
for(const [id,data,change] of cases) {
  const wrong=await generate({id})
  change(wrong)
  await assert.rejects(runSkill(id,data,{generate:()=>wrong}),SkillError,id)
}
// The evidence below is synthetic. No geometry checks are inferred from the plan itself.
const evidence=[{shot:3,frame:244,who:'陈叔',contact:true,footY:0.8,surfaceY:1,headTop:-0.04,visible:true}]
const numberReport=checkEvidence(plan,24,evidence)
assert.deepEqual(numberReport.issues.map(i=>i.owner),['scene-designer','cinematography'])
assert(numberReport.unchecked.length>0)
const flagged=await finishPrevis(sample,{evidence,actualDuration:14.25},{drafts:false})
assert.equal(flagged.review.status,'revise')
assert.equal(flagged.review.issues.length,3)
assert.deepEqual(flagged.frames,reviewFrames(plan))
const full=sample.frames.flatMap(({shot,frames})=>frames.flatMap(frame=>
  (plan.shots[shot-1].who ? [plan.shots[shot-1].who] : plan.cast.map(c=>c.name))
    .map(who=>({shot,frame,who,contact:true,footY:1,surfaceY:1,headTop:0.1,visible:true,cameraInside:false}))))
const measured=await finishPrevis(sample,{evidence:full,actualDuration:14},{drafts:false})
assert.equal(measured.review.status,'unverified')
const visual={version:1,status:'pass',issues:[],unchecked:[]}
const checked=await finishPrevis(sample,{evidence:full,actualDuration:14,attachments:[{id:'synthetic-test'}]},
  {drafts:false,generate:()=>visual})
assert.equal(checked.review.status,'pass')
const base=await read('接入用例/面包店-导演计划.json')
const revised=await preparePrevis({plan:base,lockedShots:[3],direction:'只拉远最后一镜'},{
  generate:({id})=>read('接入用例/竖屏改镜/'+id+'.json')
})
assert.deepEqual(revised.plan.shots.slice(0,3),base.shots.slice(0,3))
assert.equal(revised.plan.shots[3].move,'拉')
assert.equal(revised.plan.duration,9)
assert.equal(base.shots[3].move,'固定')
const repaired=await runSkill('cinematography',{plan},{
  attempts:2,generate:({attempt,feedback})=>{
    if(attempt===1)return 'non-JSON'
    assert.equal(feedback.length,1)
    return JSON.stringify(output.cinematography)
  }
})
assert.equal(repaired.shots.length,4)
const controller=new AbortController()
controller.abort()
await assert.rejects(runSkill('trumanmap-director',input,{generate,signal:controller.signal}),{name:'AbortError'})
console.log('通过六阶段样例、'+cases.length+' 个错误输入、横竖屏改镜、证据合并、返修与取消。未调用模型或外部服务。')

const dir='接入用例/末班车联调/'
const fixture=name=>read(dir+name+'.json')
const prepared={}
for(const key of ['plan','scene','acting','cinematography']) prepared[key]=await fixture(key)
const finished=await finishPrevis(prepared,await fixture('media'),{
  generate:({id})=>fixture(id==='previs-reviewer'?'visual-review':'video')
})
assert.equal(finished.review.status,'revise')
assert.deepEqual(finished.review,await fixture('review'))
assert.deepEqual(finished.drafts,await fixture('drafts'))
assert(finished.drafts.shots.every(s=>s.references.some(r=>r.id==='shot-'+s.shot+'.jpg')))
console.log('通过渲染样例的复核报告和逐镜素材关联检查。')
