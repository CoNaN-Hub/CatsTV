import { remainingRequests } from './request-budget.mjs';
import { bindProjectBrief, compileOutcomes, verifyOutcomeLinks, outcomesSchema, outcomeInstruction } from './goal-outcomes.mjs';
import { assignSpecialists, completeNamedDrafts, specialties, verifyCoverage } from './goal-contract.mjs';
import { createHash } from 'node:crypto';
import { GOAL_ACCEPTANCE_SCHEMA } from './goal-rule-checks.mjs';
import { goalTaskTextLength, withoutPlannerSentenceCount } from './goal-text-review.mjs';

export const GOAL_PROJECT_START = 'goal_project_start';
export const GOAL_PROJECT_MUTATE = 'goal_project_mutate';
export const GOAL_CLARIFY = 'clarify_questions';

export const goalClarificationInstruction = '需要用户决定且会明显改变交付形态时，先单独调用 clarify_questions，问 1 至 3 个必要问题。每题给 2 至 3 个推荐选项，允许自填；自由输入题可以不给选项。只说“两份剧本”而没说明要不同故事还是同一个故事的两种拍法时，先对齐这个差异。能从画布或前文明确的问题直接做。收到【澄清答复】后接着原目标，不重问已回答或跳过的问题。';

const questionText = (value, limit) => typeof value === 'string' ? [...value.trim()].slice(0, limit).join('') : '';

function clarificationQuestions(input) {
  if (!Array.isArray(input) || input.length < 1 || input.length > 3) throw new Error('澄清需要 1 至 3 道问题');
  return input.map(item => {
    const question = questionText(item?.question, 140);
    const allowCustom = item?.allowCustom === true;
    if (!question || !Array.isArray(item.options) || item.options.length > 3 || (!item.options.length && !allowCustom)) {
      throw new Error('澄清问题需要可选项或自由输入');
    }
    const options = item.options.map(option => ({
      label: questionText(option?.label, 56), desc: questionText(option?.desc, 110),
    }));
    if (options.some(option => !option.label) || new Set(options.map(option => option.label)).size !== options.length) {
      throw new Error('澄清选项需要不同的非空标题');
    }
    return { question, options, allowCustom };
  });
}

export function clarifiedGoalRequest(turns, userText) {
  const marker = '【澄清答复】';
  if (!userText?.startsWith(marker)) return null;
  let response;
  try { response = JSON.parse(userText.slice(marker.length)); }
  catch { throw new Error('澄清答复格式无效'); }
  const source = turns.find(turn => turn.turnId === response?.sourceTurnId && turn.clarification);
  const questions = source?.clarification?.questions;
  if (!source?.userText || !Array.isArray(questions) || !Array.isArray(response.answers) ||
      response.answers.length !== questions.length) throw new Error('找不到这条澄清或答复不完整');
  const choices = questions.map(({ question, options, allowCustom }, index) => {
    const decision = response.answers[index];
    const answer = questionText(decision?.answer, 600);
    if (decision?.question !== question || (!decision.skipped && (!answer || (!allowCustom && !options.some(option => option.label === answer))))) {
      throw new Error('澄清答复与问题不匹配');
    }
    return decision.skipped ? `${question} 跳过，由主 Agent 采用合适的默认安排。` : `${question} ${answer}`;
  });
  return `${source.userText}\n\n已澄清的选择\n${choices.join('\n')}`;
}

