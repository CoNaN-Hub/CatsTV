// Node 校验与画布共用同一套指令、协议和调度。演示样例不进入浏览器包。
import manifest from '../skills.json' with { type:'json' }
import { validatePlan, reviewFrames } from '../trumanmap-director/scripts/director.mjs'
import { checkEvidence, mergeReviews } from '../previs-reviewer/scripts/review.mjs'
import { prepareVideoDrafts } from '../video-director/scripts/video.mjs'
export { localActions } from '../video-director/scripts/video.mjs'
import { checkResult } from './checks.mjs'
export { checkResult, validatePlan, reviewFrames, checkEvidence, mergeReviews, prepareVideoDrafts }

const resources = import.meta.env?.BASE_URL
  ? import.meta.glob(['../*/SKILL.md','../*/references/*.schema.json','../*/references/*.md'],
      {query:'?raw',import:'default'})
  : null
const read = async file => {
  if (resources) {
    const load=resources['../'+file]
    if (!load) throw Error('缺少白模预演资源 '+file)
    return load()
  }
  const fs='node:fs/promises'
  const {readFile}=await import(/* @vite-ignore */ fs)
  return readFile(new URL(/* @vite-ignore */ '../'+file, import.meta.url), 'utf8')
}
const registry = manifest.skills
const guide = {
  'trumanmap-director':'trumanmap-director/references/execution.md',
  'previs-reviewer':'previs-reviewer/references/evidence.md'
}
export const skills = structuredClone(registry)
const partial = message => ({version:1,status:'unverified',issues:[],unchecked:[message]})
const clone = value => structuredClone(value)

export async function loadSkill(id) {
  const spec = registry.find(s=>s.id===id)
  if (!spec) throw new Error('未注册的 Skill '+id)
  const [body, schema, reference] = await Promise.all([
    read(spec.entry), read(spec.schema), guide[id] && read(guide[id])
  ])
  const instructions = [body.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '').trim(),reference]
    .filter(Boolean).join('\n\n')
  return {id, instructions, schema:JSON.parse(schema)}
}

export class SkillError extends Error {
  constructor(id, issues) {
    super(id+' '+issues.slice(0,6).map(e=>e.path+' '+e.message).join(' / '))
    this.id=id
    this.issues=issues
  }
}
function requirePlan(plan, props) {
  const errors=validatePlan(plan,{props})
  if (errors.length) throw new SkillError('trumanmap-director',errors)
}

// generate receives {id, instructions, schema, input, attempt, feedback, signal}.
// Only malformed model output is retried. Network errors and cancellation go straight to the host.
export async function runSkill(id, input, options={}) {
  const {generate, signal, attempts=1}=options
  if (typeof generate!=='function') throw new TypeError('须传入宿主的 generate 回调')
  if (!Number.isInteger(attempts) || attempts<1 || attempts>3) throw new RangeError('attempts 需为 1 到 3')
  if (id!=='trumanmap-director') requirePlan(input.plan)
  if (input.lockedShots?.some(n=>!Number.isInteger(n) || !input.plan?.shots[n-1])) {
    throw new Error('锁定镜号必须指向已有的镜头')
  }
  signal?.throwIfAborted()
  const skill=await loadSkill(id)
  let feedback=[]
  for(let attempt=1;attempt<=attempts;attempt++) {
    signal?.throwIfAborted()
    const raw=await generate({...clone(skill),input:clone(input),attempt,feedback:clone(feedback),signal})
    signal?.throwIfAborted()
    let out
    try { out=typeof raw==='string'? JSON.parse(raw):clone(raw) }
    catch { feedback=[{path:'$',message:'请返回单个 JSON 对象，去除说明和代码围栏'}]; continue }
    feedback=checkResult(id,skill.schema,input,out)
    if (!feedback.length) return out
  }
  throw new SkillError(id,feedback)
}

