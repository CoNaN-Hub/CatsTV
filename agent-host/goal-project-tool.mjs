export const GOAL_PROJECT_START = 'goal_project_start';
export const GOAL_PROJECT_REVISE_IMAGE = 'goal_project_revise_image';
export function goalProjectInstruction(imageEnabled) {
  const common = '遇到多项独立文字或资料交付时通过 goal_project_start 立项。文字指定 text 或 markdown，资料核对指定 analysis。只有多个合理对象或缺少必要信息时问一句。';
  const media = imageEnabled
    ? '生成到已有图片卡用 image 并传原卡 targetNodeId，运行时检查本机模拟额度，不为每张图弹确认。收到针对工程中现有图片的明确修改，优先用 goal_project_revise_image，仅调整这一项。视频、音频和其他单卡交接沿用现有工具。'
    : '图片、视频、音频及其他单卡交接沿用现有工具。';
  return common + media;
}

const text = { type: 'string' };
export function goalProjectTool({ entry, state, update, projects }) {
  return {
    name: GOAL_PROJECT_START, label: GOAL_PROJECT_START, readOnly: false, replay: 'unsafe',
    description: projects.reviseImage ? '启动文字、资料或原卡图片工程，各项任务独立运行。' : '启动文字和资料工程，各项任务独立运行。',
    parameters: { type: 'object', additionalProperties: false, required: ['goal', 'tasks'], properties: {
      goal: { ...text, description: '忠实引用用户本次的目标和关键约束' },
      context: { ...text, description: '已核实的背景和参考资料，供子 Agent 使用' },
      tasks: { type: 'array', minItems: 1, maxItems: 8, items: {
        type: 'object', additionalProperties: false, required: ['id', 'kind', 'title', 'instruction'],
        properties: {
          id: { ...text, pattern: '^[A-Za-z0-9_-]{1,64}$' },
          kind: { type: 'string', enum: projects.reviseImage ? ['text', 'markdown', 'analysis', 'image'] : ['text', 'markdown', 'analysis'] },
          title: text, instruction: text, targetNodeId: text,
          dependsOn: { type: 'array', items: text },
          acceptance: { type: 'object', additionalProperties: false, properties: {
            sentenceCount: { type: 'integer', minimum: 1, maximum: 30 },
            checks: { type: 'array', items: text, maxItems: 8 },
          } },
        },
      } },
    } },
    async execute(_id, spec, signal) {
      const { active } = await state(entry);
      if (!entry.superAgent || active?.turnId !== entry.turn.turnId || active.goalNodeScope || active.goalRevision) {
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
      if (!entry.superAgent || active?.turnId !== entry.turn.turnId || active.goalNodeScope || active.goalRevision) {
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
  return { content: [{ type: 'text', text: JSON.stringify({ goalId: project.id, tasks: project.tasks.map(({ id, kind, title, revision }) => ({ id, kind, title, revision })) }) }],
    control: { terminate: true } };
}
