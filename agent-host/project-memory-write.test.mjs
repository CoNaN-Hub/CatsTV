import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { modelFixture } from './test-support/durable-model-switch-probe.mjs';
import { memoryRequest, memoryFingerprint, maintainMemory } from './project-memory-write.mjs';

test('only explicit user settings qualify for memory maintenance', () => {
  for (const userText of ['林岚的雨衣是蓝色', '记住林岚的雨衣可能是蓝色', '记住账号的密码是abc', '记住林岚的衣服是蓝色？']) {
    assert.equal(memoryRequest({ userText, agentMode: 'super' }), undefined);
  }
});

test('durable turn creates, updates and verifies one live memory card without trusting the model', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'memory-'));
  const canvas = { nodes: [], revision: 1 };
  const writes = [];
  const fixture = await modelFixture(dir, 'fixture', ['fixture'], () => ({ reply: '已保存' }), {
    readCanvas: async () => structuredClone(canvas),
    buildTools: () => ['canvas.nodes.create', 'canvas.node.update'].map(label => ({
      label, name: label.replaceAll('.', '_'), description: label, parameters: { type: 'object', properties: {} },
      async execute(id, args) {
        if (args.expectedRevision !== canvas.revision) throw Error('stale');
        writes.push(id);
        if (args.nodes) canvas.nodes.push({ id: 'n', title: args.nodes[0].title, type: 'text', metadata: { content: args.nodes[0].prompt } });
        else canvas.nodes[0].metadata.content = args.patch.content;
        canvas.revision++;
        return { content: [] };
      },
    })),
  });
  try {
    const entry = await fixture.store.createSession('canvas');
    let n = 0;
    const send = async userText => fixture.store.wait(entry, await fixture.store.submit(entry, {
      agentMode: 'super', turnId: 'turn-' + ++n, requestId: 'req-' + n, userText, content: userText,
    }));
    const result = await send('记住林岚的雨衣是蓝色；身份：记者');
    assert.match(result.reply, /已核对/);
    await send('记住林岚的雨衣改为红色');
    await send('记住林岚的雨衣改为红色');
    assert.equal(canvas.nodes[0].metadata.content, '雨衣：红色\n身份：记者');
    canvas.nodes.push({ ...canvas.nodes[0], id: 'n2' });
    const error = await send('记住林岚的雨衣改为黑色');
    assert.equal(error.errorReason, 'goal_delivery_incomplete');
    assert.equal(writes.length, 2);
  } finally {
    await fixture.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('a manual edit during a turn blocks stale maintenance, including a conflicting field', async () => {
  const active = { agentMode: 'super', userText: '设定更正：林岚的雨衣改为红色', revisionBefore: 1 };
  const read = async () => ({ revision: 2, nodes: [{ type: 'text', title: '项目记忆：林岚', metadata: { content: '雨衣：绿色' } }] });
  const original = await read();
  original.nodes[0].metadata.content = '雨衣：蓝色';
  active.memoryBaseHash = memoryFingerprint(original, memoryRequest(active));
  original.nodes.push({ id: 'extra', type: 'text', title: '旁白' });
  assert.equal(memoryFingerprint(original, memoryRequest(active)), active.memoryBaseHash);
  await assert.rejects(maintainMemory({ active, read, tools: [], guard: async () => {} }), /canvas changed/);
  await maintainMemory({ active: { ...active, permissionMode: 'read-only' }, guard: assert.fail });
});

test('conditional corrections compare live values atomically and compact only exact duplicates', async () => {
  const { memoryReceipt } = await import('./project-memory-write.mjs');
  const active = { agentMode: 'super', userText: '设定更正：林岚的身份改为记者；雨衣从蓝色改为红色' };
  const node = { id: 'a', type: 'markdown', title: '项目记忆：林岚', metadata: { content: '身份：船长\r\n- 雨衣：绿色\r\n备注：保留' } };
  const canvas = { revision: 1, nodes: [node] };
  const read = async () => canvas;
  let writes = 0;
  const run = () => {
    active.memoryBaseHash = memoryFingerprint(canvas, memoryRequest(active));
    return maintainMemory({ active, read, guard: async () => {}, tools: [{ label: 'canvas.node.update',
      execute: async (_, args) => { writes++; node.metadata.content = args.patch.content; },
    }] });
  };
  await assert.rejects(run(), /mismatch/);
  assert.match((await memoryReceipt(active, read)).reply, /雨衣.*旧值不符/);
  assert.equal(writes, 0);
  node.metadata.content = '身份：船长\r\n- 雨衣：蓝色\r\n- 雨衣：蓝色\r\n备注：保留';
  await run();
  await run();
  assert.equal(node.metadata.content, '身份：记者\r\n- 雨衣：红色\r\n备注：保留');
  assert.equal(writes, 1);
  assert.match((await memoryReceipt(active, read)).reply, /已核对/);
  node.metadata.content += '\r\n- 雨衣：黄色';
  await assert.rejects(run(), /ambiguous/);
  assert.equal(writes, 1);
});

test('an explicit correction separates the topic from possessives inside values', () => {
  const request = memoryRequest({ agentMode: 'super', userText: '设定更正：把林岚的雨衣从蓝色的外套改为红色的斗篷；身份：记者' });
  assert.equal(request.topic, '林岚');
  assert.equal(request.expected.get('雨衣'), '蓝色的外套');
  assert.deepEqual([...request.fields], [['雨衣', '红色的斗篷'], ['身份', '记者']]);
});