export function createGoalClarificationTool({ entry, update }) {
  return {
    name: GOAL_CLARIFY, label: GOAL_CLARIFY, readOnly: true, replay: 'unsafe',
    description: '先向用户询问会影响交付的关键选择。只调用这个工具，暂停派工直到用户回答。',
    parameters: { type: 'object', additionalProperties: false, required: ['questions'], properties: {
      questions: { type: 'array', minItems: 1, maxItems: 3, items: {
        type: 'object', additionalProperties: false, required: ['question', 'options', 'allowCustom'], properties: {
          question: { type: 'string', maxLength: 140 },
          options: { type: 'array', maxItems: 3, items: { type: 'object', additionalProperties: false,
            required: ['label', 'desc'], properties: { label: { type: 'string', maxLength: 56 }, desc: { type: 'string', maxLength: 110 } } } },
          allowCustom: { type: 'boolean' },
        },
      } },
    } },
    async execute(_id, input) {
      const questions = clarificationQuestions(input?.questions);
      await update(entry, doc => {
        const active = doc.active;
        if (!entry.superAgent || active?.turnId !== entry.turn.turnId || active.goalNodeScope ||
            active.clarifiedGoal || active.goalProjectId || active.goalTeam || active.goalAdjustmentId || active.goalSummaryId ||
            entry.turn.createdNodeIds?.length || entry.turn.updatedNodeIds?.length) {
          throw new Error('当前回合无法发起前置澄清');
        }
        active.clarification ??= { questions };
      });
      return { content: [{ type: 'text', text: '问题已就绪，等用户选择后继续。' }], control: { terminate: true } };
    },
  };
}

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
  const common = '普通分镜和多镜合生直接用画布分镜工具，按镜关联素材，合生组不另立项。多步调研、文字、Markdown、分场协作、其他媒体生成或需要独立审稿时，用 goal_project_start 立项，分镜交付用 script，逐镜独立制作复用对应行的媒体节点作为 targetNodeId。只有真实依赖才填 dependsOn，无依赖可并行。多场次或长分镜按场次、镜头组分成独立子任务，让无关镜头继续执行。运行中用 goal_project_mutate 按真实工程和任务 ID 增补、重连或调整未验收任务，保留已验收交付。稿件用 text、markdown 或 script，资料核对用 analysis。用户明确给出字数范围时，在适用的子任务保留原字数并填写 acceptance.minChars 和 acceptance.maxChars。只有用户明确指定句数时才填 acceptance.sentenceCount，禁止把字数换算为句数或将额外句数写进任务指令和验收项。新建文字卡时省略 targetNodeId，由宿主创建交付卡。分镜的逐镜秒数填 acceptance.storyboard.shotDurations，固定对白填 exactDialogue，必填行字段填 acceptance.requiredFields。仅在多个合理对象或缺少必要信息时问一句。';
  const media = '实际图片、视频、音频用 image/video/audio 和 mediaMode="confirm"，每项提供同类型原卡 targetNodeId（无卡时先创建空白卡）。配音的 mediaOperation 填 synthesize，音乐填 generate。配音有用户指定的固定台词时逐字复制到 speechText，只填写要朗读的原文。用户在调度总台查阅数量、费用与生成输入后确认，立项后等待实际素材回填，再跑依赖任务。';
  const grouping = '本次要新建两张或以上彼此相关的交付卡时（例如同一场景的方案 A 和 B），给这些任务填写完全相同的 groupTitle。用简短主题给分组命名。不同主题、用户要求分开摆放、资料核对和更新已有卡片的任务省略 groupTitle。';
  const decisions = '独立选择专业分工。缺少现有项目依据时用 assistance 指定专长和具体问题，共用资料的问题逐字一致。已有前置任务直接用 dependsOn。将用户每项验收要求分配给对应任务的 acceptance.checks，不遗漏交付物。按交付所需的信息决定分工。先核对现有成果，复用通过验收的产物。能从现有资料完成的独立目标并行，依赖同一份设定的任务共享上游。角色连续性等跨镜头约束需要将相关原卡共同交给一个 analysis 任务逐项比较，下游制作等待比较通过。单项媒体由宿主按能力补充验收。新信息改变计划时，只改受影响的依赖和未完成项，不重复启动整个工程。';
  return `${goalClarificationInstruction} ${outcomeInstruction} ${decisions} ${common} ${grouping} 立项时可在工具调用前说一两句自然的分工开场白，或用 opening 提供这段话。说明谁先做什么、成果放在哪里，不预称任务已完成。` + media + (imageEnabled ? '本机模拟图片可省略 mediaMode，模拟图片原卡修改继续用 goal_project_revise_image。' : '');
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
    title: text, instruction: text, targetNodeId: { ...text, description: '已有原卡的真实 ID。新建文字或 Markdown 交付时省略，由宿主创建。' },
    acceptance: { type: 'object', additionalProperties: false, properties: {
      sentenceCount: { type: 'integer', minimum: 1, maximum: 30, description: '仅在用户明确指定句数时填写。一句话用 1；字数范围不能换算成句数。' },
      minChars: { type: 'integer', minimum: 1, description: '用户明确指定的当前卡片正文字数下限。' },
      maxChars: { type: 'integer', minimum: 1, description: '用户明确指定的当前卡片正文字数上限。' },
      checks: { type: 'array', items: text, maxItems: 8 },
      storyboard: GOAL_ACCEPTANCE_SCHEMA.properties.storyboard,
      requiredFields: GOAL_ACCEPTANCE_SCHEMA.properties.requiredFields,
    } },
  };
}

