// Cross-stage checks. These functions don't call a model, read media or modify input.
import { validateShape, validatePlan, reviewFrames } from '../trumanmap-director/scripts/director.mjs'
import { validateScene } from '../scene-designer/scripts/scene.mjs'
import { mergeReviews } from '../previs-reviewer/scripts/review.mjs'
import { validateVideo } from '../video-director/scripts/video.mjs'

const ms = seconds => Math.round(seconds * 1000)
const same = (a, b) => {
  if (a === b) return true
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false
  return Object.keys(a).length === Object.keys(b).length &&
    Object.keys(a).every(k => Object.hasOwn(b,k) && same(a[k],b[k]))
}
const during = cut => a => ms(a.at) < ms(cut.start)+ms(cut.seconds) && ms(a.at)+ms(a.seconds) > ms(cut.start)
const castNames = cast => cast.map(c => c.name)
const speaking = actions => actions.filter(a => a.do === '说话')
  .map(({who,at,seconds,line}) => ({who,at,seconds,line})).sort((a,b)=>a.at-b.at)
const problem = (path,message) => ({path,message})

export function checkResult(id, schema, input, out) {
  const errors = validateShape(schema, out)
  if (errors.length) return errors
  const {plan, lockedShots=[]} = input
  const flag = (path,message) => errors.push(problem(path,message))
  switch (id) {
    case 'trumanmap-director': {
      if (input.format && out.format !== input.format) flag('$.format','请保留指定画幅')
      if (input.duration != null && out.duration !== input.duration) flag('$.duration','请保留指定时长')
      const targets = input.props ?? input.stages?.flatMap(s=>s.props)
      errors.push(...validatePlan(out, {props: targets}))
      if (plan && input.targetShots) {
        if (!same(out.cast,plan.cast)) flag('$.cast','局部返修需保留原角色')
        if (!same(speaking(out.actions),speaking(plan.actions))) flag('$.actions','不可改动对白和对应时间')
        if (out.shots.length!==plan.shots.length) flag('$.shots','局部返修不能增减镜头')
        plan.shots.forEach((cut,i)=>{
          const shot=out.shots[i]
          if (!shot || shot.start!==cut.start || shot.seconds!==cut.seconds || shot.line!==cut.line) {
            flag('$.shots['+i+']','需保留原切点和字幕')
          }
          if (!lockedShots.includes(i+1)) return
          if (!same(shot,cut)) flag('$.shots['+i+']','锁定镜头不得修改')
          if (!same(plan.actions.filter(during(cut)),out.actions.filter(during(cut)))) {
            flag('$.actions','不得改变与锁定镜头 '+(i+1)+' 相交的动作')
          }
        })
      }
      break
    }
    case 'scene-designer':
      errors.push(...validateScene(out, plan, input.stages ?? []))
      break
    case 'acting-director': {
      if (!same(castNames(out.cast),castNames(plan.cast))) flag('$.cast','不能新增、更名或调整演员顺序')
      if (!same(speaking(out.actions),speaking(plan.actions))) flag('$.actions','说话人、原词、对白起止时间需保持不变')
      errors.push(...validatePlan({...plan, cast:out.cast, actions:out.actions}, {props:input.props ?? []}))
      out.cues.forEach((cue,i)=>{
        if (!plan.cast.some(c=>c.name===cue.who)) flag('$.cues['+i+'].who','未声明该演员')
        if (ms(cue.at)+ms(cue.seconds)>ms(plan.duration) ||
            [cue.at,cue.seconds].some(n=>Math.abs(ms(n)-1000*n)>1e-6)) flag('$.cues['+i+']','时间须在场内且精确到毫秒')
      })
      for(const n of lockedShots) {
        const cut=plan.shots[n-1]
        if (!cut || !same(plan.actions.filter(during(cut)),out.actions.filter(during(cut)))) {
          flag('$.actions','不得改变与锁定镜头 '+n+' 相交的动作')
        }
      }
      break
    }
    case 'cinematography':
      if (out.coverage.length!==plan.shots.length || out.shots.length!==plan.shots.length) {
        flag('$.shots','镜头与摄影说明须同原镜数一致')
      }
      errors.push(...validatePlan({...plan,shots:out.shots}))
      out.shots.forEach((s,i) => {
        const original=plan.shots[i]
        if (out.coverage[i]?.shot!==i+1) flag('$.coverage['+i+'].shot','应按原顺序填写镜号')
        if (!original || s.start!==original.start || s.seconds!==original.seconds || s.line!==original.line) {
          flag('$.shots['+i+']','摄影阶段不能修改切点或字幕')
        }
        if (lockedShots.includes(i+1) && !same(s,original)) flag('$.shots['+i+']','锁定镜头不得修改')
      })
      break
    case 'previs-reviewer': {
      try { mergeReviews(out) } catch (e) { flag('$.status', e.message) }
      const ranges=reviewFrames(plan,input.fps)
      out.issues.forEach(({shot,frame},i) => {
        const frames=ranges[shot-1]?.frames
        if (!frames || frame<frames[0] || frame>frames.at(-1)) flag('$.issues['+i+']','帧号不属于本镜')
        if (input.frameBatch && !input.attachments.some(a=>a.shot===shot && a.frame===frame)) {
          flag('$.issues['+i+']','请只报告本批实际附图的镜号和帧号')
        }
      })
      if (out.status==='pass' && !input.attachments?.length) {
        flag('$.status','缺少成片或画面附件时不能判定视觉复核通过')
      }
      break
    }
    case 'video-director':
      errors.push(...validateVideo(out,plan,input.assets??[]))
      break
    default: throw Error('未知 Skill '+id)
  }
  return errors
}
