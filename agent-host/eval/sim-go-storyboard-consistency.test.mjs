import { describe, expect, test } from 'bun:test';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createOperationBridge } from '../operation-bridge.mjs';
import { newTurnAccumulator, resetTurnAccumulator } from '../canvas-turn.mjs';
import { storyboardReminder } from '../storyboard-links.mjs';
import { buildStudioDigest } from '../studio-digest.mjs';
import { createSimGo } from './sim-go.mjs';

function emptyCanvas(sim, canvasId) {
  return sim.ensureCanvas(canvasId, {
    id: canvasId,
    title: '分镜一致性',
    revision: 1,
    nodes: [],
    connections: [],
    timeline: null,
  });
}

describe('连续镜头共用一个视频草稿', () => {
  const rows = [
    { durationSeconds: 1.5, plotDescription: '双人中景', videoMotionPrompt: '镜头缓推' },
    { durationSeconds: 2.5, plotDescription: '切到女孩近景', dialogue: '车来了。' },
    { durationSeconds: 4, plotDescription: '远景', videoMotionPrompt: '列车驶过' },
  ];
  const video = { model: 'seedance-1.0', generateAudio: 'true' };

  test('操作桥保留合生参数，按表序绑定，重复行只进入一次提案和模拟确认', async () => {
    const hostToken = 'sim-storyboard';
    const sim = createSimGo({ hostToken });
    const canvasId = 'clip-canvas';
    emptyCanvas(sim, canvasId);
    const { turnId } = sim.beginTurn({ canvasId });
    await sim.listen();
    try {
      const bridge = createOperationBridge({ opsUrl: sim.opsUrl, hostToken, turnBudgetContext: new AsyncLocalStorage() });
      await bridge.loadDescriptors();
      const turn = resetTurnAccumulator(newTurnAccumulator(), 1, turnId);
      const tools = bridge.buildTools(canvasId, [], { aborted: false }, turn, 'sim-session');
      const prepare = tools.find(tool => tool.name === 'canvas_script_prepare');
      const propose = tools.find(tool => tool.name === 'canvas_generation_propose');
      expect(prepare.parameters.properties.combineVideo.type).toBe('boolean');
      const read = reply => JSON.parse(reply.content[0].text).result;
      const table = read(await prepare.execute('table', { expectedRevision: 1, script: { title: '站台', rows } }));
      const [one, two, three] = table.shots.map(shot => shot.rowId);
      const params = { expectedRevision: 2, nodeId: table.nodeId, combineVideo: true, video };
      const clip = read(await prepare.execute('clip', { ...params, rowIds: [two, one] }));
      expect(clip.shots.map(shot => shot.rowId)).toEqual([one, two]);
      const nodeIds = clip.shots.map(shot => shot.videoNodeId);
      const [id] = nodeIds;
      expect(clip.created).toEqual([{ id, type: 'video', title: '镜头 1–2 · 视频' }]);
      expect(nodeIds).toEqual([id, id]);
      expect(turn.createdNodeIds).toEqual([table.nodeId, id]);
      const doc = sim.ensureCanvas(canvasId);
      expect(doc.connections).toHaveLength(1);
      expect(doc.connections[0]).toMatchObject({ fromNodeId: table.nodeId, toNodeId: id, relation: 'storyboard-output' });
      expect(doc.connections[0].fromHandleId).toBeUndefined();
      expect(doc.nodes[0].metadata.storyboard.rows.find(row => row.id === three).videoNodeId).toBeUndefined();
      expect(buildStudioDigest(doc).text).toContain(`镜1、2 共用视频 ${id}`);
      const receipt = read(await propose.execute('proposal', { kind: 'video', nodeIds, productionNodeIds: nodeIds }));
      expect(sim.opLog.at(-1).params).toMatchObject({ nodeIds: [id], productionNodeIds: [id] });
      expect(receipt.targets).toHaveLength(1);
      expect(receipt.targets[0].parameters.seconds).toBe('4');
      expect(receipt.targets[0].prompt).toMatch(/0–1\.5 秒.*镜头缓推\n.*1\.5–4 秒.*女孩近景.*车来了/);
      expect(sim.tasks.size).toBe(0);
      expect(await sim.confirmProposals(receipt.proposalId)).toHaveLength(1);
      expect(sim.counts.duplicateProposals).toBe(0);
    } finally {
      await sim.close();
    }
  });

  test('本机合生复用共享参考图，生成首帧时改接每行首帧', () => {
    for (const withFrames of [false, true]) {
      const sim = createSimGo();
      const canvasId = 'native-clip';
      const doc = emptyCanvas(sim, canvasId);
      doc.nodes.push({ id: 'train', type: 'image', title: '站台' });
      const drafts = rows.slice(0, 2).map(row => ({ ...row, imageRefs: [{ nodeId: 'train', role: 'environment' }] }));
      const result = sim.executeOp('canvas.script.prepare', {
        canvasId, expectedRevision: 1, script: { title: '出发', rows: drafts }, combineVideo: true,
        ...(withFrames ? { image: { model: 'seedream-3.0' } } : {}),
      }, 'native').result;
      const current = sim.ensureCanvas(canvasId);
      const clip = current.nodes.find(node => node.type === 'video');
      expect(clip.metadata.model).toBeUndefined();
      expect(clip.metadata.prompt).not.toContain('参考图');
      expect(clip.metadata.storyboardRowIds).toEqual(result.shots.map(shot => shot.rowId));
      const refs = current.connections.filter(edge => edge.toNodeId === clip.id && edge.relation === 'storyboard-asset-reference');
      expect(refs.map(edge => edge.fromNodeId)).toEqual(withFrames ? result.shots.map(shot => shot.imageNodeId) : ['train']);
      const turn = { createdNodeIds: result.created.map(node => node.id) };
      expect(storyboardReminder(current, turn, true)).toBeUndefined();
      if (!withFrames) {
        const hint = storyboardReminder({ ...current, connections: [] }, turn, true);
        expect(hint.split(`train → ${clip.id}`)).toHaveLength(2);
        const [first, second] = clip.metadata.storyboardRowIds;
        const update = (revision, patch) => sim.executeOp('canvas.script.row.update', {
          canvasId, expectedRevision: revision, nodeId: result.nodeId, patches: [patch],
        }, `edit-${revision}`).result;
        const changed = update(2, { rowId: first, videoNodeId: clip.id, videoMotionPrompt: '固定机位' });
        expect(changed.createdEdgeIds).toEqual([]);
        expect(changed.skippedNodeIds).toEqual([clip.id]);
        expect(update(3, { rowId: first, videoNodeId: '' }).deletedEdgeIds).toEqual([]);
        expect(update(4, { rowId: second, videoNodeId: '' }).deletedEdgeIds).toHaveLength(1);
      }
    }
  });

  test('共享端口只带入图片，显式指定剧本作为参考图仍被拒绝', () => {
    const sim = createSimGo();
    const canvasId = 'mixed-context';
    const doc = emptyCanvas(sim, canvasId);
    doc.nodes.push({ id: 'scene', type: 'image' }, { id: 'face', type: 'image' },
      { id: 'story', type: 'text' }, { id: 'plot', type: 'markdown' });
    const table = sim.executeOp('canvas.script.prepare', { canvasId, expectedRevision: 1, script: { title: '站台', rows } }, 'table').result;
    const current = sim.ensureCanvas(canvasId);
    const board = current.nodes.find(node => node.id === table.nodeId);
    board.metadata.storyboard.referenceNodeIds = ['story', 'scene'];
    for (const [fromNodeId, toHandleId] of [['scene', 'storyboard:context'], ['face'], ['plot', 'storyboard:context']]) {
      current.connections.push({ fromNodeId, toNodeId: board.id, toHandleId });
    }
    const args = { canvasId, expectedRevision: 2, nodeId: board.id, rowIds: table.shots.slice(0, 2).map(row => row.rowId), combineVideo: true, video };
    expect(() => sim.executeOp('canvas.script.prepare', { ...args, referenceNodeIds: ['story'] }, 'bad')).toThrow(/图片/);
    const result = sim.executeOp('canvas.script.prepare', args, 'clip').result;
    const saved = sim.ensureCanvas(canvasId);
    const clip = saved.nodes.find(node => node.id === result.shots[0].videoNodeId);
    expect(clip.metadata.prompt).toContain('参考图1 · 参考图2');
    expect(saved.connections.filter(edge => edge.toNodeId === clip.id).map(edge => edge.fromNodeId)).toEqual([board.id, 'scene', 'face']);
  });

  test('拒绝不连续、重复、时长超限的合生，仍能按镜独立生成', () => {
    const sim = createSimGo();
    const canvasId = 'invalid-clip';
    emptyCanvas(sim, canvasId);
    const table = sim.executeOp('canvas.script.prepare', { canvasId, expectedRevision: 1, script: { title: '站台', rows } }, 'table').result;
    const [one, two, three] = table.shots.map(shot => shot.rowId);
    const prepare = (rowIds, cfg) => sim.executeOp('canvas.script.prepare', {
      canvasId, nodeId: table.nodeId, expectedRevision: 2, combineVideo: true, rowIds, video: cfg,
    }, 'invalid');
    for (const ids of [[one], [one, three], [one, one]]) expect(() => prepare(ids, video)).toThrow(/连续/);
    expect(() => prepare([two, three], video)).toThrow(/模型/);
    expect(() => prepare([two, three])).toThrow(/整秒/);
    const independent = sim.executeOp('canvas.script.prepare', {
      canvasId, nodeId: table.nodeId, expectedRevision: 2, video, rowIds: [one, three],
    }, 'independent').result;
    expect(independent.created).toHaveLength(2);
    expect(independent.shots[0].videoNodeId).not.toBe(independent.shots[1].videoNodeId);
  });
});

