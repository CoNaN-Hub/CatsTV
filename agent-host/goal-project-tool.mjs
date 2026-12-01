import { createHash } from 'node:crypto';
import { GOAL_ACCEPTANCE_SCHEMA } from './goal-rule-checks.mjs';

export const GOAL_PROJECT_START = 'goal_project_start';
export const GOAL_PROJECT_MUTATE = 'goal_project_mutate';
export const GOAL_REQUEST_PREREQUISITE = 'goal_request_prerequisite';
export const goalPrerequisiteInstruction = '完成当前交付必需的资料如果不在 upstreamRefs，且用现有只读工具无法取得，再调用 goal_request_prerequisite 提单，最多新增两项具体前置任务。只给确实依赖这些资料的排队任务附加等待。提单成功后当前任务暂停，前置验收后会带着 upstreamRefs 和 resumeContext 重新执行；续跑时按 resumeHint 使用已验收的补料。提单被拒绝时，根据工具返回原因用已有资料完成，并说明缺少的依据。';

export function goalResumeContext(checkpoint) {
  if (!checkpoint?.prerequisiteIds?.length) return undefined;
  return { resumeHint: checkpoint.resumeHint, prerequisiteIds: checkpoint.prerequisiteIds };
}

export const GOAL_PROJECT_REVISE_IMAGE = 'goal_project_revise_image';
const mediaKinds = ['image', 'video', 'audio'];
export function goalProjectMediaDefaults(task, imageEnabled) {
  if (!mediaKinds.includes(task.kind)) return task;
  return { ...task, deliverToCanvas: true,
    ...((task.mediaMode === 'confirm' || !imageEnabled || task.kind !== 'image') ? { mediaMode: 'confirm' } : {}) };
}

export function goalProjectInstruction(imageEnabled) {
  const common = '多步调研、文字、Markdown、分镜、实际媒体生成或需要独立审稿时，用 goal_project_start 立项；只有真实依赖才填 dependsOn，无依赖可并行。多场次或长分镜按场次、镜头组分成独立子任务，让无关镜头继续执行。运行中用 goal_project_mutate 按真实工程和任务 ID 增补、重连或调整未验收任务，保留已验收交付。稿件用 text、markdown 或 script，资料核对用 analysis。用户明确要求一句话或指定句数时，为对应文字子任务填写 acceptance.sentenceCount。分镜的逐镜秒数填 acceptance.storyboard.shotDurations，固定对白填 exactDialogue，必填行字段填 acceptance.requiredFields。仅在多个合理对象或缺少必要信息时问一句。';
  const media = '实际图片、视频、音频用 image/video/audio 和 mediaMode="confirm"，每项提供同类型原卡 targetNodeId（无卡时先创建空白卡）。配音的 mediaOperation 填 synthesize，音乐填 generate。配音有用户指定的固定台词时逐字复制到 speechText，只填写要朗读的原文。用户在调度总台查阅数量、费用与生成输入后确认，立项后等待实际素材回填，再跑依赖任务。';
  return common + media + (imageEnabled ? '本机模拟图片可省略 mediaMode，模拟图片原卡修改继续用 goal_project_revise_image。' : '');
}

const text = { type: 'string' };
const taskIds = { type: 'array', maxItems: 24, items: text };
const taskKey = { ...text, pattern: '^[A-Za-z0-9_-]{1,64}$' };

