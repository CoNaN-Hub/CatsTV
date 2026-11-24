export const GOAL_DELIVERY_TOOL = 'goal_delivery_bind';
export const GOAL_DELIVERY_KINDS = Object.freeze(['text', 'markdown', 'script']);

// Writable row fields from the canvas script tool. Runtime IDs, shot numbers and asset links belong to the canvas.
const scriptTextFields = new Set(['plotDescription', 'dialogue', 'narrativeIntent', 'viewerPOV', 'performanceBlocking',
  'shotSize', 'emotion', 'lightingAndAtmosphere', 'audioEffects', 'camera', 'motion', 'timeBeats',
  'imageGenerationPrompt', 'videoMotionPrompt', 'continuityOut', 'negativePrompt']);
const scriptListFields = new Set(['mustHave', 'optionalDetails']);
const scriptDefaults = Object.fromEntries([...Array.from(scriptTextFields, field => [field, '']),
  ...Array.from(scriptListFields, field => [field, []])]);
export const SCRIPT_GOAL_FIELDS = Object.freeze(['durationSeconds', ...scriptTextFields, ...scriptListFields]);
export function scriptDraftSchema(requiredFields, storyboard) {
  const properties = { durationSeconds: { type: 'number', minimum: 1, maximum: 60 },
    ...Object.fromEntries([...scriptTextFields].map(field => [field, { type: 'string' }])),
    ...Object.fromEntries([...scriptListFields].map(field => [field, { type: 'array', items: { type: 'string' } }])) };
  const required = [...new Set(['durationSeconds', 'plotDescription', ...(requiredFields || [])])];
  const item = { type: 'object', additionalProperties: false, properties, required };
  const durations = storyboard?.shotDurations;
  const rows = { type: 'array', minItems: durations?.length || 1, maxItems: durations?.length || 24 };
  if (durations?.length) {
    const dialogueByShot = new Map((storyboard.exactDialogue || []).map(({ shot, text }) => [shot, text]));
    rows.prefixItems = durations.map((duration, index) => {
      const dialogue = dialogueByShot.get(index + 1);
      return { ...item, properties: { ...properties, durationSeconds: { const: duration },
        ...(dialogue === undefined ? {} : { dialogue: { const: dialogue } }) },
      required: dialogue === undefined || required.includes('dialogue') ? required : [...required, 'dialogue'] };
    });
  } else {
    rows.items = item;
  }
  return { type: 'object', additionalProperties: false, required: ['rows'], properties: { rows } };
}
export const SCRIPT_DRAFT_INSTRUCTIONS = `分镜表是一个只含 rows 的对象。保持镜头顺序，每镜填写 durationSeconds（1 至 60 的数字）和非空 plotDescription。附加文字字段可用 ${[...scriptTextFields].join('、')}，文字列表字段可用 ${[...scriptListFields].join('、')}。必填项使用 acceptance 中的字段名，画布会填充镜号和节点 ID。`;

export function parseScriptGoalDraft(text) {
  let draft;
  try { draft = JSON.parse(text.replace(/^```(?:json)?\s*\n([\s\S]*?)\n```$/i, '$1')); }
  catch { throw new Error('分镜稿须为包含 rows 的 JSON'); }
  if (!Array.isArray(draft?.rows) || !draft.rows.length || Object.keys(draft).length !== 1) {
    throw new Error('分镜稿须包含非空的 rows 列表');
  }
  return draft.rows.map((row, index) => {
    const shot = `第 ${index + 1} 镜`;
    if (!row || typeof row !== 'object' || Array.isArray(row)) throw new Error(`${shot}须为一个对象`);
    if (!Number.isFinite(row.durationSeconds) || row.durationSeconds < 1 || row.durationSeconds > 60) {
      throw new Error(`${shot}的 durationSeconds 须为 1 至 60 秒`);
    }
    if (typeof row.plotDescription !== 'string' || !row.plotDescription.trim()) throw new Error(`${shot}缺少 plotDescription`);
    // The canvas assigns row identifiers and shot numbers after the draft passes review.
    const { id: _id, shotNumber: _shotNumber, ...writable } = row;
    for (const [key, value] of Object.entries(writable)) {
      if (key === 'durationSeconds') continue;
      if (scriptTextFields.has(key) && typeof value === 'string') continue;
      if (scriptListFields.has(key) && Array.isArray(value) && value.every(item => typeof item === 'string')) continue;
      throw new Error(`${shot}的 ${key} 不是有效的分镜行字段`);
    }
    return writable;
  });
}

export function completeGoalScriptRows(rows) {
  return rows.map(row => ({ ...scriptDefaults, ...row }));
}

export function approvedGoalTask(task) {
  const verdict = task?.reviewHistory?.at(-1);
  return task?.status === 'completed' && (task.media ? Boolean(task.taskId) : typeof task.output === 'string' && !!task.output.trim()) &&
    verdict?.approved === true && verdict.version === task.version && verdict.verification !== 'failed';
}

export function goalTaskBindings(team, task) {
  const ref = task.deliveryRef;
  if (ref) return [ref];
  return (team?.nodeBindings || []).filter(binding => binding.taskId === task.id)
    .map(({ nodeId, version }) => ({ nodeId, revision: version }));
}

export function pendingCanvasDeliveries(active) {
  if (active?.permissionMode === 'read-only') return [];
  return (active?.goalTeam?.tasks || []).filter(task => task.deliveryKind && approvedGoalTask(task) &&
    !goalTaskBindings(active.goalTeam, task).some(ref => ref.revision === task.version && (!ref.kind || ref.kind === task.deliveryKind)));
}

