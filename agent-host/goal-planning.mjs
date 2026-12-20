import { reviewInstructions, skipReview } from './goal-review-policy.mjs';
import { supportsNativeMedia, textOnlyLocalModel } from './media-content.mjs';

export function canInspect(model, kind) {
  if (!model || textOnlyLocalModel(model)) return false;
  return supportsNativeMedia(model) ||
    (kind === 'image' && model.api === 'openai-completions' && model.input?.includes('image'));
}

// Put acceptance between generation and consumers. A cross-shot comparison
// cannot replace an early gate when it also depends on a later shot.
export function planGoalTasks(tasks, models, request = '') {
  if (!tasks.some(t => t.mediaMode === 'confirm') || skipReview(request)) return tasks;
  const intent = reviewInstructions(request);
  const mode = /(?:只审|仅审|不要返修|不返修|禁止返修|不重做|不要重做|不重新生成|不自动返修|只检查|review only)/iu.test(intent) ? 'review' : 'repair';
  const plan = tasks.map(t => ({ ...t }));
  const ids = new Set(tasks.map(t => t.id));
  const candidates = plan.filter(t => t.mediaMode === 'confirm' && models.length && models.every(m => canInspect(m, t.kind)));
  const consumers = id => plan.filter(t => t.dependsOn?.includes(id));
  const grouped = new Set();
  const stills = candidates.filter(t => t.kind === 'image' && !consumers(t.id).length);
  if (stills.length > 1 && plan.length < 16 && /一致性|保持一致|同一角色|连续性|continuity|consistent character/iu.test(intent)) {
    let n = 1;
    while (ids.has('continuity_' + n)) n++;
    const id = 'continuity_' + n;
    ids.add(id);
    plan.push({ id, title: '联合审查画面连续性', kind: 'analysis', dependsOn: stills.map(t => t.id),
      instruction: '对照委托逐张查看原图，比较用户要求保持一致的特征。仅将有证据不符合要求的具体图标为失败，无法确定哪张有误时标为未核实。' });
  }
  for (const gate of plan) {
    if (gate.kind !== 'analysis' || gate.deliverToCanvas || !(gate.dependsOn?.length > 1)) continue;
    const sources = candidates.filter(t => gate.dependsOn.includes(t.id));
    if (sources.length !== gate.dependsOn.length || sources.some(t => grouped.has(t.id))) continue;
    // A shared gate must never make an earlier shot wait on its own descendant.
    if (sources.some(t => consumers(t.id).some(other => other !== gate && !other.dependsOn.includes(gate.id)))) continue;
    gate.qualityGate = mode;
    for (const task of sources) grouped.add(task.id);
  }
  // Prioritize the branches that would otherwise spend more before seeing the review.
  candidates.sort((a, b) => consumers(b.id).length - consumers(a.id).length);
  for (const media of candidates) {
    if (grouped.has(media.id)) continue;
    const downstream = consumers(media.id);
    let gate = downstream.find(t => t.kind === 'analysis' && t.dependsOn.length === 1 && !t.deliverToCanvas);
    if (!gate) {
      if (plan.length >= 16) continue;
      let n = 1;
      while (ids.has('inspect_' + n)) n++;
      gate = { id: 'inspect_' + n, title: '验收 · ' + [...media.title].slice(0, 64).join(''),
        kind: 'analysis', dependsOn: [media.id], instruction: '核对原卡画面或声音，逐项说明能确认的事实与偏差。' };
      ids.add(gate.id);
      plan.push(gate);
    }
    gate.qualityGate = mode;
    const instruction = gate.instruction + '\n逐项检查用户要求，原任务为：' + media.instruction.slice(0, 900);
    if (Buffer.byteLength(instruction) <= 6000) gate.instruction = instruction;
    for (const task of downstream) {
      if (task !== gate && !task.dependsOn.includes(gate.id)) task.dependsOn = [...task.dependsOn, gate.id];
    }
  }
  // The review job reads its own brief. Carry the actual source criteria
  // across both single and shared gates, keeping each requirement scoped.
  for (const gate of plan.filter(t => ['review', 'repair'].includes(t.qualityGate))) {
    const checks = new Set(gate.acceptance?.checks || []);
    for (const source of candidates.filter(t => gate.dependsOn.includes(t.id))) {
      for (const criterion of source.acceptance?.checks || []) {
        checks.add('核对报告是否据实检查了《' + source.title + '》(' + source.id + ') 的要求：' + criterion);
      }
    }
    if (!checks.size) continue;
    const acceptance = { ...gate.acceptance, checks: [...checks] };
    if (checks.size > 8 || Buffer.byteLength(JSON.stringify(acceptance)) > 12000) {
      throw Error('联合验收标准超出容量，请将素材分组核对或合并重复标准：' + gate.title);
    }
    gate.acceptance = acceptance;
  }
  return plan;
}
