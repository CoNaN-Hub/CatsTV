import { promptBlocks } from './creative-artifacts.mjs';
import { boardInstruction, checkBoundWrite } from './creative-binding.mjs';
import { checkShotWrite } from './shot-scope.mjs';
import { consultationSize, consultationComplete, enforceTurnTool, projectTools, turnTools } from './turn-tools.mjs';
import { memoryRequest } from './project-memory-write.mjs';
import { guardReview, reviewInstruction } from './creative-review.mjs';
import { nativeExecutionScope, guardNativeWrite } from './native-image-draft.mjs';
import { saveApproved, versionedDraft } from './goal-save-approved.mjs';
import { awaitsStandaloneApproval } from './canvas-turn.mjs';
import { approvedGoalTask, createGoalDeliveryTool, createGoalScriptSaveTool, deliverScopedGoalText,
  goalTaskBindings, GOAL_DELIVERY_TOOL, GOAL_SCRIPT_SAVE_TOOL, guardScopedGoalTextWrite, pendingCanvasDeliveries, verifyDelivery } from './goal-delivery.mjs';
import { createGoalMediaTool, finalRenderReceipt, GOAL_MEDIA_TOOL, pendingGoalProposalHandoff, requireGoalRenderInputs } from './goal-media.mjs';
import { GOAL_PROJECT_START, GOAL_PROJECT_MUTATE, GOAL_PROJECT_REVISE_IMAGE, GOAL_CLARIFY, createGoalClarificationTool, goalProjectInstruction, goalProjectTool, goalProjectMutationTool, goalProjectImageRevisionTool } from './goal-project-tool.mjs';
import { isTextGoalNode, retryTextConfirmation, textClarificationRule, verifyGoalNodeWrite } from './goal-node-scope.mjs';
import { pendingStoryboardBindings, requireBoundStoryboards, storyboardPrerequisites } from './goal-storyboard.mjs';
import { createGoalTeamTool, goalRevisionSource, goalCoordinatorPrompt, GOAL_TEAM_TOOL, scopedTextTeamTool } from './goal-team-tool.mjs';
import { textTaskReviewPaused } from './goal-text-review.mjs';
import { GOAL_WORKER_ROLES } from './goal-workers.mjs';
import { SYSTEM_PROMPT, TEXT_DOCUMENT_FORMAT } from './system-prompt.mjs';

const TEXT_HANDOFF_COORDINATOR_PROMPT = `你是 Cat’s TV Super Agent，负责当前选中文字卡。遵循用户本轮要求和原卡范围。${TEXT_DOCUMENT_FORMAT}${textClarificationRule}用户要求派工、核对前情或独立审稿且已给足信息时，第一步调用 goal_team_run，即使交付只有一句。短文用一个写作任务，独立审稿由工具负责。明确要求查前情时才加前情任务并用 dependsOn 连接。简报保留用户给的事实和画面线索。acceptance.checks 要忠实表达用户本轮的约束，可以改述但不能改变含义。未指定的内容和规格不能变成验收条件。只有要写回原卡的稿件才设 deliveryKind。工具通过独立审稿后保存并绑定。无需协作的明确单句改写直接写回。主对话只给已保存的正文或确实需要用户回应的问题。`;

