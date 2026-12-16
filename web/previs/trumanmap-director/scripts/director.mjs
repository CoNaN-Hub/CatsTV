// Runtime API for Node 22+ and current browsers/bundlers with JSON module support.
// The small checker below covers exactly the keywords used in plan.schema.json.
import planSchema from '../references/plan.schema.json' with { type: 'json' }
export { planSchema }

const own = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key)
const ms = n => Math.round(n * 1000)
function shape(schema, value, path, fail, millis) {
  const t = schema.type
  const ok = t === 'object' ? value !== null && typeof value === 'object' && !Array.isArray(value)
           : t === 'array' ? Array.isArray(value)
           : t === 'integer' ? Number.isInteger(value)
           : t === 'number' ? Number.isFinite(value) : typeof value === t
  if (!ok) return fail(path, '需要 ' + t)
  if (own(schema, 'const') && schema.const !== value) fail(path, '预期值为 ' + schema.const)
  if (schema.enum && !schema.enum.includes(value)) fail(path, '可选值为 ' + schema.enum.join('、'))
  if (t === 'object') {
    for (const key of schema.required) if (!own(value, key)) fail(path + '.' + key, '缺少字段')
    for (const [key, v] of Object.entries(value)) {
      if (own(schema.properties, key)) shape(schema.properties[key], v, path + '.' + key, fail, millis)
      else if (schema.additionalProperties === false) fail(path + '.' + key, '未知字段')
    }
  } else if (t === 'array') {
    if (value.length < schema.minItems || value.length > schema.maxItems)
      return fail(path, '数量应为 ' + schema.minItems + ' 至 ' + schema.maxItems)
    for (let i=0; i<value.length; i++) shape(schema.items, value[i], path+'['+i+']', fail, millis)
  } else if (t === 'string') {
    const n = [...value].length
    if (n < schema.minLength || n > schema.maxLength || (schema.pattern && !new RegExp(schema.pattern).test(value)))
      fail(path, '文本为空或超出长度限制')
    if (value !== value.trim()) fail(path, '请去除首尾空白')
  } else if (t === 'number' || t === 'integer') {
    if (value < schema.minimum || value > schema.maximum) fail(path, '数值超出范围')
    if (millis && t === 'number' && Math.abs(value * 1000 - ms(value)) > 1e-6) fail(path, '秒数最多三位小数')
  }
}

// Covers the fixed schema subset shipped with the six skills, not an arbitrary JSON Schema.
export function validateShape(schema, value) {
  const issues = []
  shape(schema, value, '$', (path,message) => issues.push({path,message}), false)
  return issues
}

/** Returns an empty list for a valid v1 plan. This checks intent, not rendered geometry. */
export function validatePlan(plan, { props } = {}) {
  const issues = []
  const fail = (path, message) => { issues.push({path, message}) }
  shape(planSchema, plan, '$', fail, true)
  if (issues.length) return issues
  const names = new Set()
  const targets = props === undefined ? null : new Set(props)
  plan.cast.forEach(({name}, i) => {
    if (names.has(name)) fail('$.cast['+i+'].name', '演员重名')
    names.add(name)
  })
  const total = ms(plan.duration), ends = new Map(), speech = new Map()
  for (const [i, a] of plan.actions.entries()) {
    const p = '$.actions['+i+']'
    const t=ms(a.at), end=t+ms(a.seconds)
    if (!names.has(a.who)) fail(p+'.who','角色未列入 cast')
    if (a.face && (!names.has(a.face) || a.face === a.who)) fail(p+'.face','需要另一位已声明的角色')
    if (['走到','跑到','看向'].includes(a.do) && !a.to) fail(p+'.to','缺少动作目标')
    if (a.to && (a.to === a.who || (!names.has(a.to) && targets && !targets.has(a.to)))) fail(p+'.to','动作目标无效或不存在')
    if (a.do === '停下') {
      if (!ends.has(a.who)) fail(p+'.do','开场静止请使用站着，停下需要此前已有动作')
      if (ms(a.seconds)<500) fail(p+'.seconds','停下至少需要 0.5 秒，否则引擎会延长动作')
    }
    if (t < (ends.get(a.who) ?? 0)) fail(p+'.at','同一演员的动作倒序或重叠')
    ends.set(a.who,end)
    if (end>total) fail(p+'.seconds','动作超出片长')
    if (a.do === '说话') {
      if (!a.line) fail(p+'.line','缺少对白原文')
      const k=t+'/'+end
      if (speech.has(k)) fail(p+'.line','同段有两句对白，请拆开')
      speech.set(k,{text:a.who+'：'+a.line, path:p+'.line'})
    } else if (a.line) fail(p+'.line','请将台词写在说话动作上')
  }
  let cursor=0
  for (const [i,s] of plan.shots.entries()) {
    const p='$.shots['+i+']', t=ms(s.start), end=t+ms(s.seconds)
    if (s.who && !names.has(s.who)) fail(p+'.who','主体未列入 cast')
    if (!s.who && (!['全景','大全景'].includes(s.size) || s.move==='跟拍' || s.side)) fail(p+'.who','此构图需要指定主体')
    if (s.side && /^过肩/.test(s.side)) {
      const other=s.side.replace(/^过肩[:：]/,'')
      if (other === s.who || !names.has(other)) fail(p+'.side','过肩镜头需要另一位角色，格式为 过肩:姓名')
    } else if (s.side && !['左侧','右侧','背后','正面'].includes(s.side)) fail(p+'.side','请用左侧、右侧、背后、正面或过肩:姓名')
    if (t!==cursor) fail(p+'.start',t>cursor?'时间轴留有空档':'镜头重叠或倒序')
    cursor=end
    const k=t+'/'+end, line=speech.get(k)
    if (s.line!==line?.text) fail(p+'.line','字幕应与同起止时间的说话动作匹配，包含说话人和全角冒号')
    speech.delete(k)
  }
  for (const entry of speech.values()) fail(entry.path,'缺少同起止时间的对白镜头')
  if (cursor!==total) fail('$.duration','最后一镜结束时间与总时长不同')
  return issues
}

/** Inclusive, zero-based sample frame numbers. Shot numbers are one-based. */
export function reviewFrames(plan, fps=24) {
  const issues=validatePlan(plan)
  if (issues.length) throw new Error(issues[0].path+' '+issues[0].message)
  if (!Number.isFinite(fps) || fps<=0) throw new RangeError('无效帧率')
  const firstAt = t => Math.ceil(t*fps/1000 - 1e-8)
  return plan.shots.map((shot,i) => {
    const start = ms(shot.start)
    const first = firstAt(start), last = firstAt(start+ms(shot.seconds))-1
    if (last<first) throw new RangeError('第'+(i+1)+'镜没有可用帧')
    return {shot:i+1,frames:[...new Set([first,Math.floor((first+last)/2),last])]}
  })
}