function taskFields() {
  return {
    kind: { type: 'string', enum: ['text', 'markdown', 'analysis', 'script', ...mediaKinds] },
    mediaMode: { type: 'string', enum: ['confirm'], description: '生成单待用户确认后执行。' },
    mediaOperation: { type: 'string', enum: ['synthesize', 'generate'], description: '仅音频使用。配音或朗读填 synthesize，音乐填 generate。' },
    speechText: { ...text, maxLength: 12000, description: '仅固定台词配音使用。完整照抄要读的原文，不要附说明。其他情况省略。' },
    title: text, instruction: text, targetNodeId: text,
    acceptance: { type: 'object', additionalProperties: false, properties: {
      sentenceCount: { type: 'integer', minimum: 1, maximum: 30, description: '当前任务完整正文的确切句数；一句话用 1。' },
      checks: { type: 'array', items: text, maxItems: 8 },
      storyboard: GOAL_ACCEPTANCE_SCHEMA.properties.storyboard,
      requiredFields: GOAL_ACCEPTANCE_SCHEMA.properties.requiredFields,
    } },
  };
}

function taskSchema(deliveryControl = false) {
  return { type: 'object', additionalProperties: false, required: ['id', 'kind', 'title', 'instruction'], properties: {
    id: taskKey, ...taskFields(), dependsOn: taskIds,
    ...(deliveryControl ? { deliverToCanvas: { type: 'boolean' } } : {}),
  } };
}

export function goalPrerequisiteTool({ request, lease, imageEnabled }) {
  return {
    name: GOAL_REQUEST_PREREQUISITE, label: GOAL_REQUEST_PREREQUISITE,
    description: '为当前任务申请阻塞交付的前置资料。任务 ID 在工程内唯一。补料默认作为工程内资料，写回画布时显式设置 deliverToCanvas。媒体任务需要指定原卡和生成确认方式。',
    parameters: { type: 'object', additionalProperties: false, required: ['reason', 'resumeHint', 'tasks'], properties: {
      reason: text, resumeHint: { ...text, description: '交代续跑时如何使用补料完成当前交付' },
      tasks: { type: 'array', minItems: 1, maxItems: 2, items: taskSchema(true) },
      alsoWaitTaskIds: taskIds,
    } },
    async execute(id, spec, signal) {
      try {
        await request({ ...spec, lease, idempotencyKey: id, tasks: spec.tasks.map(task => ({
          ...goalProjectMediaDefaults(task, imageEnabled), deliverToCanvas: mediaKinds.includes(task.kind) || (task.deliverToCanvas ?? false),
        })) }, signal);
      } catch (error) {
        if (error?.reason === 'goal_lease_lost' || signal?.aborted ||
            !/^(goal_|invalid_goal_)/u.test(error?.reason || '')) throw error;
        return { content: [{ type: 'text', text: error.message }] };
      }
      throw Object.assign(new Error('goal_task_requeued'), { reason: 'goal_task_requeued' });
    },
  };
}

export function goalProjectMutationTool({ entry, state, update, projects }) {
  const imageEnabled = Boolean(projects.reviseImage);
  return {
    name: GOAL_PROJECT_MUTATE, label: GOAL_PROJECT_MUTATE, readOnly: false, replay: 'unsafe',
    description: '原子调整现有工程。只改未验收任务。rewireDeps 用 addDependsOn 增加指定依赖，用 removeDependsOn 删除指定依赖，其余依赖保留。每次最多新增两项任务。',
    parameters: { type: 'object', additionalProperties: false, required: ['goalId', 'reason'], properties: {
      goalId: text, reason: text,
      addTasks: { type: 'array', maxItems: 2, items: taskSchema(true) },
      rewireDeps: { type: 'array', maxItems: 24, items: {
        type: 'object', additionalProperties: false, required: ['taskId'],
        properties: { taskId: taskKey, addDependsOn: taskIds, removeDependsOn: taskIds },
      } },
      amendTasks: { type: 'array', maxItems: 24, items: {
        type: 'object', additionalProperties: false, required: ['taskId'],
        properties: { taskId: taskKey, ...taskFields(), deliverToCanvas: { type: 'boolean' } },
      } },
      cancelTaskIds: taskIds,
    } },
    async execute(id, spec, signal) {
      const { active } = await state(entry);
      if (!entry.superAgent || entry.generation.permissionMode === 'read-only' || active?.turnId !== entry.turn.turnId ||
          active.goalNodeScope || active.goalRevision || active.goalSummaryId) {
        throw new Error('当前回合不能调整目标工程');
      }
      if (active.goalAdjustmentId && active.goalProjectId) throw new Error('本轮调整已经保存');
      const idempotencyKey = createHash('sha256').update(JSON.stringify([entry.turn.turnId, active.goalAdjustmentId ? 'project-adjustment' : id])).digest('hex');
      const project = await projects.mutate(entry, { ...spec, goalId: active.goalAdjustmentId || spec.goalId, idempotencyKey,
        addTasks: spec.addTasks?.map(task => goalProjectMediaDefaults({ ...task, deliverToCanvas: task.deliverToCanvas ?? task.kind !== 'analysis' }, imageEnabled)),
        amendTasks: spec.amendTasks?.map(task => goalProjectMediaDefaults(task, imageEnabled)),
      }, signal);
      if (!project?.id) throw new Error('目标工程未能更新');
      await update(entry, doc => {
        if (doc.active?.turnId === active.turnId) doc.active.goalProjectId = project.id;
      });
      return projectAcknowledgement(project);
    },
  };
}

