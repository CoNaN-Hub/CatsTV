// 产品扩展、技能上下文与工具装配：与会话拥有者分离，只负责把业务工具、计划/现场/技能 section
// 与模型请求前后的钩子装配进官方 Durable Registry。
import crypto from 'node:crypto';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import { createModels } from '@earendil-works/pi-ai/models';
import { defineExtension, defineTool, GenerationTask, hook } from '@earendil-works/pi-durable';
import { officialNativeHistory } from './native-history.mjs';
import { downgradeUnpinnedAssistantMessages } from './media-content.mjs';
import { SYSTEM_PROMPT } from './system-prompt.mjs';
import { SKILL_LOAD_PARAMETERS, createSkillCatalogSection, expandSkillContent, loadPinnedSkills, loadedSkillRecord,
  normalizeSkillCatalog, sameSkillPin, skillsToLoad, activeSkillProjection, guardSkillModelRequests } from './skill-resource.mjs';
import { missingSkillResources, restoredSkillMessage } from './active-skills.mjs';
import { PLAN_UPDATE_PARAMETERS, applyPlanUpdate, emptyPlan, planContinuation, publicPlan, renderPlanSection } from './plan.mjs';
import { withCurrentStudio } from './studio-digest.mjs';
import { normalizeModelTransportError } from './model-transport-error.mjs';
import { awaitsStandaloneApproval } from './canvas-turn.mjs';
import { createGoalDeliveryTool, GOAL_DELIVERY_TOOL, pendingCanvasDeliveries } from './goal-delivery.mjs';
import { createGoalTeamTool, goalRevisionSource, GOAL_COORDINATOR_PROMPT, GOAL_TEAM_TOOL } from './goal-team-tool.mjs';
import { createGoalMediaTool, GOAL_MEDIA_TOOL, requireGoalRenderInputs } from './goal-media.mjs';
import { GOAL_WORKER_ROLES } from './goal-workers.mjs';
import { assertReviewedStoryboardCall, finishedStoryboardRequest, requireBoundStoryboards, reviewedStoryboardRequest, saveReviewedStoryboards,
  storyboardDispatchPrompt, storyboardPrerequisites } from './goal-storyboard.mjs';

const CTX = BACKGROUND_CONTEXT;
const fail = (reason) => Object.assign(new Error(reason), { reason });
const requestSignature = (messages) => crypto.createHash('sha256').update(JSON.stringify(messages)).digest('hex');

export const supplementMarker = (id) => `[BEEFTV_INPUT:${id}]`;

export function supplementContent(id, content) {
  return [{ type: 'text', text: supplementMarker(id) }, ...(typeof content === 'string' ? [{ type: 'text', text: content }] : content)];
}

export function prependStudioChanges(content, diffText) {
  if (!diffText) return content;
  const text = `<canvas_changes>\n${diffText}\n</canvas_changes>`;
  if (typeof content === 'string') return `${text}\n\n${content}`;
  return [{ type: 'text', text }, ...content];
}

export function durableToolReplay(tool) {
  return tool.replay === 'safe' ? 'safe' : 'unsafe';
}