export function verifyDelivery(task, node, kind) {
  if (node?.type !== kind || (task.deliveryKind && task.deliveryKind !== kind)) return false;
  if (kind !== 'script') return node.metadata?.content === task.output;
  if (task.deliveryKind !== 'script') return false;
  const actual = node.metadata?.storyboard?.rows;
  const expected = completeGoalScriptRows(parseScriptGoalDraft(task.output));
  if (!Array.isArray(actual) || actual.length !== expected.length) return false;
  const saved = completeGoalScriptRows(actual);
  return expected.every((row, index) =>
    Object.entries(row).every(([key, value]) => JSON.stringify(saved[index][key]) === JSON.stringify(value)));
}

export function createGoalDeliveryTool({ entry, state, update, authorization, readCanvas }) {
  const activeTeam = active => {
    if (active?.turnId !== entry.turn.turnId || active.agentMode !== 'super' || active.stopped || entry.generation.aborted ||
        !active.goalTeam || ['running', 'cancelled'].includes(active.goalTeam.status)) throw new Error('当前回合没有已结算的目标协作');
    return active.goalTeam;
  };
  return {
    name: GOAL_DELIVERY_TOOL, label: GOAL_DELIVERY_TOOL, readOnly: false, replay: 'unsafe',
    description: '将本轮已验收的稿次绑定到当前画布中已保存的真实节点。先用画布工具写入交付物，再用回执 nodeId 绑定。返工时必须更新原节点。',
    parameters: { type: 'object', additionalProperties: false, required: ['deliveries'], properties: {
      deliveries: { type: 'array', minItems: 1, maxItems: 8, items: { type: 'object', additionalProperties: false,
        required: ['taskId', 'nodeId', 'kind', 'revision'], properties: {
          taskId: { type: 'string', minLength: 1 }, nodeId: { type: 'string', minLength: 1 },
          kind: { type: 'string', enum: GOAL_DELIVERY_KINDS }, revision: { type: 'integer', minimum: 1 },
        } } },
    } },
    async execute(toolCallId, { deliveries }, signal, { reportProgress }) {
      const started = Date.now();
      if (entry.generation.permissionMode === 'read-only') throw new Error('本轮助手只能读取画布');
      if (!Array.isArray(deliveries) || !deliveries.length || deliveries.length > 8 || deliveries.some(item =>
        typeof item?.taskId !== 'string' || !item.taskId || typeof item.nodeId !== 'string' || !item.nodeId ||
        !GOAL_DELIVERY_KINDS.includes(item.kind) || !Number.isSafeInteger(item.revision) || item.revision < 1) ||
        new Set(deliveries.map(item => item.taskId)).size !== deliveries.length ||
        new Set(deliveries.map(item => item.nodeId)).size !== deliveries.length) throw new Error('每批须提供 1 至 8 项唯一的任务与节点绑定');
      activeTeam((await state(entry)).active);
      const turnId = entry.turn.turnId;
      await authorization(entry, turnId);
      const canvas = await readCanvas(entry, signal, turnId);
      if (!Array.isArray(canvas?.nodes)) throw new Error('无法读取当前画布');
      const nodes = new Map(canvas.nodes.map(node => [node.id, node]));
      await update(entry, doc => {
        signal?.throwIfAborted();
        const team = activeTeam(doc.active);
        const targets = deliveries.map(({ taskId, nodeId, kind, revision }) => {
          const task = team.tasks.find(item => item.id === taskId);
          if (!approvedGoalTask(task) || task.version !== revision) throw new Error(`任务 ${taskId} 的指定稿次尚未验收或已过期`);
          const refs = goalTaskBindings(team, task);
          if (refs.length && !refs.some(ref => ref.nodeId === nodeId && (!ref.kind || ref.kind === kind))) {
            throw new Error(`任务 ${taskId} 已绑定到其他节点`);
          }
          if (team.tasks.some(other => other !== task && goalTaskBindings(team, other).some(ref => ref.nodeId === nodeId))) {
            throw new Error(`节点 ${nodeId} 已属于另一项交付`);
          }
          if (!verifyDelivery(task, nodes.get(nodeId), kind)) throw new Error(`节点 ${nodeId} 的类型或内容与任务 ${taskId} 的已验收稿不一致`);
          return { task, ref: { nodeId, kind, revision } };
        });
        for (const { task, ref } of targets) task.deliveryRef = ref;
        if (team.nodeBindings?.length) {
          const boundTaskIds = new Set(deliveries.map(item => item.taskId));
          team.nodeBindings = team.nodeBindings.filter(binding => !boundTaskIds.has(binding.taskId));
          if (!team.nodeBindings.length) delete team.nodeBindings;
        }
      });
      const bound = deliveries.map(({ taskId, nodeId, kind, revision }) => ({ taskId, nodeId, kind, revision }));
      entry.log?.push({ tool: GOAL_DELIVERY_TOOL, toolCallId, args: { deliveries: bound }, isError: false, ms: Date.now() - started });
      if (!signal?.aborted) {
        const { active } = await state(entry);
        if (active?.turnId === turnId) await reportProgress({ stage: 'delegating', goalTeam: active.goalTeam });
      }
      return { content: [{ type: 'text', text: JSON.stringify({ bound }) }] };
    },
  };
}
