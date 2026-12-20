// Pair this semantic check with references/output.schema.json. No engine or I/O required.
const pair = p => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite)
const text = s => typeof s === 'string' && s.trim() !== '' && s.trim() === s

/** Inputs are a scene proposal, its single-scene DirectorPlan v1, and the host's stage catalog. */
export function validateScene(result, plan, stages = []) {
  const issues = []
  const fail = (path, message) => issues.push({ path, message })
  if (!result || result.version !== 1 || typeof result.stageId !== 'string' ||
      !Array.isArray(result.blocking) || !Array.isArray(result.props) || !Array.isArray(result.missing)) {
    return [{ path: '$', message: '请按场景方案 v1 提供完整对象' }]
  }
  if (!Array.isArray(plan?.cast) || !Array.isArray(plan?.actions)) {
    return [{ path: 'plan', message: '请提供包含 cast 和 actions 的导演计划' }]
  }
  if (!Array.isArray(stages)) return [{ path: 'stages', message: '可用布景须为数组' }]
  const cast = new Set(plan.cast.map(member => member.name))
  const selected = result.stageId ? stages.filter(stage => stage?.id === result.stageId) : []
  if (result.stageId && (!text(result.stageId) || selected.length !== 1)) {
    return [{ path: '$.stageId', message: '布景 ID 必须唯一对应宿主清单中的布景，基础白模用空字符串' }]
  }
  const stage = selected[0] ?? { props: [] }
  if (!Array.isArray(stage.props) || !stage.props.every(text) ||
      (stage.marks !== undefined && !Array.isArray(stage.marks))) {
    return [{ path: 'stages', message: '所选布景需要物件名称列表和可选的站位列表' }]
  }
  const available = new Map()
  for (const name of stage.props) available.set(name, (available.get(name) ?? 0) + 1)
  const used = new Set(), missing = new Set()
  result.props.forEach((name, i) => {
    const path = '$.props[' + i + ']'
    if (!available.has(name)) fail(path, '在所选布景中找不到物件，请改用原名或列入 missing')
    else if (available.get(name) > 1 || cast.has(name)) fail(path, '物件名称有歧义，请先为实例取唯一名称')
    if (used.has(name)) fail(path, '请合并重复物件')
    used.add(name)
  })
  result.missing.forEach((name, i) => {
    const path = '$.missing[' + i + ']'
    if (!text(name) || available.has(name) || used.has(name) || cast.has(name)) {
      fail(path, '缺项应是所选布景确实缺少的物件')
    }
    if (missing.has(name)) fail(path, '请合并重复缺项')
    missing.add(name)
  })
  const marks = new Map()
  for (const mark of stage.marks ?? []) {
    if (!cast.has(mark?.who)) continue
    if (!pair(mark.at) || marks.has(mark.who)) {
      fail('stages', mark.who + ' 的开场站位需要唯一、有效的 [x, z] 标记')
    } else marks.set(mark.who, mark.at)
  }
  const placed = new Set()
  result.blocking.forEach((entry, i) => {
    const path = '$.blocking[' + i + ']'
    if (!cast.has(entry?.who)) return fail(path + '.who', '角色未在计划中声明')
    if (placed.has(entry.who)) fail(path + '.who', '同一演员只能有一个开场站位')
    placed.add(entry.who)
    if (entry.support !== '' && !used.has(entry.support)) fail(path + '.support', '承托物须列入 props，默认地面用空字符串')
    const at = marks.get(entry.who)
    if (at && (!pair(entry.at) || at.some((n, j) => n !== entry.at[j]))) {
      fail(path + '.at', '请照抄所选布景中该演员的 [x, z] 标记')
    } else if (!at && entry.at !== undefined) fail(path + '.at', '宿主未提供该演员的站位，请省略 at')
  })
  for (const who of cast) {
    if (!placed.has(who)) fail('$.blocking', '请补充' + who + '的起点和通道')
  }
  plan.actions.forEach(({ to }, i) => {
    if (!to || cast.has(to) || used.has(to)) return
    if (available.has(to)) fail('$.props', '请列入动作目标“' + to + '”')
    else fail('plan.actions[' + i + '].to', '布景缺少“' + to + '”，请换景、补充物件或退回重排动作')
  })
  return issues
}