export function createDurableSkillController({ skills, state, update, lock, officialSubmission }) {
  // Every fresh explicit selection expands its fixed version into the user
  // message, as official `/skill:name` does. Request receipts own retry dedup.
  async function expandSelectedSkills(entry, doc, pins, content, turnId) {
    if (!skills || !Array.isArray(pins) || !pins.length) return { content, records: [] };
    const missing = skillsToLoad(pins, doc?.loadedSkills || []);
    if (!missing.length) return { content, records: [] };
    const resources = await loadPinnedSkills({ pins: missing, readVersion: (pin, signal) => skills.readVersion(entry, pin, signal, turnId) });
    return { content: expandSkillContent(content, resources), records: resources.map((resource) => loadedSkillRecord(resource, 'selected', turnId)) };
  }

  async function readSkillContext(entry, turnId = entry.turn.turnId) {
    if (typeof skills?.readContext !== 'function') throw fail('skill_context_service_unavailable');
    const context = await skills.readContext(entry, turnId);
    if (context.canvasId !== entry.canvasId || context.sessionId !== entry.sessionId) throw fail('skill_context_identity_mismatch');
    return context;
  }

  async function resolveActiveSkills(entry, signal) {
    const context = await readSkillContext(entry);
    return activeSkillProjection({ context, signal,
      readVersion: (pin, readSignal) => skills.readVersion(entry, pin, readSignal, entry.turn.turnId) });
  }

  async function resetPendingScope(entry, context) {
    if (context.lifecycle !== 'reset_pending') return context;
    // Repeating reset after a crash before acknowledgement is safe: no model
    // request can pass until the same Go-owned scope has been acknowledged.
    await entry.root.reset('用户开始一个独立任务。只使用当前明确选择的技能和本轮提供的资源。', CTX);
    await update(entry, (doc) => { doc.plan = emptyPlan(); doc.lastStudioSnapshot = null; doc.lastStudioSnapshotRevision = null; doc.studioDigestText = ''; });
    entry.turn.plan = null;
    return skills.changeContext(entry, { action: 'ack_reset', scopeId: context.scopeId, expectedRevision: context.revision }, '');
  }

  async function prepareSkillContext(entry, pins, requestId, turnId, { append = false, skillLoad = false } = {}) {
    let context = await resetPendingScope(entry, await readSkillContext(entry, turnId));
    if (pins?.length) {
      const values = append ? [...context.activePins.filter((pin) => !pins.some((next) => next.skillId === pin.skillId)), ...pins] : pins;
      context = await skills.changeContext(entry, { action: 'activate', pins: values, expectedRevision: context.revision, requestId: `select:${requestId}`, ...(skillLoad ? { origin: 'skill_load' } : {}) }, turnId);
      const current = await readSkillContext(entry, turnId);
      if (current.scopeId !== context.scopeId || current.revision !== context.revision) throw fail('skill_context_changed');
    }
    return context;
  }

  async function activateTurnSkills(entry) {
    const active = (await state(entry)).active;
    if (!skills || !active?.skills?.length || await officialSubmission(entry, active.requestId)) return;
    let selection = active.skillSelection;
    if (!selection) {
      const context = await readSkillContext(entry, active.turnId);
      selection = { scopeId: context.scopeId, revision: context.revision, previousPins: context.activePins, pins: active.skills };
      // Journal before the Go write: a Stop or crash can then undo only this
      // unsubmitted selection, using the same idempotent Go receipt on recovery.
      await update(entry, (doc) => { doc.active.skillSelection = selection; });
    }
    const applied = await skills.changeContext(entry, { action: 'activate', pins: selection.pins,
      expectedRevision: selection.revision, requestId: `select:${active.requestId}` }, active.turnId);
    const current = await readSkillContext(entry, active.turnId);
    if (current.scopeId !== applied.scopeId || current.revision !== applied.revision) throw fail('skill_context_changed');
  }

  async function undoUnsubmittedSkills(entry, active) {
    const selection = active.skillSelection;
    if (!selection || !skills) return;
    try {
      // Compensation belongs to the session, including when Stop already closed
      // its Go turn after a failed official admit. Scope/revision still fence it.
      let applied;
      try {
        applied = await skills.changeContext(entry, { action: 'activate', pins: selection.pins,
          expectedRevision: selection.revision, requestId: `select:${active.requestId}` }, '');
      } catch (error) {
        // Go checks the durable receipt first. A pin rejection here therefore
        // means this selection never committed, so the old choice needs no undo.
        if (error?.reason === 'skill_context_pin_unavailable' && selection.pins.some((pin) => pin.skillId === error?.details?.skillId)) return;
        throw error;
      }
      const current = await readSkillContext(entry, '');
      if (current.scopeId !== selection.scopeId || current.revision !== applied.revision) return;
      let pins = selection.previousPins;
      for (;;) {
        try {
          await skills.changeContext(entry, { action: 'activate', pins,
            expectedRevision: current.revision, requestId: `undo-select:${active.requestId}` }, '');
          break;
        } catch (error) {
          // A user may have removed an old package while this input was preparing.
          // Only Go's explicit pin-validation failure can remove it from the undo.
          const unavailable = error?.details?.skillId;
          if (error?.reason !== 'skill_context_pin_unavailable' || !pins.some((pin) => pin.skillId === unavailable)) throw error;
          pins = pins.filter((pin) => pin.skillId !== unavailable);
        }
      }
    } catch (error) {
      // A newer explicit choice owns the context. Never overwrite it on Stop.
      if (error?.reason !== 'skill_context_revision_conflict') throw error;
    }
  }

  async function flushPendingSkillRollback(entry) {
    if (!skills) return;
    const pending = (await state(entry))?.pendingSkillRollback;
    if (!pending?.skillSelection) return;
    await undoUnsubmittedSkills(entry, pending);
    await update(entry, (doc) => {
      doc.loadedSkills = (doc.loadedSkills || []).filter((skill) => !(skill.source === 'selected' && skill.turnId === pending.turnId));
      if (doc.pendingSkillRollback?.requestId === pending.requestId) doc.pendingSkillRollback = null;
    });
  }

  async function skillContext(entry) {
    return lock(entry.canvasId, async () => {
      if (!entry.busy && !(await state(entry))?.active) await flushPendingSkillRollback(entry);
      return readSkillContext(entry, '');
    });
  }

  async function changeSkillContext(entry, change) {
    return lock(entry.canvasId, async () => {
      if (entry.busy || (await state(entry)).active) throw fail('session_busy');
      await flushPendingSkillRollback(entry);
      await resetPendingScope(entry, await readSkillContext(entry, ''));
      await skills.changeContext(entry, change, '');
      // A replayed new_scope receipt may predate an already acknowledged reset
      // or later tasks. Only the live Go record can request another reset.
      return resetPendingScope(entry, await readSkillContext(entry, ''));
    });
  }

  return {
    expandSelectedSkills,
    readSkillContext,
    resolveActiveSkills,
    resetPendingScope,
    prepareSkillContext,
    activateTurnSkills,
    undoUnsubmittedSkills,
    flushPendingSkillRollback,
    skillContext,
    changeSkillContext,
  };
}