function taskSchema(deliveryControl = false) {
  return { type: 'object', additionalProperties: false, required: ['id', 'kind', 'title', 'instruction'], properties: {
    id: taskKey, ...taskFields(), dependsOn: taskIds,
    groupTitle: { ...text, maxLength: 80, description: '同主题的新交付卡共用的简短分组标题。无关任务或已有卡片省略。' },
    ...(deliveryControl ? { deliverToCanvas: { type: 'boolean' } } : {}),
  } };
}

export function goalPrerequisiteTool({ request, lease, imageEnabled, budget, draftsUntilJoint = 0 }) {
  return {
    name: GOAL_REQUEST_PREREQUISITE, label: GOAL_REQUEST_PREREQUISITE,
    description: '为当前任务申请阻塞交付的前置资料。任务 ID 在工程内唯一。补料默认作为工程内资料，写回画布时显式设置 deliverToCanvas。媒体任务需要指定原卡和生成确认方式。',
    parameters: { type: 'object', additionalProperties: false, required: ['reason', 'resumeHint', 'tasks'], properties: {
      reason: text, resumeHint: { ...text, description: '交代续跑时如何使用补料完成当前交付' },
      tasks: { type: 'array', minItems: 1, maxItems: 2, items: taskSchema(true) },
      alsoWaitTaskIds: taskIds,
    } },
    async execute(id, spec, signal) {
      // Each new specialist needs a draft and a review before the parent resumes.
      const published = spec.tasks.filter(t => t.deliverToCanvas && ['text', 'markdown', 'script'].includes(t.kind));
      const reviewCost = draftsUntilJoint > 0 && published.length >= draftsUntilJoint ? 1 : 0;
      if (remainingRequests(budget) < 2 || budget?.sharedRemaining?.() < 2 + 2 * spec.tasks.length + reviewCost) {
        return { content: [{ type: 'text', text: '剩余额度不足以增派并完成审查。使用已有依据，明确未核实项，不得虚构确认。' }] };
      }
      const settle = budget?.holdHelpers?.(spec.tasks, reviewCost);
      if (budget?.holdHelpers && !settle) return { content: [{ type: 'text', text: '前置任务 ID 已在计划中，请核对已有资料。' }] };
      try {
        await request({ ...spec, lease, idempotencyKey: id, tasks: spec.tasks.map(task => ({
          ...goalProjectMediaDefaults(task, imageEnabled), deliverToCanvas: mediaKinds.includes(task.kind) || (task.deliverToCanvas ?? false),
        })) }, signal);
        settle?.(true);
      } catch (error) {
        settle?.(false);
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
  const capacity = projects.sharedRemaining?.();
  const guidance = Number.isFinite(capacity)
    ? '本轮开始时共享余额约' + Math.max(0, capacity) + '次，含规划。每个文字或调研任务至少起草、审稿各一次，并行稿件系统会追加联合审查。保留独立交付和必需核实，合并非必要调研，避免重复安排终审，留出返修次数。'
    : '';
  return {
    name: GOAL_PROJECT_START, label: GOAL_PROJECT_START, readOnly: false, replay: 'unsafe',
    description: '按依赖启动后台目标工程。支持调研、文字、Markdown、分镜，以及用户确认后生成的图片、视频、音频。' + guidance,
    parameters: { type: 'object', additionalProperties: false, required: ['goal'], properties: {
      outcomes: outcomesSchema,
      goal: { ...text, description: '忠实引用用户本次的目标和关键约束' },
      opening: { ...text, maxLength: 180, description: '可选的一两句自然派工开场白，只介绍接下来如何分工。' },
      context: { ...text, description: '已核实的背景和参考资料，供子 Agent 使用' },
      tasks: { type: 'array', minItems: 1, maxItems: 16, items: { ...taskSchema(), properties: { ...taskSchema().properties,
        assistance: { type: 'array', maxItems: 2, description: '可选，只读协助；相同问题共用核对结果。',
          items: { type: 'object', additionalProperties: false, required: ['specialty', 'question'], properties: {
            specialty: { type: 'string', enum: Object.keys(specialties) }, question: { type: 'string', minLength: 1, maxLength: 500 },
          } } },
      } } },
    } },
    async execute(_id, spec, signal) {
      const { active } = await state(entry);
      if (!entry.superAgent || active?.turnId !== entry.turn.turnId || active.goalNodeScope || active.goalRevision || active.goalSummaryId) {
        throw new Error('当前回合不能另起一个工程');
      }
      if (active.clarification) throw new Error('先等待用户提交澄清答复');
      const { opening, outcomes, ...plan } = spec;
      const userRequest = active.clarifiedGoal || active.userText?.trim() || '';
      const note = entry.projectNote;
      if (note?.turnId === active.turnId && note?.memory) {
        const context = [plan.context, note.memory].filter(Boolean).join('\n');
        if (Buffer.byteLength(context) <= 24000) plan.context = context;
      }
      if (Boolean(outcomes) === Boolean(plan.tasks)) throw Error('请选择 outcomes 或 tasks 其中一种计划');
      if (outcomes) plan.tasks = compileOutcomes(outcomes, userRequest);
      plan.tasks = completeNamedDrafts(userRequest, plan.tasks);
      plan.tasks = bindProjectBrief(userRequest, plan.tasks);
      verifyCoverage(userRequest, plan.tasks);
      const tasks = assignSpecialists(plan.tasks, userRequest).map(task => {
        const range = goalTaskTextLength(userRequest, task);
        const planned = range && !range.sentenceCount ? withoutPlannerSentenceCount(task) : task;
        const { minChars, maxChars, ...acceptance } = planned.acceptance ?? {};
        if (range) return { ...planned, acceptance: { ...acceptance, minChars: range.min, maxChars: range.max } };
        return minChars !== undefined || maxChars !== undefined ? { ...planned, acceptance } : planned;
      });
      if (outcomes) verifyOutcomeLinks(tasks);
      const project = await projects.start(entry, { ...plan, tasks, userRequest: userRequest || plan.goal }, signal);
      if (!project?.id) throw new Error('目标工程未能保存');
      await update(entry, doc => {
        if (doc.active?.turnId !== active.turnId) return;
        doc.active.goalProjectId = project.id;
        const independent = project.tasks.filter(task => !task.dependsOn?.length).length;
        const setup = independent > 1 ? `我先并行安排 ${independent} 项工作。` : '我先安排第一项工作。';
        const handoff = independent < project.tasks.length ? '后续任务等相关成果就绪再开始。' : '做完后我会在这里汇总。';
        doc.active.dispatchOpening = questionText(opening, 180) || setup + handoff;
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
