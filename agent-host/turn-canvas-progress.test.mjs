import { expect, test } from 'bun:test';
import { collectTurnEffects, newTurnAccumulator, resetTurnAccumulator } from './canvas-turn.mjs';
import { createTurnProgress, recordedSteps } from './turn-progress.mjs';

test('实时协作只跟随本轮、本画布的写入回执，不把正文、参数或临时节点信息存入操作记录', () => {
  const turn = resetTurnAccumulator(newTurnAccumulator(), 4, 'first');
  turn.canvasId = 'board';
  const tracker = createTurnProgress(1000, turn);
  const receipt = { type: 'lifecycle', phase: 'tool_end', toolName: 'canvas_nodes_create', success: true };
  collectTurnEffects(turn, 'canvas.nodes.create', { canvasId: 'other', revision: 6, created: [{ id: 'foreign' }] });
  expect(tracker.observe(receipt, 1500).canvas).toBeUndefined();
  collectTurnEffects(turn, 'canvas.nodes.create', { canvasId: 'board', revision: 5,
    created: [{ id: 'draft', prompt: 'private' }, { id: 'image', title: 'private' }] });
  const update = tracker.observe(receipt, 1600);
  expect(update.canvas).toEqual({ canvasId: 'board', revision: 5, nodeIds: ['draft', 'image'] });
  expect(tracker.snapshot()).toEqual(update);
  expect(tracker.observe(receipt, 1700)).toBeUndefined();
  expect(JSON.stringify(update)).not.toContain('private');
  expect(JSON.stringify(recordedSteps(update.steps, 1000))).not.toContain('draft');
  collectTurnEffects(turn, 'canvas.node.delete', { canvasId: 'board', revision: 6, deletedNodeIds: ['draft'] });
  expect(tracker.observe({ ...receipt, toolName: 'canvas_node_delete' }, 1900).canvas.nodeIds).toEqual(['image']);
  resetTurnAccumulator(turn, 6, 'second');
  expect(createTurnProgress(2100, turn).observe(receipt, 2200).canvas).toBeUndefined();
});