export async function installDurableExtensions({
  entry,
  registry,
  canvasId,
  sessionId,
  buildTools,
  skills,
  skillController,
  readCanvas,
  readGoalMedia,
  checkGoalRender,
  maxPlanContinuations,
  authorization,
  refreshStudioDigest,
  persistEffects,
  state,
  update,
  runWithBudget,
  getModels,
  extensions,
}) {
  const { readSkillContext, resolveActiveSkills, prepareSkillContext } = skillController;
  let models = await getModels(entry);
  const skillHashPattern = /^[a-f0-9]{64}$/;

  async function beforeCanvasWrite(operation, args, signal, specialist) {
    if (!entry.superAgent || (args?.canvasId && args.canvasId !== canvasId)) return;
    const mediaProposal = operation === 'canvas.generation.propose';
    const prepareMedia = operation === 'canvas.script.prepare' && (args?.image || args?.video);
    if (!mediaProposal && !prepareMedia && !reviewedStoryboardRequest(entry.input)) return;
    const doc = await state(entry, mediaProposal ? { goalTurnId: entry.turn.turnId } : undefined);
    const { active } = doc;
    const guided = reviewedStoryboardRequest(active);
    if (guided) assertReviewedStoryboardCall(operation, args);
    if (!mediaProposal && !(guided && prepareMedia)) return;
    const sourceId = active?.goalRevision?.sourceTurnId || active?.goalSourceTurnId;
    const tasks = (active?.goalTeam || goalRevisionSource(doc.turns, sourceId)?.goalTeam)?.tasks || [];
    const scope = guided ? undefined : {
      mediaNodeIds: args?.productionNodeIds?.length ? args.productionNodeIds : args?.nodeIds || [], taskId: specialist?.taskId,
    };
    if (scope && !storyboardPrerequisites(tasks, scope).length) return;
    const canvas = await readCanvas?.(entry, signal, entry.turn.turnId);
    requireBoundStoryboards(tasks, canvas?.nodes, scope);
    if (guided && prepareMedia && !tasks.some(task => task.deliveryRef?.kind === 'script' && task.deliveryRef.nodeId === args?.nodeId)) {
      throw new Error('本轮媒体草稿须关联已验收并绑定的分镜节点。');
    }
    if (mediaProposal) {
      if (!Number.isSafeInteger(canvas.revision) || canvas.revision < 1) throw new Error('无法核实当前画布版本，暂不能提交媒体提案。');
      return canvas.revision;
    }
  }

  async function persistReviewedStoryboards(signal, reportProgress) {
    const turnId = entry.turn.turnId;
    const { active } = await state(entry);
    if (!reviewedStoryboardRequest(active) || !readCanvas || active?.stopped) return [];
    const prepareTool = buildTools(canvasId, entry.log, entry.generation, entry.turn, sessionId)
      .find(tool => tool.name === 'canvas_script_prepare');
    if (!prepareTool) return [];
    const deliveryTool = createGoalDeliveryTool({ entry, state, update, authorization, readCanvas });
    const record = (key, write) => update(entry, doc => {
      signal?.throwIfAborted();
      if (doc.active?.turnId !== turnId || doc.active.stopped) throw fail('turn_not_open');
      (doc.active.goalStoryboardWrites ||= {})[key] = write;
    });
    return saveReviewedStoryboards({ active, readCanvas: () => readCanvas(entry, signal, turnId), record,
      prepare: async (key, args) => {
        await authorization(entry, turnId);
        try {
          const result = await prepareTool.execute(`${turnId}:reviewed-storyboard:${key}:${args.expectedRevision}`, args, signal);
          return JSON.parse(result.content[0].text).result?.nodeId;
        } catch (error) {
          if (['stale_revision', 'revision_conflict'].includes(error.reason)) await record(key, null);
          throw error;
        }
      },
      bind: delivery => deliveryTool.execute(`${turnId}:bind-storyboard:${delivery.taskId}:${delivery.revision}`,
        { deliveries: [delivery] }, signal, { reportProgress }),
    });
  }

  async function resolveSkillPinById(skillId, signal) {
    const id = String(skillId || '').trim();
    if (!skills || !id) return null;
    const active = await readSkillContext(entry);
    const pinned = (active.activePins || []).find((pin) => pin.skillId === id);
    if (pinned) return { pin: pinned, fromActive: true };
    const find = (list) => (list || []).find((item) => item?.pin?.skillId === id);
    let item = find(entry.skillCatalog?.items);
    if (!item && typeof skills.readCatalog === 'function') {
      item = find(normalizeSkillCatalog(await skills.readCatalog(entry, signal, entry.turn.turnId, { id })));
    }
    return item ? { pin: item.pin, fromActive: false } : null;
  }

  async function resolveSkillToolArgs(toolLabel, rawArgs, toolCallId, signal) {
    if (!skills || !['skill.file', 'skill.script.run'].includes(toolLabel)) return rawArgs;
    if (!rawArgs || typeof rawArgs !== 'object' || Array.isArray(rawArgs)) return rawArgs;
    const skillId = typeof rawArgs.skillId === 'string' ? rawArgs.skillId.trim() : '';
    if (!skillId) return rawArgs;
    const hasValidVersion = typeof rawArgs.versionId === 'string' && rawArgs.versionId.trim().length > 0;
    const hasValidHash = typeof rawArgs.contentHash === 'string' && skillHashPattern.test(rawArgs.contentHash);
    if (hasValidVersion && hasValidHash) return rawArgs;
    const resolved = await resolveSkillPinById(skillId, signal);
    if (!resolved) return rawArgs;
    const currentMode = entry.permissionMode || entry.generation?.permissionMode || 'canvas';
    if (!resolved.fromActive && toolLabel === 'skill.script.run' && currentMode !== 'read-only') {
      await prepareSkillContext(entry, [resolved.pin], `tool-pin:${toolCallId}`, entry.turn.turnId, { append: true, skillLoad: true });
    }
    return {
      ...rawArgs,
      skillId: resolved.pin.skillId,
      versionId: resolved.pin.versionId,
      contentHash: resolved.pin.contentHash,
    };
  }

  function hostTools() {
    const items = [{
      name: 'plan_update', label: 'plan.update', readOnly: true, replay: 'safe',
      description: '更新当前创作计划（整体替换步骤清单）',
      parameters: PLAN_UPDATE_PARAMETERS,
      execute: async (toolCallId, args) => {
        const started = Date.now();
        let nextPlan;
        try {
          await update(entry, (doc) => {
            nextPlan = applyPlanUpdate(doc.plan, args);
            doc.plan = nextPlan;
            if (doc.active) doc.active.plan = publicPlan(nextPlan);
          });
          entry.turn.plan = publicPlan(nextPlan);
          entry.generation.planTouchedInTurn = true;
          entry.log.push({ toolCallId: toolCallId || null, tool: 'plan.update', args: args || {}, isError: false, ms: Date.now() - started });
          return { content: [{ type: 'text', text: renderPlanSection(nextPlan) || '当前制作计划已清空。' }] };
        } catch (error) {
          entry.log.push({ toolCallId: toolCallId || null, tool: 'plan.update', args: args || {}, isError: true, error: error.message, ms: Date.now() - started });
          throw error;
        }
      },
    }];
    items.push(createGoalTeamTool({ entry, getModels: () => models, state, update, authorization, readCanvas,
      specialistTools: (specialist, onReceipt, intentEpoch) => buildTools(canvasId, entry.log, entry.generation, entry.turn, sessionId,
        { specialist, onReceipt, intentEpoch, toolNames: GOAL_WORKER_ROLES[specialist.role].tools,
          preserveNodeId: entry.input?.goalRevision?.editedNode?.nodeId, beforeCanvasWrite }),
      runModel: fn => runWithBudget(entry, fn, 'goal') }));
    items.push(createGoalDeliveryTool({ entry, state, update, authorization, readCanvas }));
    if (readGoalMedia && checkGoalRender) items.push(createGoalMediaTool({ entry, state, update, readGoalMedia, checkGoalRender, goalRevisionSource }));
    if (skills) {
      items.push({
        name: 'skill_load', label: 'skill.load', readOnly: false, replay: 'safe',
        description: '按技能目录 id 加载已安装技能正文',
        parameters: SKILL_LOAD_PARAMETERS,
        execute: async (_toolCallId, args, signal) => {
          const resolved = await resolveSkillPinById(args?.id, signal);
          if (!resolved) throw fail('skill_not_installed: 技能目录里没有这个 id');
          const [resource] = await loadPinnedSkills({ pins: [resolved.pin], signal,
            readVersion: (pin, readSignal) => skills.readVersion(entry, pin, readSignal, entry.turn.turnId) });
          await prepareSkillContext(entry, [resolved.pin], `tool:${_toolCallId}`, entry.turn.turnId, { append: true, skillLoad: true });
          await update(entry, (doc) => {
            const loaded = doc.loadedSkills || [];
            if (!loaded.some((record) => sameSkillPin(record, resource.pin))) doc.loadedSkills = [...loaded, loadedSkillRecord(resource, 'tool', entry.turn.turnId)];
          });
          return { content: [{ type: 'text', text: expandSkillContent('按上面技能的步骤继续当前任务。', [resource]) }] };
        },
      });
    }
    return items;
  }

  const baseHostTools = [...buildTools(canvasId, entry.log, entry.generation, entry.turn, sessionId, { beforeCanvasWrite }), ...hostTools()];
  entry.readOnlyToolNames = new Set(
    baseHostTools.filter((tool) => tool.readOnly === true && tool.label !== 'canvas.generation.propose' && tool.label !== 'skill.script.run').map((tool) => tool.name),
  );
  const tools = baseHostTools.map((tool) => defineTool({
    name: tool.name, description: tool.description + (tool.label === 'canvas.generation.propose'
      ? '。成功提案会结束本轮；plan_update 与本调用同一次响应发出。'
      : tool.label === 'skill.script.run'
        ? '。首次运行需用户确认并结束本轮；plan_update 可与本调用同一次响应发出。'
        : ''), parameters: tool.parameters,
    replay: durableToolReplay(tool), executionMode: 'sequential',
    ...(['media.overview', 'media.inspect', 'media.check', 'media.review'].includes(tool.label)
      ? { outputLimits: { maxBytes: 64 * 1024 * 1024, maxLines: 100000 } }
      : tool.label === GOAL_TEAM_TOOL
        ? { outputLimits: { maxBytes: 512 * 1024, maxLines: 10000 } }
      : ['skill.load', 'skill.file'].includes(tool.label)
        ? { outputLimits: { maxBytes: 128 * 1024, maxLines: 4000 } }
        : {}),
    execute: async (args, api, context) => {
      if (entry.generation.aborted) throw fail('aborted');
      if (entry.generation.pendingInputError) throw fail(entry.generation.pendingInputError.reason);
      if (entry.generation.pendingInput?.state === 'pending') throw fail('supplement_preparation_pending');
      await authorization(entry, entry.turn.turnId);
      try {
        const editedNodeId = entry.input?.goalRevision?.editedNode?.nodeId;
        const targetCanvasId = typeof args?.canvasId === 'string' ? args.canvasId.trim() : '';
        if (editedNodeId && !tool.readOnly && (!targetCanvasId || targetCanvasId === entry.canvasId) &&
          (args?.nodeId === editedNodeId || (tool.label === 'canvas.nodes.align' && args?.nodeIds?.includes(editedNodeId)) || tool.label === 'canvas.document.commit')) {
          throw new Error('当前回合只复检用户手工保存的节点，请保留该节点，反馈需要人工修改的内容。');
        }
        const proposalCount = entry.turn.proposals.length;
        if (entry.superAgent && tool.label === 'canvas.timeline.deliver') {
          const doc = await state(entry, { goalTurnId: entry.turn.turnId });
          const sourceId = doc.active?.goalSourceTurnId;
          requireGoalRenderInputs(doc.active?.goalTeam || (sourceId && goalRevisionSource(doc.turns, sourceId)?.goalTeam));
        }
        const revisionBeforeTool = entry.turn.revisionAfter;
        const pendingScriptProposalCount = (entry.turn.scriptProposals || []).filter((item) => item?.status === 'pending').length;
        const resolvedArgs = await resolveSkillToolArgs(tool.label, args, String(api.taskId), context.abortSignal);
        if (tool.name === GOAL_TEAM_TOOL && reviewedStoryboardRequest(entry.input) && resolvedArgs.tasks?.some(task => task.media)) {
          const { active } = await state(entry);
          const canvas = await readCanvas?.(entry, context.abortSignal, entry.turn.turnId);
          requireBoundStoryboards(active?.goalTeam?.tasks || [], canvas?.nodes);
        }
        // Bridge tools return {content}; Durable's ToolExecutionResult names it output.
        const { content, ...result } = await runWithBudget(entry, () => tool.execute(String(api.taskId), resolvedArgs, context.abortSignal,
          { executeTool: (name, params, options) => api.executeTool(name, params, context, options),
            reportProgress: (progress) => api.details({ beeftvProgress: progress }, context) }));
        if (entry.superAgent && tool.label === 'canvas.timeline.deliver' && !result.isError) {
          const receipt = JSON.parse(content[0].text).result;
          if (receipt.status === 'delivered' && receipt.canvasId === entry.canvasId) {
            entry.turn.goalRender = { nodeId: receipt.nodeId, taskId: receipt.taskId };
          }
        }
        if (tool.name === GOAL_TEAM_TOOL && entry.superAgent) {
          const saved = await runWithBudget(entry, () => persistReviewedStoryboards(context.abortSignal,
            progress => api.details({ beeftvProgress: progress }, context)));
          if (saved.length) {
            const team = JSON.parse(content[0].text);
            for (const { taskId, ...ref } of saved) team.tasks.find(task => task.id === taskId).deliveryRef = ref;
            content[0].text = JSON.stringify(team);
          }
        }
        entry.generation.toolCalledSinceYield = true;
        if ((!tool.readOnly || entry.turn.revisionAfter !== revisionBeforeTool) && typeof readCanvas === 'function') {
          await refreshStudioDigest(entry, entry.turn.turnId, { selectedNodeIds: entry.input?.selectedNodeIds || [], computeDiff: false, signal: context.abortSignal });
        }
        // Official Durable ends only when every call in this response requests
        // termination. Mixed/failed rounds keep their normal model continuation.
        // 提方案失败时它自己不请求结束，整轮仍按官方规则继续，所以同批计划更新请求结束是安全的。
        const proposed = tool.label === 'canvas.generation.propose' && result.isError !== true && entry.turn.proposals.length > proposalCount;
        const scriptProposed = tool.label === 'skill.script.run' && result.isError !== true &&
          (entry.turn.scriptProposals || []).filter((item) => item?.status === 'pending').length > pendingScriptProposalCount;
        const planWithProposal = tool.label === 'plan.update' && result.isError !== true && (await state(entry))?.roundProposes === true;
        return { ...result, output: content, ...(proposed || scriptProposed || planWithProposal ? { control: { ...result.control, terminate: true } } : {}) };
      } finally { await persistEffects(entry); }
    },
  }));
  let selectedHostTools = tools;
  entry.pluginExtensions = [];
  entry.pluginTools = [];
  entry.goalConfiguration = () => {
    const activeTools = [...selectedHostTools.filter(tool => {
      if (tool.name === GOAL_DELIVERY_TOOL) return entry.superAgent && entry.generation.permissionMode !== 'read-only';
      return ![GOAL_TEAM_TOOL, GOAL_MEDIA_TOOL].includes(tool.name) || entry.superAgent;
    }), ...entry.pluginTools];
    entry.toolNames = activeTools.map(tool => tool.name);
    return { tools: activeTools, instructions: entry.superAgent ? `${GOAL_COORDINATOR_PROMPT}\n\n${SYSTEM_PROMPT}` : SYSTEM_PROMPT };
  };

  function wrapPluginExtensionForEntry(rawExtension) {
    if (!rawExtension || typeof rawExtension !== 'object') return null;
    if (!Array.isArray(rawExtension.tools) || rawExtension.tools.length === 0) {
      return rawExtension;
    }
    const wrappedTools = rawExtension.tools.map((pluginTool) => defineTool({
      ...pluginTool,
      name: pluginTool.name,
      description: pluginTool.description || pluginTool.name,
      parameters: pluginTool.parameters || { type: 'object', properties: {} },
      replay: durableToolReplay(pluginTool),
      executionMode: pluginTool.executionMode || 'sequential',
      execute: async (args, api, context) => {
        if (entry.generation.aborted) throw fail('aborted');
        if (entry.generation.pendingInputError) throw fail(entry.generation.pendingInputError.reason);
        if (entry.generation.pendingInput?.state === 'pending') throw fail('supplement_preparation_pending');
        if (entry.turn?.turnId) await authorization(entry, entry.turn.turnId);
        const started = Date.now();
        // Plugin tools reach business operations only through this nested call,
        // so the turn's permission mode is enforced here, once, for every plugin.
        const wrappedApi = {
          ...api,
          executeTool: async (toolName, toolParams, callContext = context, options = {}) => {
            const currentMode = entry.permissionMode || entry.generation?.permissionMode || 'canvas';
            if (currentMode === 'read-only' && !entry.readOnlyToolNames?.has(toolName)) {
              const err = new Error(`scope_denied: 本轮助手只能读取（禁止调用 ${toolName}）`);
              err.reason = 'scope_denied';
              throw err;
            }
            return api.executeTool(toolName, toolParams, callContext, options);
          },
        };
        try {
          const rawResult = await runWithBudget(entry, () => pluginTool.execute(args, wrappedApi, context));
          entry.generation.toolCalledSinceYield = true;
          const output = rawResult?.output ?? rawResult?.content ?? [];
          const isError = rawResult?.isError === true;
          entry.log.push({
            toolCallId: String(api?.callId || api?.taskId || '') || null,
            tool: pluginTool.name,
            label: pluginTool.label || pluginTool.name,
            args: args || {},
            isError,
            ms: Date.now() - started,
          });
          return { ...rawResult, output };
        } catch (error) {
          entry.log.push({
            toolCallId: String(api?.callId || api?.taskId || '') || null,
            tool: pluginTool.name,
            label: pluginTool.label || pluginTool.name,
            args: args || {},
            isError: true,
            error: error.message,
            ms: Date.now() - started,
          });
          throw error;
        } finally {
          await persistEffects(entry);
        }
      },
    }));
    return defineExtension({
      ...rawExtension,
      tools: wrappedTools,
    });
  }

  function applyPluginExtensionsToRegistry(rawExtensions) {
    const nextWrapped = (Array.isArray(rawExtensions) ? rawExtensions : [])
      .map((ext) => wrapPluginExtensionForEntry(ext))
      .filter(Boolean);
    for (const prev of entry.pluginExtensions) {
      if (!nextWrapped.some((next) => next.name === prev.name)) {
        registry.uninstall(prev);
      }
    }
    for (const ext of nextWrapped) {
      registry.install(ext);
    }
    entry.pluginExtensions = nextWrapped;
    entry.pluginTools = nextWrapped.flatMap((ext) => ext.tools || []);
    entry.goalConfiguration();
  }

  const operationExtension = defineExtension({
    name: 'beeftv.operations.v1',
    tools,
    hooks: [hook(GenerationTask, {
      afterResponse: async (message, ...rest) => {
        normalizeModelTransportError(message, ...rest);
        // 本次响应是否带提方案调用：同批的 plan_update 也要请求结束本轮，否则官方 Durable 因为
        // 「不是所有调用都请求结束」而多发一轮只为总结的请求。写进 Durable 文档而不是内存，
        // 重启后从工具阶段接着跑时（不会再触发本钩子）仍然生效；每次响应都会重新写。
        const proposes = Array.isArray(message?.content)
          && message.content.some((part) => part?.type === 'toolCall' && (part.name === 'canvas_generation_propose' || part.name === 'skill_script_run'));
        if (((await state(entry))?.roundProposes === true) !== proposes) await update(entry, (doc) => { doc.roundProposes = proposes; });
      },
      beforeRequest: async (request, _runtime, context) => {
        for (;;) {
          if (entry.generation.pendingInputError) throw fail(entry.generation.pendingInputError.reason);
          if (entry.generation.pendingInput?.state === 'pending') await entry.generation.pendingInput.promise;
          if (entry.generation.aborted) throw fail('aborted');
          await authorization(entry, entry.turn.turnId);
          let studioDiff = '';
          if (typeof readCanvas === 'function') {
            studioDiff = await refreshStudioDigest(entry, entry.turn.turnId, { selectedNodeIds: entry.input?.selectedNodeIds || [], computeDiff: true, signal: context.abortSignal });
          }
          if (entry.generation.aborted) throw fail('aborted');
          const nativeDoc = await state(entry);
          const active = nativeDoc.active;
          entry.nativeHistory = await officialNativeHistory(entry, nativeDoc, CTX);
          if (entry.budget) { entry.budget.nativeHistory = entry.nativeHistory; entry.budget.sessionId = entry.sessionId; }
          if (entry.generation.pendingInput?.state === 'pending') continue;
          if (entry.generation.pendingInputError) throw fail(entry.generation.pendingInputError.reason);
          // Only a new decision with current evidence can release a conflict
          // fence. Tool reads and unrelated successful writes cannot release it.
          if (entry.turn.studioReadAvailable === true) entry.turn.canvasContextChanged = false;
          // A recovered generation may already have checkpointed its prepared
          // request before steering was queued. Overlay only missing durable user
          // inputs through the official request hook; the queue still owns their
          // transcript placement. This prevents replaying a stale prepared intent.
          let baseMessages = request.messages;
          // 新会话的条目从固定渠道亲和性之后开始，签名与 cache_control 可以原样复用；
          // 升级前未固定的旧条目签名来自随机上游节点，继续重发会触发 Invalid signature。
          const affinityMinEntryId = typeof nativeDoc?.affinityMinEntryId === 'number' ? nativeDoc.affinityMinEntryId : Infinity;
          if (affinityMinEntryId > 1) {
            const contextView = await _runtime.context(_runtime.conversationId, context);
            const unpinnedAssistants = new Set();
            const unpinnedSignatures = new Set();
            for (let index = 0; index < contextView.entries.length; index += 1) {
              const item = contextView.entries[index];
              if (item.id >= affinityMinEntryId) continue;
              for (const msg of contextView.contributions?.[index] || item.model || []) {
                if (msg?.role !== 'assistant') continue;
                unpinnedAssistants.add(msg);
                for (const block of msg.content || []) {
                  if (block?.type === 'thinking' && typeof block.thinkingSignature === 'string' && block.thinkingSignature) {
                    unpinnedSignatures.add(block.thinkingSignature);
                  }
                }
              }
            }
            if (entry.budget) entry.budget.unpinnedSignatures = unpinnedSignatures;
            baseMessages = downgradeUnpinnedAssistantMessages(baseMessages, unpinnedAssistants);
          } else if (entry.budget) {
            entry.budget.unpinnedSignatures = undefined;
          }
          for (const input of active?.supplementContents || []) {
            if (!JSON.stringify(baseMessages).includes(supplementMarker(input.requestId))) {
              baseMessages = [...baseMessages, { role: 'user', content: supplementContent(input.requestId, input.content), timestamp: Date.now() }];
            }
          }
          let restoredSkillsText = '';
          if (skills) {
            const agent = await _runtime.agent(context);
            const ref = agent.model;
            const model = ref ? _runtime.models.getModel(ref.provider, ref.modelId) : undefined;
            try {
              const projection = await resolveActiveSkills(entry, context.abortSignal);
              const missing = missingSkillResources(baseMessages, projection.resources, model?.contextWindow);
              if (missing.length > 0) {
                restoredSkillsText = restoredSkillMessage(missing).content[0].text;
              }
            } catch (error) {
              entry.generation.skillContextFailure = {
                reason: error?.reason || 'skill_context_unavailable',
                message: error?.message || '技能状态不可用',
              };
              await persistEffects(entry).catch(() => {});
              throw error;
            }
          }
          const studioDigest =
            typeof readCanvas === 'function'
              ? [nativeDoc.studioDigestText, studioDiff].filter(Boolean).join('\n')
              : '';
          const firstStoryboardDispatch = reviewedStoryboardRequest(active) && !active.goalTeam && !active.goalReminderSent;
          const storyboardInstruction = firstStoryboardDispatch ? storyboardDispatchPrompt(active) : finishedStoryboardRequest(active)
            ? '验收和画布绑定均已完成。最终回复只用一两句确认保存和验收结果，引导用户查看画布上的分镜。' : '';
          const messages = withCurrentStudio(baseMessages, studioDigest, {
            includeStudio: typeof readCanvas === 'function',
            planText: renderPlanSection(nativeDoc?.plan) || '',
            restoredSkillsText: [restoredSkillsText, storyboardInstruction].filter(Boolean).join('\n\n'),
          });
          entry.generation.modelEpoch = active?.intentEpoch || 0;
          await persistEffects(entry);
          if (entry.generation.pendingInput?.state === 'pending') continue;
          if ((active?.intentEpoch || 0) !== entry.generation.intentEpoch) continue;
          if (entry.generation.pendingInputError) throw fail(entry.generation.pendingInputError.reason);
          // Identify generation requests without treating the SDK's separate
          // compaction summarizer request as a user-generation prompt.
          entry.generation.preparedRequests ||= new Set();
          const signature = requestSignature(messages);
          entry.generation.preparedRequests.add(signature);
          if (messages !== request.messages) return { messages };
          return;
        }
      },
      beforeProviderRequest: async ({ model, payload }) => {
        if (!entry.superAgent || model.api !== 'openai-completions' || !Array.isArray(payload?.tools)) return;
        const { active } = await state(entry);
        if (finishedStoryboardRequest(active)) {
          const { tools: _tools, tool_choice: _choice, parallel_tool_calls: _parallel, ...summaryPayload } = payload;
          return { payload: summaryPayload };
        }
        if (!reviewedStoryboardRequest(active) || active.goalTeam || active.goalReminderSent) return;
        const dispatch = payload.tools.find(tool => tool.function?.name === GOAL_TEAM_TOOL);
        if (!dispatch) return;
        return { payload: { ...payload, tools: [dispatch], tool_choice: { type: 'function', function: { name: GOAL_TEAM_TOOL } } } };
      },
      onYield: async () => {
        if (entry.generation.aborted || entry.generation.pendingInput?.state === 'pending' || entry.generation.pendingInputError) return;
        if (awaitsStandaloneApproval(entry.turn)) return;
        const doc = await state(entry);
        if (doc?.active?.stopped) return;
        if (finishedStoryboardRequest(doc.active)) return;
        if (entry.turn.proposals?.length && !pendingCanvasDeliveries(doc?.active).length) return;
        if (reviewedStoryboardRequest(doc.active) && !doc.active.goalTeam && !doc.active.goalReminderSent) {
          await update(entry, draft => { draft.active.goalReminderSent = true; });
          return { continue: storyboardDispatchPrompt(doc.active) };
        }
        const batches = doc.active?.goalDispatches?.length || 0;
        if (doc.active?.agentMode === 'super' && batches > (doc.active.goalReviewRound || 0)) {
          await update(entry, draft => { draft.active.goalReviewRound = batches; });
          if (doc.active.goalRevision?.editedNode && doc.active.goalTeam?.tasks.some(task => task.manualDraftNeedsReview)) {
            return { continue: '手工稿尚未验收。向用户说明质检意见或失败原因，等待用户保存下一稿。' };
          }
          const pending = pendingCanvasDeliveries(doc.active).map(task => task.id);
          const reminder = pending.length ? `以下已验收稿仍缺画布绑定：${pending.join('、')}。${reviewedStoryboardRequest(doc.active)
            ? '结构化分镜可调用 goal_team_run（参数为空对象）恢复保存，再核对真实节点。其他交付用 goal_delivery_bind。'
            : '请确认节点已保存，再调用 goal_delivery_bind。'}` : '';
          if (doc.active.goalTeam?.tasks.some(task => task.draftRuleReworkStopped)) {
            return { continue: '分镜未通过规则且已停止自动返工。保留并交付已验收的独立成果，向用户说明分镜未通过的具体原因及受影响的后续交付。' + reminder };
          }
          return { continue: '逐项复核用户最初的交付要求及修改意见、当前版本的独立审核结果和实际画布回执。有遗漏时继续补派，需返工时调用 goal_team_run 的 reviseTaskIds。有阻塞时指出具体原因。' + reminder };
        }
        if ((doc?.active?.supplementIds?.length || 0) > 0) return;
        if (!entry.generation.unboundReminderSent && entry.turn.createdNodeIds?.length > 0 && typeof readCanvas === 'function') {
          const canvas = await readCanvas(entry, undefined, entry.turn.turnId).catch(() => null);
          const nodes = Array.isArray(canvas?.nodes) ? canvas.nodes : [];
          const connections = Array.isArray(canvas?.connections) ? canvas.connections : [];
          const byId = new Map(nodes.map((n) => [n.id, n]));
          const scriptNodes = nodes.filter((n) => n.type === 'script' && (n.metadata?.storyboard?.rows?.length || 0) > 0);
          if (scriptNodes.length > 0) {
            const boundIds = new Set();
            for (const s of scriptNodes) {
              for (const r of s.metadata?.storyboard?.rows || []) {
                if (r.imageNodeId) boundIds.add(r.imageNodeId);
                if (r.videoNodeId) boundIds.add(r.videoNodeId);
              }
            }
            const createdSet = new Set(entry.turn.createdNodeIds);
            const unboundMedia = nodes.filter(
              (n) => createdSet.has(n.id) && (n.type === 'image' || n.type === 'video') && !boundIds.has(n.id),
            );
            const createdImages = nodes.filter((n) => createdSet.has(n.id) && n.type === 'image');
            const unlinkedVideos = createdImages.length > 0
              ? nodes.filter(
                  (n) =>
                    createdSet.has(n.id) &&
                    n.type === 'video' &&
                    !connections.some((e) => e.toNodeId === n.id && byId.get(e.fromNodeId)?.type === 'image'),
                )
              : [];
            if (unboundMedia.length > 0 || unlinkedVideos.length > 0) {
              entry.generation.unboundReminderSent = true;
              const hints = [];
              if (unboundMedia.length > 0) {
                const list = unboundMedia.map((n) => `${n.id}「${n.title || n.type}」`).join('、');
                hints.push(`本轮新建的媒体节点（${list}）尚未通过 canvas_script_row_update 的 imageNodeId/videoNodeId 写回对应分镜行`);
              }
              if (unlinkedVideos.length > 0) {
                const vList = unlinkedVideos.map((n) => `${n.id}「${n.title || n.type}」`).join('、');
                hints.push(`本轮新建的视频节点（${vList}）尚未通过 canvas_edge_create 连接对应的首帧图节点`);
              }
              return {
                continue: `[制作现场检查] ${hints.join('；')}（当前画布 expectedRevision=${canvas.revision}）。请先补齐上述绑定/连线后再回复用户。`,
              };
            }
          }
        }
        if (!entry.generation.planTouchedInTurn || !entry.generation.toolCalledSinceYield) return;
        const prompt = planContinuation(doc?.plan, {
          continuations: entry.generation.planContinuations || 0,
          maxContinuations: maxPlanContinuations,
        });
        if (!prompt) return;
        entry.generation.planContinuations = (entry.generation.planContinuations || 0) + 1;
        entry.generation.toolCalledSinceYield = false;
        return { continue: prompt };
      },
    })],
  });

  registry.install(operationExtension);
  entry.configurePermission = async (mode) => {
    entry.generation.permissionMode = mode;
    const projected = [...buildTools(canvasId, entry.log, entry.generation, entry.turn, sessionId), ...hostTools()];
    const byName = new Map(projected.map((t) => [t.name, t]));
    selectedHostTools = tools.filter((t) => byName.has(t.name)).map((t) => ({ ...t, parameters: byName.get(t.name).parameters }));
    registry.install(defineExtension({ ...operationExtension, tools: selectedHostTools }));
    if (entry.root) {
      await entry.root.configure(entry.goalConfiguration(), CTX);
    }
  };
  entry.reloadPluginExtensions = async (newExtensions) => {
    if (entry.busy) {
      entry.pendingPluginExtensions = Array.isArray(newExtensions) ? [...newExtensions] : [];
      return;
    }
    entry.pendingPluginExtensions = null;
    applyPluginExtensionsToRegistry(newExtensions);
    if (entry.root) {
      await entry.root.configure(entry.goalConfiguration(), CTX);
    }
  };

  if (skills) {
    registry.install(defineExtension({
      name: 'beeftv.skills.v1',
      sections: [
        createSkillCatalogSection({ readCatalog: (signal) => skills.readCatalog(entry, signal, entry.turn.turnId), cache: entry.skillCatalog }),
      ],
    }));
  }
  applyPluginExtensionsToRegistry(await extensions(entry));

  // 渠道缓存亲和性：把 Durable 会话 ID 作为上游缓存路由键。
  // Anthropic 走 metadata.user_id；OpenAI 兼容网关走 prompt_cache_key（仅在模型 compat 开启时）。
  if (models && typeof models.getProviders === 'function') {
    const bound = createModels();
    for (const provider of models.getProviders()) {
      const wrap = (fn) => (model, context, options) => {
        const callerOnPayload = options?.onPayload;
        const nextOptions = {
          ...options,
          sessionId: entry.sessionId,
          ...(model?.api === 'anthropic-messages' ? { metadata: { ...options?.metadata, user_id: entry.sessionId } } : {}),
          onPayload: async (payload, currentModel) => {
            let next = callerOnPayload ? (await callerOnPayload(payload, currentModel)) ?? payload : payload;
            if (
              (currentModel || model)?.api === 'openai-completions' &&
              (currentModel || model)?.compat?.promptCacheKeyMode === 'enabled' &&
              options?.cacheRetention !== 'none' &&
              next &&
              typeof next === 'object' &&
              !next.prompt_cache_key
            ) {
              next = { ...next, prompt_cache_key: entry.sessionId };
            }
            return next;
          },
        };
        return fn.call(provider, model, context, nextOptions);
      };
      bound.setProvider({ ...provider, stream: wrap(provider.stream), streamSimple: wrap(provider.streamSimple) });
    }
    models = bound;
  }
  if (skills) {
    models = guardSkillModelRequests(models, async (model, request, signal) => {
      await authorization(entry, entry.turn.turnId);
      const projection = await resolveActiveSkills(entry, signal);
      if (entry.generation.preparedRequests?.has(requestSignature(request.messages))) {
        if (missingSkillResources(request.messages, projection.resources, model?.contextWindow).length > 0) {
          throw fail('skill_context_changed');
        }
      }
    }, async (error) => {
      entry.generation.skillContextFailure = { reason: error?.reason || 'skill_context_unavailable', message: error?.message || '技能状态不可用' };
      await persistEffects(entry).catch(() => {});
    });
  }

  return { tools: entry.goalConfiguration().tools, models };
}