// Phase A. Use a saved DirectorPlan for a revision or use the whitebox director for a new scene.
export async function preparePrevis(input, options={}) {
  const {script='',format,duration,stages=[],lockedShots=[],direction='',plan:baseline}=input
  if (!baseline && !script.trim()) throw new Error('需要一场剧本或已有的导演计划')
  if (lockedShots.length && !baseline) throw new Error('锁镜需要已有计划')
  if (!Array.isArray(stages) || stages.some(s=>!s.id || !Array.isArray(s.props)) ||
      new Set(stages.map(s=>s.id)).size!==stages.length) throw new Error('请使用唯一的布景 ID 和物件清单')
  const context={script,direction}
  const origin=baseline ? clone(baseline) :
    await runSkill('trumanmap-director',{...context,format,duration,stages},options)
  requirePlan(origin)
  if (lockedShots.some(n=>!Number.isInteger(n) || !origin.shots[n-1])) throw new Error('无效的锁定镜号')
  if ((format && format!==origin.format) || (duration!=null && duration!==origin.duration)) {
    throw new Error('画幅或时长与基线冲突，请先更新导演计划')
  }
  const sceneInput={...context,plan:origin,stages,lockedShots}
  const scene=input.scene ? clone(input.scene) : await runSkill('scene-designer',sceneInput,options)
  if(input.scene) {
    const {schema}=await loadSkill('scene-designer')
    const issues=checkResult('scene-designer',schema,sceneInput,scene)
    if (issues.length) throw new SkillError('scene-designer',issues)
  }
  const common={...context,scene,lockedShots}
  const staged={...origin,setting:scene.setting}
  const acting=await runSkill('acting-director',{...common,plan:staged,props:scene.props},options)
  const performed={...staged,cast:acting.cast,actions:acting.actions}
  const cinematography=await runSkill('cinematography',{...common,plan:performed,acting},options)
  const plan={...performed,shots:cinematography.shots}
  requirePlan(plan,scene.props)
  return clone({version:1,plan,scene,acting,cinematography})
}

// Phase B. Upload/render outside this module. attachments describe real frames passed to
// the vision model by the host. Numeric checks and the visual report are separate.
export async function finishPrevis(prepared, media={}, options={}) {
  const {plan,scene,acting,cinematography}=prepared
  const {fps=24,evidence=[],notes=[],attachments=[],assets=[],style='',actualDuration}=media
  requirePlan(plan,scene?.props)
  options.signal?.throwIfAborted()
  const frames=reviewFrames(plan,fps)
  const numeric=checkEvidence(plan,fps,evidence)
  const reports=[numeric]
  const reviewerInput={plan,fps,frames,evidence,notes,attachments,actualDuration,coverage:cinematography?.coverage}
  if (attachments.length || options.askReviewer) {
    reports.push(await runSkill('previs-reviewer',reviewerInput,options))
  }
  if (!attachments.length) reports.push(partial(media.visualUnchecked || '未提供成片或抽帧，视觉复核待完成。'))
  if (notes.length) reports.push(partial('请复核编译提示 '+notes.join(' / ')))
  if (!Number.isFinite(actualDuration)) reports.push(partial('未核对实际成片时长。'))
  else if (Math.abs(actualDuration-plan.duration)>1/fps+1e-6) {
    reports.push({version:1,status:'revise',unchecked:[],issues:[{
      shot:frames.length,frame:frames.at(-1).frames.at(-1),owner:'trumanmap-director',
      problem:'实际片长 '+actualDuration+' 秒与计划 '+plan.duration+' 秒相差超过一帧',
      fix:'核对末镜、演绎及导出范围，重新生成成片和抽帧表。'
    }]})
  }
  const review=mergeReviews(...reports)
  if (options.drafts===false) return {frames,review}
  const video=await runSkill('video-director',{plan,scene,acting,cinematography,review,assets,style},options)
  return {frames,review,video,drafts:prepareVideoDrafts(video,plan,assets,review)}
}

// Convenience wrapper. For interactive editing, use the two phases separately instead.
export async function runPrevis(input, options={}) {
  const prepared=await preparePrevis(input,options)
  options.signal?.throwIfAborted()
  const media=options.render ? await options.render(clone(prepared),options.signal) : {}
  const finished=await finishPrevis(prepared,{assets:input.assets,style:input.style,...media},options)
  return {...prepared,...finished}
}