export function goalProjectTool({ entry, state, update, projects }) {
  return {
    name: GOAL_PROJECT_START, label: GOAL_PROJECT_START, readOnly: false, replay: 'unsafe',
    description: '按依赖启动后台目标工程。支持调研、文字、Markdown、分镜，以及用户确认后生成的图片、视频、音频。',
    parameters: { type: 'object', additionalProperties: false, required: ['goal', 'tasks'], properties: {
      goal: { ...text, description: '忠实引用用户本次的目标和关键约束' },
      context: { ...text, description: '已核实的背景和参考资料，供子 Agent 使用' },
      tasks: { type: 'array', minItems: 1, maxItems: 16, items: taskSchema() },
    } },
    async execute(_id, spec, signal) {
      const { active } = await state(entry);
      if (!entry.superAgent || active?.turnId !== entry.turn.turnId || active.goalNodeScope || active.goalRevision || active.goalSummaryId) {
        throw new Error('当前回合不能另起一个工程');
      }
      const project = await projects.start(entry, { ...spec, userRequest: active.userText?.trim() || spec.goal }, signal);
      if (!project?.id) throw new Error('目标工程未能保存');
      await update(entry, doc => {
        if (doc.active?.turnId === active.turnId) doc.active.goalProjectId = project.id;
      });
      return projectAcknowledgement(project);
    },
  };
}

export function goalProjectImageRevisionTool({ entry, state, update, projects }) {
  return {
    name: GOAL_PROJECT_REVISE_IMAGE, label: GOAL_PROJECT_REVISE_IMAGE, readOnly: false, replay: 'unsafe',
    description: '修改同一目标工程中的一项图片，保留其他任务。目标唯一时可省略目标工程和任务 ID。',
    parameters: { type: 'object', additionalProperties: false, properties: { goalId: text, taskId: text } },
    async execute(_id, selected, signal) {
      const { active } = await state(entry);
      if (!entry.superAgent || active?.turnId !== entry.turn.turnId || active.goalNodeScope || active.goalRevision || active.goalSummaryId) {
        throw new Error('当前回合不能调整图片目标');
      }
      const project = await projects.reviseImage(entry, { ...selected, request: active.userText?.trim() }, signal);
      if (!project?.id) throw new Error('目标工程未能更新');
      await update(entry, doc => {
        if (doc.active?.turnId === active.turnId) doc.active.goalProjectId = project.id;
      });
      return projectAcknowledgement(project);
    },
  };
}

function projectAcknowledgement(project) {
  return { content: [{ type: 'text', text: JSON.stringify({ goalId: project.id, planVersion: project.planVersion, tasks: project.tasks.map(({ id, kind, title, revision }) => ({ id, kind, title, revision })) }) }],
    control: { terminate: true } };
}
