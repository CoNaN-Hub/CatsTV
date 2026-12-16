// 仅检查宿主提供的测量值。输入为已校验的 DirectorPlan v1，单位见 references/evidence.md。
const owners = new Set(['scene-designer', 'acting-director', 'cinematography', 'trumanmap-director', 'host'])
const finite = Number.isFinite
const hasText = text => typeof text === 'string' && text.trim().length > 0
const ms = t => Math.round(t * 1000)
const format = value => Number(value.toFixed(3)).toString()

function report(issues, unchecked) {
  const status = issues.length ? 'revise' : unchecked.length ? 'unverified' : 'pass'
  return { version: 1, status, issues, unchecked }
}

// 与 DirectorPlan 的 reviewFrames 采用相同的毫秒时间轴及半开区间。
function shotRanges(plan, fps) {
  if (!finite(fps) || fps <= 0) throw new RangeError('帧率必须为有限正数')
  if (plan?.version !== 1 || !Array.isArray(plan.cast) || !Array.isArray(plan.shots) || !plan.shots.length) {
    throw new TypeError('请先校验 DirectorPlan v1')
  }
  const at = n => Math.ceil(n * fps / 1000 - 1e-8)
  return plan.shots.map((cut, index) => {
    const first = at(ms(cut.start))
    const last = at(ms(cut.start) + ms(cut.seconds)) - 1
    if (!Number.isSafeInteger(first) || !Number.isSafeInteger(last) || last < first) {
      throw new RangeError('第 ' + (index + 1) + ' 镜没有可用帧')
    }
    const names = cut.who ? [cut.who] : plan.cast.map(actor => actor.name)
    const expected = names.length ? names : ['']
    const required = new Map()
    for (const frame of [first, Math.floor((first + last) / 2), last]) required.set(frame, new Set(expected))
    return { first, last, required, cut }
  })
}

