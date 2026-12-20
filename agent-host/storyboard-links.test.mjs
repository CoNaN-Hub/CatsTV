import assert from 'node:assert/strict';
import test from 'node:test';
import { storyboardReminder } from './storyboard-links.mjs';
import { buildStudioDigest } from './studio-digest.mjs';

const row = { id: 'one', assetBindings: [{ nodeId: 'guest', role: 'character' }], imageNodeId: 'frame', videoNodeId: 'clip' };
const canvas = {
  revision: 5,
  nodes: [
    { id: 'board', type: 'script', metadata: { storyboard: { rows: [row], referenceNodeIds: ['cafe'] } } },
    ...['guest','cafe','cup','frame'].map(id => ({ id, type: 'image', title: id })),
    { id: 'clip', type: 'video' },
  ],
  connections: [{ fromNodeId: 'cup', toNodeId: 'board', toHandleId: 'row:one' }],
};

test('a board input is visible in the shot context and is never offered as a missing output', () => {
  const { text: digest } = buildStudioDigest(canvas);
  const shot = digest.split('\n').find(line => line.includes('行id=one'));
  for (const id of ['guest','cafe','cup']) assert.ok(shot.includes(id));
  assert.doesNotMatch(digest, /不在分镜行里的媒体节点/);
  const turn = { createdNodeIds: ['guest','cafe','cup','clip'], updatedNodeIds: ['board'] };
  const hint = storyboardReminder(canvas, turn, true);
  assert.match(hint, /frame → clip/);
  assert.doesNotMatch(hint, /guest|cafe|cup/);
  const linked = { ...canvas, connections: [...canvas.connections, { fromNodeId: 'frame', toNodeId: 'clip' }] };
  assert.equal(storyboardReminder(linked, turn, true), undefined);
  const newFrame = { ...turn, createdNodeIds: ['frame'] };
  assert.match(storyboardReminder(linked, newFrame, true), /guest → frame/);
  const refs = ['guest','cafe','cup'].map(fromNodeId => ({ fromNodeId, toNodeId: 'frame' }));
  assert.equal(storyboardReminder({ ...linked, connections: [...linked.connections, ...refs] }, newFrame, true), undefined);
});

test('a Super Agent turn never links independent work to an unrelated old board', () => {
  const extra = { ...canvas, nodes: [...canvas.nodes, { id: 'new-image', type: 'image' }] };
  const turn = { createdNodeIds: ['new-image'] };
  assert.equal(storyboardReminder(extra, turn, true), undefined);
  assert.match(storyboardReminder(extra, { ...turn, updatedNodeIds: ['board'] }, true), /new-image/);
});
