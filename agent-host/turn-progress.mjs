import { businessLifecycle } from './business-progress.mjs';

export const modelStages = new Set(['started', 'planning', 'reasoning', 'retrying', 'output']);

// Progress is a display projection, never a transcript. Persist only closed
// event fields. In particular, never serialize arguments, results or notes.
function stepFor(event) {
  const phase = event?.phase;
  switch (phase) {
    case 'model': return modelStages.has(event.stage) ? { phase, stage: event.stage } : null;
    case 'tool': case 'tool_end': {
      if (!/^[a-z][a-z0-9_.]{0,63}$/.test(event.toolName || '')) return null;
      return { phase, toolName: event.toolName,
        ...(phase === 'tool_end' && typeof event.success === 'boolean' ? { success: event.success } : {}) };
    }
    case 'business': {
      // Delegation has a dedicated, richer live view. Do not copy its contents.
      if (event.stage === 'delegating') return { phase, stage: 'delegating' };
      const progress = businessLifecycle(event.toolName, { catstvProgress: event });
      if (!progress) return null;
      const { type, ...step } = progress;
      return step;
    }
    case 'retry': case 'retry_end': case 'compaction': case 'compaction_end': return { phase };
    default: return null;
  }
}

export function recordedSteps(items, totalMs) {
  if (!Array.isArray(items)) return [];
  return items.slice(-40).flatMap(item => {
    const step = stepFor(item);
    if (!step || !Number.isSafeInteger(item.elapsedMs) || item.elapsedMs < 0 || item.elapsedMs > totalMs) return [];
    return [{ ...step, elapsedMs: item.elapsedMs }];
  });
}

// Only completed, explicitly public Codex commentary can reach this boundary.
// Reject multiline output, tool payloads, links, local paths and credential-like
// text. Never interpolate a note as Markdown, store it or feed it to the model.
function publicNote(text) {
  if (typeof text !== 'string' || text.length > 200 || /[\p{C}\p{Zl}\p{Zp}<>{}\[\]\x60\\/]/u.test(text)) return;
  if (/[_=]|(?:authorization|bearer|password|secret|token|api[ -]?key|cookie|sk-|密钥|口令|令牌)|[A-Za-z0-9-]{28}/iu.test(text)) return;
  return text.trim() || undefined;
}

function publicPrompt({ kind, index, text }) {
  if (!['image', 'video', 'audio'].includes(kind) || !Number.isInteger(index) || index < 0 || index >= 24 ||
      typeof text !== 'string' || !text.trim() || text.length > 8000 ||
      /[<>{}\x60\x00-\x08\x0b\x0c\x0e-\x1f]|(?:file|https?):|(?:^|\s)(?:~?\/|[a-z]:\\)|(?:authorization|bearer\b|password|secret|token\s*[:=]|api[ _-]?key|cookie\s*[:=]|sk-|密钥|口令|令牌)/iu.test(text)) return;
  return { kind, index, text };
}

// Only committed operations on the originating canvas can move a badge. The
// live snapshot is separate from recordedSteps, which also backs old history.
function canvasReceipt(turn, previous) {
  const canvasId = turn?.canvasId;
  const change = canvasId && turn.canvasChanges?.[canvasId];
  if (!change || !Number.isSafeInteger(change.revisionAfter) ||
      change.revisionAfter <= (previous?.revision ?? change.revisionBefore)) return previous;
  const ids = new Set([...change.createdNodeIds, ...change.updatedNodeIds]);
  for (const id of change.deletedNodeIds || []) ids.delete(id);
  return { canvasId, revision: change.revisionAfter, nodeIds: [...ids].slice(-64) };
}

export function createTurnProgress(startedAt, turn, review) {
  const reviewPhase = !review?.hold && ['concept','storyboard','prompts','images','video'].includes(review?.phase) && review.phase;
  let lastStep, note, updatedAt, lastTeam, draftPrompt;
  const updates = [];
  let canvas;
  const turnId = turn?.turnId;
  const steps = [];
  const snapshot = () => updatedAt === undefined ? undefined : {
    updatedAt, steps: [...steps], ...(reviewPhase ? { reviewPhase } : {}), ...(note ? { note } : {}), ...(canvas ? { canvas } : {}),
    ...(updates.length ? { updates: [...updates] } : {}), ...(draftPrompt ? { draftPrompt } : {}),
  };
  function observe(event, now = Date.now()) {
    if (event.type === 'update') {
      const text = publicNote(event.text);
      if (!text || note === text) return;
      note = text;
      if (updates.at(-1) !== text) updates.push(text);
      if (updates.length > 12) updates.shift();
    } else if (event.type === 'draft_prompt') {
      const draft = publicPrompt(event);
      if (!draft || (draftPrompt?.text === draft.text && draftPrompt.index === draft.index && draftPrompt.kind === draft.kind)) return;
      draftPrompt = draft;
    } else if (event.type === 'lifecycle') {
      const step = stepFor(event);
      if (!step) return;
      const key = JSON.stringify(step);
      const team = event.goalTeam?.tasks?.map(task => task.status).join(',');
      const nextCanvas = turnId && turnId === turn.turnId ? canvasReceipt(turn, canvas) : undefined;
      if (lastStep === key && team === lastTeam && nextCanvas === canvas) return;
      canvas = nextCanvas;
      if (lastStep !== key) {
        steps.push({ ...step, elapsedMs: Math.max(0, now - startedAt) });
        if (steps.length > 40) steps.shift();
        lastStep = key;
      }
      lastTeam = team;
      if (step.phase !== 'model' || ['started', 'retrying', 'output'].includes(step.stage)) note = undefined;
      if (step.phase !== 'model' || ['started', 'retrying'].includes(step.stage)) draftPrompt = undefined;
    } else if (event.type !== 'pulse') return;
    updatedAt = now;
    return snapshot();
  }
  return { observe, snapshot };
}

export function reportProgress(entry, event) {
  const progress = entry.progress?.observe(event);
  if (progress) for (const listener of entry.listeners || []) listener({ type: 'progress', progress });
}