function nativeMediaInstruction(kinds, direct) {
  const combined = kinds.includes('video')
    ? '多镜合并生成时，每组只用一次 canvas_script_prepare，传 combineVideo:true，省略 video。每组合计须为整数秒且不超过 60 秒。共享视频自动绑定，勿逐镜另建。其余'
    : '';
  return `本轮本机媒体类型为 ${kinds.join('、')}。以下规则优先于常规媒体和立项流程。
结合这轮要求、引用和前文判断实际交付。偏好只决定渠道，不能根据关键词直接触发生成。日常交流、只写文案或提示词时，直接在对话中答复。
分镜用 canvas_script_prepare 建表或复用，按镜写 imageRefs，省略本机的 image/video。仅要求分镜时不要合生或创建媒体。
用户确实要生成上述类型时，${combined}本机作品只用 canvas_nodes_create 在当前画布为每件作品创建新草稿。每个 nodes 项填写 type、title、prompt，提示词可直接执行，配音保留原台词。若属分镜，用 canvas_script_row_update 把未绑定的首帧和视频分别绑回对应行。按实际依赖用 canvas_edge_create 补连参考图到首帧、首帧到视频，不把素材当产出。
无需查询本机模型或写入渠道参数。不要对这些类型调用 goal_project_start、goal_team_run、canvas_generation_propose 或提交 API 订单。只写用户要求的完整提示词，保留明确约束，简略创意须补充可执行的构图、环境和光线。核对创建回执，只说明已经完成的操作，不声称生成完成，不预测后续提交状态。
${direct ? '用户已明确授权本轮指定的生成任务。写好提示词并完成节点后客户端会接手，禁止再请求用户点击、确认或自行提交。' : '用户只想讨论或查看提示词时不得创建媒体节点。需要用户选择时只询问当前关键决策。'}
一次可交付多种内容。先保存独立的本机草稿，再为其他媒体类型按常规 API 流程处理。依赖前序实际成品时等素材就绪。`;
}

function requireApiMedia(nativeMedia, kind) {
  if (nativeMedia && Object.hasOwn(nativeMedia, kind)) {
    const grouped = kind === 'video' ? '多镜合并生成请复用已有共享视频，缺少时用 canvas_script_prepare 传 combineVideo:true 并省略 video。' : '';
    throw new Error(`本轮 ${kind} 由本机渠道生成。请将它从 API 任务中移除。${grouped}单件用 canvas_nodes_create 创建包含 type、title 和 prompt 的新草稿，交由客户端按本轮授权执行。`);
  }
}

