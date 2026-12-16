// Pure ESM. Plan and model output are first checked by the host against their JSON schemas.
const shotMedia = new Set(['clip', 'frame', 'views'])
const namedMedia = new Set(['character', 'scene', 'prop'])
const kinds = new Set([...shotMedia, ...namedMedia, 'previs'])
const cameraKeys = ['who', 'size', 'angle', 'move', 'side']
const isText = value => typeof value === 'string' && value.trim().length > 0 && value === value.trim()
const ms = seconds => Math.round(seconds * 1000)

function speechFor(shot, plan) {
  return plan.actions.find(a => a.do === '说话' && a.at === shot.start && a.seconds === shot.seconds)
}

/** Verify cross-document invariants without accessing the media or changing the inputs. */
export function validateVideo(result, plan, assets = []) {
  const errors = []
  const flag = (path, message) => errors.push({path, message})
  if (plan?.version !== 1 || !Array.isArray(plan.shots) || !plan.shots.length ||
      !Array.isArray(plan.actions) || !Array.isArray(plan.cast)) {
    return [{path:'plan',message:'需要已经校验的 DirectorPlan v1'}]
  }
  if (!Array.isArray(assets)) return [{path:'assets',message:'缺少素材清单，无素材时传空数组'}]
  if (result?.version !== 1) flag('$.version','视频提示词需要版本 1')
  if (result?.mode !== 'draft') flag('$.mode','仅接受可编辑草稿')
  if (result?.format !== plan.format) flag('$.format','与导演计划的画幅不符')
  if (!Array.isArray(result?.shots) || result.shots.length !== plan.shots.length) {
    flag('$.shots','镜头数量应与导演计划相同')
    return errors
  }
  const catalog = new Map()
  const bindings = new Map()
  const actors = new Set(plan.cast.map(c => c.name))
  assets.forEach((asset, i) => {
    const path = 'assets[' + i + ']'
    if (!isText(asset?.id) || catalog.has(asset.id)) return flag(path+'.id','素材 ID 为空或重复')
    if (!kinds.has(asset.kind)) flag(path+'.kind','未知素材类型')
    if (asset.shot !== undefined &&
        (!Number.isInteger(asset.shot) || asset.shot < 1 || asset.shot > plan.shots.length)) {
      flag(path+'.shot','素材镜号无效或超出当前计划')
    }
    catalog.set(asset.id, asset)
  })
  for (let i = 0; i < plan.shots.length; i++) {
    const path = '$.shots[' + i + ']'
    const shot = result.shots[i], source = plan.shots[i]
    if (!shot || typeof shot !== 'object') {
      flag(path,'缺少本镜草稿')
      continue
    }
    if (shot.shot !== i + 1) flag(path+'.shot','镜号应从 1 开始且连续有序')
    for (const key of ['start', 'seconds']) {
      if (shot[key] !== source[key]) flag(path+'.'+key,'请保留原镜头的时码和时长')
    }
    for (const key of cameraKeys) {
      if (shot.camera?.[key] !== (source[key] ?? '')) flag(path+'.camera.'+key,'机位参数与定稿不符')
    }
    const speech = speechFor(source, plan)
    if (shot.line !== (source.line ?? '') || shot.line !== (speech ? speech.who+'：'+speech.line : '')) {
      flag(path+'.line','需保留原说话人、原文和标点，无对白填写空串')
    }
    for (const key of ['prompt', 'continuityIn', 'continuityOut']) {
      if (!isText(shot[key])) flag(path+'.'+key,'请填写内容并去掉首尾空白')
    }
    if (i && shot.continuityIn !== result.shots[i-1]?.continuityOut) {
      flag(path+'.continuityIn','请与上一镜的 continuityOut 对齐')
    }
    if (!Array.isArray(shot.references)) {
      flag(path+'.references','无素材时填写空数组')
      continue
    }
    const used = new Set()
    for (const [j, ref] of shot.references.entries()) {
      const p = path + '.references[' + j + ']'
      const asset = catalog.get(ref?.id)
      if (!asset) {
        flag(p+'.id','没有这个素材 ID')
        continue
      }
      if (used.has(ref.id)) flag(p+'.id','同一镜头内无需重复引用')
      used.add(ref.id)
      if (ref.kind !== asset.kind) flag(p+'.kind','引用类型与素材清单不一致')
      if ((shotMedia.has(asset.kind) || asset.shot !== undefined) && asset.shot !== i + 1) {
        flag(p+'.id','需要明确属于当前镜头的素材')
      }
      if (namedMedia.has(asset.kind)) {
        if (!isText(ref.target)) flag(p+'.target','请标明参考对象')
        if (asset.kind === 'character') {
          if (!actors.has(ref.target)) flag(p+'.target','角色不在本场演员表中')
          if (actors.has(asset.label) && asset.label !== ref.target) flag(p+'.target','角色名与素材标注冲突')
          if (bindings.has(ref.id) && bindings.get(ref.id) !== ref.target) flag(p+'.target','同一人物参考不能在镜间换人')
          bindings.set(ref.id, ref.target)
        }
      } else if (ref.target !== '') flag(p+'.target','镜头参考或整场预演的 target 请填空串')
    }
  }
  return errors
}

// Preserve action phase when an action crosses a cut. All intervals are half-open.
export function localActions(shot, plan) {
  const cut = ms(shot.start), end = cut + ms(shot.seconds)
  return plan.actions.flatMap(action => {
    const begin = ms(action.at), finish = begin + ms(action.seconds)
    const from = Math.max(cut, begin), to = Math.min(end, finish)
    if (to <= from) return []
    return [{
      who:action.who, do:action.do, to:action.to ?? '', face:action.face ?? '',
      at:(from-cut)/1000, seconds:(to-from)/1000,
      sourceOffset:(from-begin)/1000, sourceSeconds:action.seconds
    }]
  })
}

/** Return detached, local editor data. Timed subtitles use absolute scene seconds. */
export function prepareVideoDrafts(result, plan, assets = [], review) {
  const problems = validateVideo(result, plan, assets)
  if (problems.length) throw new Error(problems.map(p => p.path+' '+p.message).join('\n'))
  const validReview = review?.version === 1 && Array.isArray(review.issues) &&
                      Array.isArray(review.unchecked) && ['pass','unverified','revise'].includes(review.status)
  const checked = validReview ? structuredClone(review)
    : {version:1, status:'unverified', issues:[], unchecked:['未提供完整的复核结果']}
  if (checked.issues.length) checked.status = 'revise'
  if (checked.status === 'pass' && checked.unchecked.length) checked.status = 'unverified'

  const subtitles = []
  const shots = result.shots.map(shot => {
    const {shot:number, start, seconds, prompt, camera, continuityIn, continuityOut} = shot
    const speech = speechFor(shot, plan)
    const dialogue = speech ? {speaker:speech.who, text:speech.line} : null
    if (dialogue) subtitles.push({
      shot:number, start, end:(ms(start)+ms(seconds))/1000, ...dialogue
    })
    const refs = shot.references.map(({id,kind,target}) => ({id,kind,target}))
    return {
      shot:number, start, seconds, prompt, camera:{...camera}, continuityIn, continuityOut,
      actions:localActions(shot,plan), dialogue,
      references:refs.filter(r => r.kind !== 'previs'),
      context:refs.filter(r => r.kind === 'previs')
    }
  })
  return {version:1, mode:'draft', format:plan.format, review:checked, shots, subtitles}
}