/** 只判断采样覆盖和几何数值，不读取图像。contact 表示该脚预期接触承托面。 */
export function checkEvidence(plan, fps = 24, evidence = []) {
  const ranges = shotRanges(plan, fps)
  if (!Array.isArray(evidence)) throw new TypeError('evidence 需要数组')
  if (!evidence.length) return report([], ['未收到当前成片的逐帧测量记录，无法核实取样覆盖和几何状态。'])
  const cast = new Set(plan.cast.map(actor => actor.name))
  const issues = []
  const unchecked = new Set()
  const seen = new Set()
  const inside = new Set()

  for (const [i, entry] of evidence.entries()) {
    const { shot, frame, who, contact, footY, surfaceY, headTop, visible, allowCrop, expectedVisible, cameraInside } = entry ?? {}
    const range = Number.isSafeInteger(shot) && ranges[shot - 1]
    if (!range || !Number.isSafeInteger(frame) || frame < range.first || frame > range.last) {
      unchecked.add('evidence[' + i + '] 镜号或帧号与当前剪辑不符，请重新采样。')
      continue
    }
    const key = shot + '/' + frame
    const where = '第 ' + shot + ' 镜第 ' + frame + ' 帧'
    const issue = (owner, problem, fix) => issues.push({ shot, frame, owner, problem, fix })
    if (cameraInside === true && !inside.has(key)) {
      issue('cinematography', '机位进入布景实体，可能遮挡成片。', '沿机位路径检查交点，移动穿入实体的关键帧并复看相邻帧。')
      inside.add(key)
    }
    if (cameraInside !== undefined && typeof cameraInside !== 'boolean') unchecked.add(where + '的机位碰撞标记无效。')
    if (!cast.size && who === undefined && typeof cameraInside === 'boolean') {
      range.required.get(frame)?.delete('')
      continue
    }
    if (!cast.has(who)) {
      unchecked.add('evidence[' + i + '] 缺少有效角色名或空镜机位测量。')
      continue
    }
    const id = key + '/' + who
    if (seen.has(id)) unchecked.add(where + '的' + who + '存在重复记录，请合并同一版的测量值。')
    seen.add(id)
    range.required.get(frame)?.delete(who)
    const missing = []
    if (typeof contact !== 'boolean') missing.push('支撑状态')
    if (contact === true && (!finite(footY) || !finite(surfaceY))) missing.push('支撑脚和承托面的世界高度')
    if (contact === false && expectedVisible === false &&
        !(finite(footY) && finite(surfaceY)) && typeof cameraInside !== 'boolean') missing.push('有效几何测量')
    if (typeof contact === 'boolean' && finite(footY) && finite(surfaceY)) {
      const gap = footY - surfaceY
      if (gap < -0.030000001) {
        issue('scene-designer', who + '脚底低于承托面 ' + format(-gap) + ' 米，出现陷地。',
          '在该脚位置重测可走表面，校正局部落脚点和通过该处的路径。')
      } else if (contact && gap > 0.030000001) {
        issue('acting-director', who + '支撑脚高于承托面 ' + format(gap) + ' 米，出现悬空。',
          '核对支撑脚、根节点高度和接触时刻，只调整此段落脚动作。')
      }
    }
    if (expectedVisible !== undefined && typeof expectedVisible !== 'boolean') missing.push('可见性意图')
    if (expectedVisible !== false) {
      if (visible === false) {
        issue('cinematography', who + '应当可见，测量中主体不可见。',
          '检查前景与机位之间的遮挡和主体投影，微调角度后复查该帧。')
      } else if (visible !== true) missing.push('主体可见性')
      if (allowCrop !== undefined && typeof allowCrop !== 'boolean') missing.push('裁切意图')
      if (allowCrop !== true) {
        if (!finite(headTop)) missing.push('头顶投影')
        else if (headTop < 0 && range.cut.size === '特写' && allowCrop === undefined) missing.push('特写裁切意图')
        else if (headTop < 0 || headTop > 1) {
          issue('cinematography', who + '头顶投影超出画幅' + (headTop < 0 ? '上沿' : '下沿') +
            '约 ' + format(100 * (headTop < 0 ? -headTop : headTop - 1)) + '% 画高。',
            '按目标画幅调整取景目标或相机距离，复查运动极值及镜尾。')
        }
      }
    }
    if (missing.length) unchecked.add(where + '的' + who + '待核实' + missing.join('、') + '。')
  }
  ranges.forEach(({ required }, i) => {
    for (const [frame, pending] of required) {
      if (pending.size) unchecked.add('第 ' + (i + 1) + ' 镜第 ' + frame + ' 帧缺少' +
        ([...pending].join('、') || '机位') + '测量。')
    }
  })
  return report(issues, [...unchecked])
}

/** 对同一版剪辑的数值报告和视觉报告取并集；未知项目不会被另一份 pass 抹去。 */
export function mergeReviews(...reports) {
  if (!reports.length) return report([], ['未收到复核报告。'])
  const issues = new Map()
  const unchecked = new Set()
  for (const r of reports) {
    if (r?.version !== 1 || !Array.isArray(r.issues) || !Array.isArray(r.unchecked) ||
        !r.unchecked.every(hasText) || r.status !== report(r.issues, r.unchecked).status) {
      throw new TypeError('复核报告结构或状态不一致')
    }
    for (const { shot, frame, owner, problem, fix } of r.issues) {
      if (!Number.isSafeInteger(shot) || shot < 1 || shot > 200 || !Number.isSafeInteger(frame) || frame < 0 ||
          !owners.has(owner) || !hasText(problem) || !hasText(fix)) throw new TypeError('复核问题字段无效')
      const issue = { shot, frame, owner, problem, fix }
      issues.set(JSON.stringify(issue), issue)
    }
    r.unchecked.forEach(note => unchecked.add(note))
  }
  return report([...issues.values()], [...unchecked])
}