export function createGoalExtensions({ entry, state, update, canvasId, sessionId, buildTools, authorization,
  readCanvas, readGoalMedia, checkGoalRender, goalProjects, getModels, runWithBudget }) {
  function checkStage(operation, args) {
    guardReview(entry.input?.creativeReview, operation, args);
    guardNativeWrite(entry, canvasId, operation, args);
    enforceTurnTool(entry, operation.replaceAll('.', '_'), args);
    const prompts = entry.input?.approvedPrompts;
    if (operation !== 'canvas.nodes.create' || !prompts?.length) return;
    const start = entry.generation.creationInputs?.length || 0;
    if (args.nodes?.some((node, i) => node.type !== 'image' || start+i >= prompts.length ||
        node.prompt?.trim() !== prompts[start+i])) {
      throw new Error('请按分镜顺序逐字写入已确认的图片提示词，不要改写或重复创建。');
    }
  }

  async function beforeCanvasWrite(operation, args, signal, specialist) {
    checkStage(operation, args);
    if (entry.input?.shotScope) return checkShotWrite(entry.input,canvasId,operation,args,
      () => readCanvas?.(entry,signal,entry.turn.turnId));
    const native = entry.input?.nativeMedia;
    if (operation === 'canvas.script.prepare' && args?.combineVideo && native?.video && args.video) {
      throw new Error('本机多镜合并生成时传 combineVideo:true，请省略 video 参数。');
    }
    if (operation === 'canvas.nodes.create' && (native?.music || native?.soundEffect || native?.speech)) {
      for (const node of args.nodes || []) {
        if (node.type === 'audio' && !/^【(背景音乐|音效|配音)】/.test(node.title?.trim() || '')) {
          throw new Error('请按音频用途给每个 audio 节点的标题添加【背景音乐】、【音效】或【配音】前缀后重试。');
        }
      }
    }
    if (operation === 'canvas.generation.propose') requireApiMedia(entry.input?.nativeMedia, args?.kind);
    const nodeScope = entry.input?.goalNodeScope;
    verifyGoalNodeWrite(nodeScope, canvasId, operation, args);
    if (isTextGoalNode(nodeScope) && operation === 'canvas.node.update') {
      const { active } = await state(entry);
      await guardScopedGoalTextWrite(active, nodeScope, args, () => readCanvas?.(entry, signal, entry.turn.turnId));
    }
    const boundRevision=await checkBoundWrite(entry,canvasId,operation,args,()=>readCanvas?.(entry,signal,entry.turn.turnId));
    const script = operation === 'canvas.script.prepare' && args?.script;
    const proposal = operation === 'canvas.generation.propose';
    if (!entry.superAgent || (!proposal && !script) || (args?.canvasId && args.canvasId !== canvasId)) return boundRevision;
    const doc = await state(entry, proposal ? { goalTurnId: entry.turn.turnId } : undefined);
    const { active } = doc;
    const sourceId = active?.goalRevision?.sourceTurnId || active?.goalSourceTurnId;
    const tasks = (active?.goalTeam || goalRevisionSource(doc.turns, sourceId)?.goalTeam)?.tasks || [];
    if (script) {
      if ((args.nodeId || args.rowIds?.length) && tasks.some(task => task.deliveryKind === 'script' && approvedGoalTask(task))) {
        throw new Error('新建分镜时不能同时传 nodeId 或 rowIds。首次保存已验收的分镜，请用 goal_delivery_save_script，只传任务 ID 和稿次。');
      }
      const matching = tasks.filter(task => task.deliveryKind === 'script' && task.title === script.title);
      if (matching.length && !matching.some(task => approvedGoalTask(task) && verifyDelivery(task,
        { type: 'script', metadata: { storyboard: { rows: script.rows } } }, 'script'))) {
        throw new Error('这个交付已安排独立质检，请先取得放行稿，再按原文写入。');
      }
      return;
    }
    const scope = { mediaNodeIds: args?.productionNodeIds?.length ? args.productionNodeIds : args?.nodeIds || [],
      taskId: specialist?.taskId };
    const currentTeam = active?.goalTeam;
    const changed = new Set([...(entry.turn.createdNodeIds || []), ...(entry.turn.updatedNodeIds || [])]);
    let canvas = changed.size ? await readCanvas?.(entry, signal, entry.turn.turnId) : undefined;
    const linked = (canvas?.nodes || []).filter(node => node.type === 'script' && changed.has(node.id) &&
      node.metadata?.storyboard?.rows?.some(row => scope.mediaNodeIds.includes(row.imageNodeId) || scope.mediaNodeIds.includes(row.videoNodeId)));
    if (!specialist) {
      const unsaved = pendingCanvasDeliveries(active).filter(task => task.deliveryKind === 'script');
      const organized = tasks.some(task => scope.mediaNodeIds.includes(task.media?.nodeId)) ||
        currentTeam?.tasks.some(task => task.deliveryKind === 'script') || linked.length;
      if ((unsaved.length || organized) && ['image', 'audio', 'video'].includes(args.kind) && args.nodeIds?.length) {
        await update(entry, ({ active: current }) => {
          const epoch = active?.intentEpoch || 0;
          if (!current || current.turnId !== active?.turnId || epoch !== (current.intentEpoch || 0)) return;
          const targets = current.goalProposalHandoff?.epoch === epoch ? current.goalProposalHandoff.targets : [];
          for (const nodeId of args.nodeIds) {
            if (!targets.some(target => target.nodeId === nodeId && target.kind === args.kind)) targets.push({ nodeId, kind: args.kind });
          }
          const storyboardNodeIds = [...new Set([...(current.goalProposalHandoff?.epoch === epoch ? current.goalProposalHandoff.storyboardNodeIds || [] : []),
            ...linked.map(node => node.id)])];
          current.goalProposalHandoff = { epoch, targets, storyboardNodeIds };
        });
      }
      if (unsaved.length) {
        const drafts = unsaved.map(task => `goal_delivery_save_script(${JSON.stringify({ taskId: task.id, revision: task.version })})`).join('、');
        throw new Error(`生成单暂未创建。先绑定已验收的分镜稿：首次调用 ${drafts}，已有节点用 goal_delivery_bind。再通过 goal_team_run 派发媒体任务并声明验收要求。`);
      }
      if (organized) {
        const review = linked.length ? `先独立审核并绑定已有分镜节点 ${linked.map(node => node.id).join('、')}。` : '';
        throw new Error(`${review}请通过 goal_team_run 继续本目标，声明 media.kind、真实 media.nodeId、适用的 dependsOn 和 acceptance.media，由专员提交待确认单。`);
      }
    }
    const prerequisites = storyboardPrerequisites(tasks, scope);
    if (linked.some(node => !prerequisites.some(task => goalTaskBindings(currentTeam, task).some(ref => ref.nodeId === node.id)))) {
      throw new Error('本轮已修改的关联分镜须作为媒体的已验收依赖，并绑定实际分镜节点。');
    }
    if (!prerequisites.length) return;
    canvas ??= await readCanvas?.(entry, signal, entry.turn.turnId);
    requireBoundStoryboards(tasks, canvas?.nodes, scope);
    if (!Number.isSafeInteger(canvas.revision) || canvas.revision < 1) throw new Error('无法核实当前画布版本，暂不能提交媒体提案。');
    return canvas.revision;
  }

  function tools() {
    const items = [];
    if (goalProjects) items.push(createGoalClarificationTool({ entry, update }), goalProjectTool({ entry, state, update, projects: goalProjects }));
    if (goalProjects?.mutate) items.push(goalProjectMutationTool({ entry, state, update, projects: goalProjects }));
    if (goalProjects?.reviseImage) items.push(goalProjectImageRevisionTool({ entry, state, update, projects: goalProjects }));
    items.push(createGoalTeamTool({ entry, getModels, state, update, authorization, readCanvas,
      specialistTools: (specialist, onReceipt, intentEpoch) => buildTools(canvasId, entry.log, entry.generation, entry.turn, sessionId,
        { specialist, onReceipt, intentEpoch, toolNames: GOAL_WORKER_ROLES[specialist.role].tools,
          preserveNodeId: entry.input?.goalRevision?.editedNode?.nodeId, beforeCanvasWrite }),
      runModel: fn => runWithBudget(entry, fn, 'goal') }));
    items.push(createGoalDeliveryTool({ entry, state, update, authorization, readCanvas }));
    items.push(createGoalScriptSaveTool({ entry, state, update, authorization, readCanvas,
      async writeScript(operationKey, args, signal) {
        let receipt;
        const writer = buildTools(canvasId, entry.log, entry.generation, entry.turn, sessionId,
          { beforeCanvasWrite, onReceipt: (_, result) => { receipt = result; } }).find(tool => tool.label === 'canvas.script.prepare');
        if (!writer) throw new Error('当前画布没有分镜写入工具。');
        await writer.execute(operationKey, args, signal);
        return receipt;
      } }));
    if (readGoalMedia && checkGoalRender) items.push(createGoalMediaTool({ entry, state, update, readGoalMedia, checkGoalRender, goalRevisionSource }));
    return items;
  }

  async function beforeTool(tool, args) {
    if (!tool.readOnly || tool.name === GOAL_TEAM_TOOL || tool.label === 'canvas.generation.propose' || tool.label === 'skill.script.run') {
      checkStage(tool.name?.startsWith('goal_') || tool.name === GOAL_CLARIFY ? tool.name : tool.label, args);
    }
    enforceTurnTool(entry,tool.name,args);
    const nativeMedia = entry.input?.nativeMedia;
    if (nativeMedia) {
      if (tool.name === GOAL_PROJECT_START || tool.name === GOAL_PROJECT_MUTATE) {
        const tasks = tool.name === GOAL_PROJECT_START ? args.tasks : [...(args.addTasks || []), ...(args.amendTasks || [])];
        for (const task of tasks) requireApiMedia(nativeMedia, task.kind);
      }
      if (tool.name === GOAL_TEAM_TOOL) {
        // A final timeline export joins existing assets without generating video.
        for (const task of args.tasks || []) if (!task.media?.final) requireApiMedia(nativeMedia, task.media?.kind);
      }
      if (tool.name === GOAL_PROJECT_REVISE_IMAGE) requireApiMedia(nativeMedia, 'image');
    }
    if (entry.input?.goalAdjustment && tool.name !== GOAL_PROJECT_MUTATE) throw new Error('本轮只调整用户选中的现有工程');
    const editedNodeId = entry.input?.goalRevision?.editedNode?.nodeId;
    const targetCanvasId = typeof args?.canvasId === 'string' ? args.canvasId.trim() : '';
    if (editedNodeId && !tool.readOnly && (!targetCanvasId || targetCanvasId === entry.canvasId) &&
      (args?.nodeId === editedNodeId || (tool.label === 'canvas.nodes.align' && args?.nodeIds?.includes(editedNodeId)) || tool.label === 'canvas.document.commit')) {
      throw new Error('当前回合只复检用户手工保存的节点，请保留该节点，反馈需要人工修改的内容。');
    }
    let renderTeam;
    if (entry.superAgent && tool.label === 'canvas.timeline.deliver') {
      const doc = await state(entry, { goalTurnId: entry.turn.turnId });
      const sourceId = doc.active?.goalSourceTurnId;
      renderTeam = doc.active?.goalTeam || (sourceId && goalRevisionSource(doc.turns, sourceId)?.goalTeam);
      requireGoalRenderInputs(renderTeam);
    }
    return renderTeam;
  }

  async function afterTool(tool, result, content, renderTeam, baseHostTools, api, context) {
    let textDelivered = false;
    if (tool.label === GOAL_TEAM_TOOL && !result.isError && versionedDraft(entry.input)) {
      const { active } = await state(entry);
      if (active?.goalTeam?.status === 'completed' && pendingCanvasDeliveries(active).length &&
          !entry.turn.supplements?.length && versionedDraft(active)) {
        const saved = await saveApproved({ entry, state, readCanvas, authorization, tools: baseHostTools,
          signal: context.abortSignal, progress: { reportProgress: progress => api.details({ catstvProgress: progress }, context) } });
        content.push({ type: 'text', text: JSON.stringify({ saved }) });
      }
    }
    if (tool.label === GOAL_TEAM_TOOL && !result.isError && isTextGoalNode(entry.input?.goalNodeScope) && typeof readCanvas === 'function' &&
        !entry.generation.pendingInput && entry.generation.intentEpoch === entry.generation.modelEpoch) {
      const { active } = await state(entry);
      const writer = baseHostTools.find(candidate => candidate.name === 'canvas_node_update');
      const binder = baseHostTools.find(candidate => candidate.name === GOAL_DELIVERY_TOOL);
      if (writer && binder) {
        textDelivered = await deliverScopedGoalText({ active, signal: context.abortSignal,
          readCanvas: () => readCanvas(entry, context.abortSignal, entry.turn.turnId),
          write: async (id, params) => {
            const outcome = await writer.execute(id, params, context.abortSignal);
            if (outcome.isError) throw new Error('原卡写入没有完成');
          },
          bind: delivery => binder.execute(`${api.taskId}:text`, { deliveries: [delivery] }, context.abortSignal,
            { reportProgress: progress => api.details({ catstvProgress: progress }, context) }),
        });
      }
    }
    if (entry.superAgent && tool.label === 'canvas.timeline.deliver' && !result.isError) {
      const receipt = JSON.parse(content[0].text).result;
      if (receipt.status === 'delivered' && receipt.canvasId === entry.canvasId) {
        const rendered = finalRenderReceipt(renderTeam, receipt, entry.turn.turnId);
        if (rendered) await update(entry, doc => {
          if (doc.active?.turnId !== entry.turn.turnId) throw Object.assign(new Error('turn_not_open'), { reason: 'turn_not_open' });
          doc.active.goalTeam = { ...(doc.active.goalTeam || renderTeam), finalRender: rendered };
        });
      }
    }
    return textDelivered;
  }

  function coordinatorInstructions(nativeMedia, direct) {
    const persistent = Boolean(goalProjects && entry.generation.permissionMode !== 'read-only');
    return [
      persistent ? goalProjectInstruction(Boolean(goalProjects.reviseImage && !nativeMedia?.image)) : '',
      goalCoordinatorPrompt(persistent, Boolean(nativeMedia)),
      SYSTEM_PROMPT,
      nativeMedia && nativeMediaInstruction(Object.keys(nativeMedia), direct),
      '整片或有多个关键创作阶段的任务，即使未要求分步，也必须先交付当前成果并请用户确认。顺序为创意方向、分镜、提示词、图片、视频。每次仅推进一个阶段，不预先执行下游。只问方案就只给方案。明确的单件生成不扩成整片。',
    ].filter(Boolean).join('\n\n');
  }

  function versionInstructions() {
    return `你是 Cat’s TV Super Agent。需要独立审核并绑定稿次时，先调用 goal_team_run，保留用户指定的任务 ID，交付类型用 deliveryKind 标明 text、markdown 或 script。任务之间仅按真实依赖填写 dependsOn。简报足够时每项都设 readCanvas:false。只验收本任务的正文，不把保存和绑定列为稿件验收条件。保留原文指定的字段，时间用数字紧接单位，声音说明用 audioEffects。分镜时长只填在 tasks[].acceptance.storyboard.shotDurations，禁止 tasks[].storyboard。用户指定返工时只传 context，不要重新创建任务，下游自动跟进，最新要求优先。整组审核通过后宿主自动保存并绑定验收稿，绝不为保存另派任务。根据保存回执简短答复。遇到修改冲突时保留现稿并说明。未审核或保存失败不得声称成功。`;
  }

  function projectTurnTools(messages, active) {
    const scope = active?.goalNodeScope;
    if (isTextGoalNode(scope)) {
      messages = messages.map((message, index) => message.role !== 'system' ? message : {
        ...message,
        ...(index === 0 ? { sections: { ...message.sections, instructions: TEXT_HANDOFF_COORDINATOR_PROMPT } } : {}),
        ...(message.toolsAdded ? { toolsAdded: message.toolsAdded.map(tool => tool.name === GOAL_TEAM_TOOL
          ? scopedTextTeamTool(tool, scope.kind) : tool) } : {}),
      });
    } else if (versionedDraft(active)) {
      messages = messages.map((message, index) => message.role !== 'system' ? message : {
        ...message,
        ...(index === 0 ? { sections: { ...message.sections, instructions: versionInstructions() } } : {}),
        ...(active.goalRevision && message.toolsAdded ? { toolsAdded: message.toolsAdded.map(tool =>
          tool.name !== GOAL_TEAM_TOOL ? tool : { ...tool, parameters: { type: 'object', additionalProperties: false,
            properties: { context: tool.parameters.properties.context } },
          description: '调用一次，宿主已锁定用户选定的返工任务及其依赖。context 只写修改要求。' }) } : {}),
      });
    } else if (active?.nativeMedia && !active.goalSummaryId && !active.goalAdjustment) {
      // Durable pins the first system header across turns. Project only on this
      // request, never into the permanent header, user text or subsequent turns.
      const instructions = coordinatorInstructions(active.nativeMedia, nativeExecutionScope(active));
      messages = messages.map((message, index) => index === 0 && message.role === 'system'
        ? { ...message, sections: { ...message.sections, instructions } } : message);
    }
    messages = projectTools(messages, turnTools(active,entry.turn,entry.generation), active);
    if (active?.creativeReview) {
      const instruction = [reviewInstruction(active.creativeReview), boardInstruction(active)].filter(Boolean).join('\n');
      messages = messages.map((message, index) => (index === 0 || message.sections?.instructions !== undefined) && message.role === 'system'
        ? { ...message, sections: { ...message.sections, instructions: [message.sections?.instructions, instruction].filter(Boolean).join('\n\n') } } : message);
    }
    return messages;
  }

  async function onYield(answer, active) {
    if (active?.goalProjectId || active?.clarification) return null;
    const required = consultationSize(active);
    if (required && !consultationComplete(active,required) && !active.goalTeam && !entry.generation.consultationReminder &&
        entry.toolNames?.includes(GOAL_TEAM_TOOL)) {
      entry.generation.consultationReminder = true;
      return {continue:'尚无独立专员的工作回执。请调用 goal_team_run，按已指定的不同视角分别派工。若缺少必要信息，说明缺口，不能假称完成。'};
    }
    // Text-only consultations already received the specialists’ own checks.
    // A second production audit would overwrite their answer with a checklist.
    if (required && active.goalTeam) return null;
    const count = active?.reviewBinding?.shotCount;
    if (count && count <= 24 && active.creativeReview?.phase === 'prompts' && !active.creativeReview.hold &&
        !active.supplementIds?.length && !active.goalTeam && !entry.generation.promptFormatReminder) {
      const text = (answer?.content || []).filter(b => b.type === 'text').map(b => b.text).join('\n');
      if (text.trim() && !promptBlocks(text, count)) {
        entry.generation.promptFormatReminder = true;
        return {continue: '已确认的分镜共 ' + count + ' 镜。请一次交付完整的 ' + count +
          ' 个独立 text 围栏代码块，每镜一段图片提示词，说明放在块外。保持原意，不改画布或生成。确有阻塞则说明原因。'};
      }
    }
    const pending = pendingCanvasDeliveries(active);
    const batches = active?.goalDispatches?.length || 0;
    const team = active?.goalTeam;
    const pendingMedia = pendingGoalProposalHandoff(active, entry.turn.proposals);
    const handoff = pendingMedia.length ? JSON.stringify(pendingMedia) : '';
    if (!pending.length && handoff && entry.generation.goalProposalReminder !== handoff) {
      entry.generation.goalProposalReminder = handoff;
      const boards = active.goalProposalHandoff.storyboardNodeIds || [];
      const existing = !team && boards.length ? `先派工独立复检已有分镜 ${boards.join('、')}，通过后用 goal_delivery_bind 绑定原节点。` : '';
      return { continue: `待补的媒体生成单：${handoff}。${existing}直接调用 goal_team_run 继续原目标。已声明媒体任务时用 {} 继续，否则为这些节点派工，填写 media、分镜依赖和用户要求的 acceptance.media。拿到专员真实提案回执后再回复。` };
    }
    if (active?.agentMode === 'super' && team?.awaitingStoryboard?.some(id => !pendingStoryboardBindings(team, id).length) &&
        entry.generation.goalStoryboardResumeBatch !== batches) {
      entry.generation.goalStoryboardResumeBatch = batches;
      return { continue: '已验收的分镜已有画布绑定。直接调用 goal_team_run({}) 继续原媒体任务，复用原任务 ID，无需重新派工。' };
    }
    if (!pending.length && (awaitsStandaloneApproval(entry.turn) || entry.turn.proposals?.length)) return null;
    // A prose reply cannot stand in for a requested version-bound delivery.
    // Only reconsider an empty dispatch once, never replay an existing team.
    if (versionedDraft(active) && !team && !batches && !active.supplementIds?.length &&
        !entry.turn.updatedNodeIds?.length && entry.toolNames?.includes(GOAL_TEAM_TOOL) &&
        entry.generation.permissionMode !== 'read-only' && !entry.generation.versionDispatchReminder) {
      entry.generation.versionDispatchReminder = true;
      return { continue: '本轮尚无派工回执，无法绑定已审稿次。信息足够时立即调用 goal_team_run，不能用文字替代派工。缺少必要信息或存在阻塞时如实说明。' };
    }
    if (isTextGoalNode(active?.goalNodeScope) && !batches && !entry.turn.updatedNodeIds?.length &&
        !entry.generation.textConfirmationReconsidered && retryTextConfirmation(answer)) {
      entry.generation.textConfirmationReconsidered = true;
      return { continue: `重新检查当前用户要求，跳过多余的确认。${textClarificationRule}用户已要求独立审稿且可开工时，现在调用 goal_team_run。` };
    }
    if (isTextGoalNode(active?.goalNodeScope) && team?.status === 'completed' && !pending.length &&
        team.tasks.some(task => task.deliveryRef?.nodeId === active.goalNodeScope.nodeId)) return null;
    if (versionedDraft(active) && team?.status === 'completed' && team.tasks.some(t => t.deliveryKind)) {
      if (!pending.length) return null;
      if (batches > (active.goalDeliveryRecoveryRound || 0)) {
        await update(entry, draft => { draft.active.goalDeliveryRecoveryRound = batches; });
        return { continue: '有已验收稿尚未绑定，请说明保存未完成，不能另派保存任务。' };
      }
      return null;
    }
    if (active?.agentMode === 'super') {
      if (batches > (active.goalReviewRound || 0)) {
        await update(entry, draft => { draft.active.goalReviewRound = batches; });
        if (active.goalRevision?.editedNode && active.goalTeam?.tasks.some(task => task.manualDraftNeedsReview)) {
          return { continue: '手工稿尚未验收。向用户说明质检意见或失败原因，等待用户保存下一稿。' };
        }
        const reminder = pending.length ? `以下已验收稿待落地：${pending.map(task => task.id).join('、')}。首次保存 1 至 8 镜分镜用 goal_delivery_save_script，其余先保存节点再用 goal_delivery_bind。` : '';
        if (team?.tasks.some(textTaskReviewPaused)) {
          return { continue: '有文字稿仍有必验项未核实。保留该稿，说明暂缓原因，无须重写或重新派这项任务。' + reminder };
        }
        return { continue: '逐项复核用户最初的交付要求及修改意见、当前版本的独立审核结果和实际画布回执。有遗漏时继续补派，需返工时调用 goal_team_run 的 reviseTaskIds。有阻塞时指出具体原因。' + reminder };
      }
      if (pending.length && batches > (active.goalDeliveryRecoveryRound || 0)) {
        await update(entry, draft => { draft.active.goalDeliveryRecoveryRound = batches; });
        const drafts = pending.map(({ id, deliveryKind, version }) => `${id} (${deliveryKind}, ${version})`).join('、');
        return { continue: `画布尚未绑定这些已验收稿（任务 ID、节点类型、稿次）：${drafts}。首次保存 1 至 8 镜分镜用 goal_delivery_save_script（taskId 和 revision）；已有节点或其他交付用对应画布工具保存原稿，再用真实 nodeId 调用 goal_delivery_bind。直接发出工具调用。` };
      }
    }
  }

  function configuration(scope, selectedHostTools, summary, adjustment, input) {
    if (summary) {
      entry.toolNames = [];
      return { tools: [], instructions: '在当前会话显示已持久化的目标工程回执。' };
    }
    if (adjustment) {
      const tools = entry.generation.permissionMode === 'read-only' ? [] : selectedHostTools.filter(tool => tool.name === GOAL_PROJECT_MUTATE);
      entry.toolNames = tools.map(tool => tool.name);
      return { tools, instructions: '你是 Cat’s TV Super Agent。用 goal_project_mutate 一次提交用户明确要求的调整，只操作所选工程中需要变更的未验收任务。保留已验收作品、无关任务和已有验收条件；用户修改了时长、固定对白或其他明确验收项时，同时更新对应的指令和验收字段。需要澄清时直接问用户。工具保存成功会直接显示持久化回执。失败时如实说明工具原因。' };
    }
    if (memoryRequest(input)) {
      entry.toolNames = [];
      return { tools: [], instructions: '本轮由宿主保存明确的项目设定，只回复“正在核对项目记忆”，不要声称已保存。' };
    }
    const versioned = versionedDraft(input);
    const textOnly = isTextGoalNode(scope);
    const textTools = ['canvas_get', 'canvas_node_update', GOAL_TEAM_TOOL, GOAL_DELIVERY_TOOL];
    const allowedTools = [...selectedHostTools.filter(tool => {
      if (tool.name === GOAL_CLARIFY) return entry.superAgent && !scope && entry.generation.permissionMode !== 'read-only';
      if (versioned) return [GOAL_TEAM_TOOL, 'canvas_get'].includes(tool.name);
      if (textOnly && !textTools.includes(tool.name)) return false;
      if ([GOAL_DELIVERY_TOOL, GOAL_SCRIPT_SAVE_TOOL, GOAL_PROJECT_START, GOAL_PROJECT_MUTATE, GOAL_PROJECT_REVISE_IMAGE].includes(tool.name)) return entry.superAgent && entry.generation.permissionMode !== 'read-only';
      return ![GOAL_TEAM_TOOL, GOAL_MEDIA_TOOL].includes(tool.name) || entry.superAgent;
    }), ...(textOnly || versioned ? [] : entry.pluginTools)];
    entry.toolNames = allowedTools.map(tool => tool.name);
    const instructions = textOnly ? TEXT_HANDOFF_COORDINATOR_PROMPT : versioned ? versionInstructions() : entry.superAgent ? coordinatorInstructions() : SYSTEM_PROMPT;
    return { tools: allowedTools, instructions };
  }

  return { configuration, beforeCanvasWrite, tools, beforeTool, afterTool, projectTurnTools, onYield };
}