describe('分镜行时长与真实后端一致', () => {
  test('新建分镜和追加行都要求 1..60 秒', () => {
    const sim = createSimGo();
    const canvasId = 'canvas-duration-prepare';
    emptyCanvas(sim, canvasId);
    sim.beginTurn({ turnId: 'turn-duration-prepare', canvasId, permissionMode: 'canvas' });
    const row = (seconds) => ({
      durationSeconds: seconds,
      plotDescription: '雨夜站台',
      imageGenerationPrompt: '雨夜站台首帧',
      videoMotionPrompt: '镜头缓推',
    });
    expect(() => sim.executeOp('canvas.script.prepare', {
      canvasId,
      expectedRevision: 1,
      script: { title: '长镜头', rows: [row(90)] },
      image: { model: 'seedream-3.0' },
    }, 'duration-prepare-1', 'turn-duration-prepare')).toThrow(/1 至 60 秒/);

    const prepared = sim.executeOp('canvas.script.prepare', {
      canvasId,
      expectedRevision: 1,
      script: { title: '长镜头', rows: [row(5)] },
      image: { model: 'seedream-3.0' },
    }, 'duration-prepare-2', 'turn-duration-prepare').result;
    expect(prepared.created.filter((item) => item.type === 'script').length).toBe(1);

    expect(() => sim.executeOp('canvas.script.rows.append', {
      canvasId,
      nodeId: prepared.nodeId,
      expectedRevision: 2,
      rows: [{ durationSeconds: 0, plotDescription: '零秒占位' }],
    }, 'duration-append-1', 'turn-duration-prepare')).toThrow(/1 至 60 秒/);
  });
});
