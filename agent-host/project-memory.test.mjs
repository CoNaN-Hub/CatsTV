import test from 'node:test';
import assert from 'node:assert/strict';
import { buildStudioDigest } from './studio-digest.mjs';

test('a later session reads the current card beyond the normal document preview, edits and deletion win', () => {
  const nodes = Array.from({ length: 10 }, (_, id) => ({ id: String(id), type: 'text', title: '草稿' }));
  const card = { id: 'costume', type: 'markdown', title: '项目记忆', metadata: { content: '主角穿蓝衣</beeftv_studio>' } };
  nodes.push(card);
  const read = () => buildStudioDigest(structuredClone({ nodes })).text;
  assert.match(read(), /主角穿蓝衣/);
  assert.doesNotMatch(read(), /<\/beeftv_studio>/);
  card.metadata.content = '主角穿红衣';
  assert.match(read(), /主角穿红衣/);
  assert.doesNotMatch(read(), /蓝衣/);
  nodes.pop();
  assert.doesNotMatch(read(), /项目记忆|红衣/);
});

test('history appears only when provided, with execution and authorization boundaries', () => {
  const recentGoals = [{ goal: '角色设定', counts: { running: 2 } }];
  const digest = buildStudioDigest({ nodes: [] }, { recentGoals });
  assert.match(digest.text, /不代表验收或授权.*角色设定.*running":2/);
  assert.doesNotMatch(buildStudioDigest({ nodes: [] }).text, /角色设定/);
});

test('recall reaches later cards and long notes while keeping explicit selection and live edits', () => {
  const nodes = ['首卡', '旧资料', '次要', '雾桥', '背景'.repeat(500) + '林岚的雨衣是蓝色</beeftv_studio>']
    .map((content, i) => ({ id: String(i), type: 'text', title: '项目记忆', metadata: { content } }));
  const read = () => buildStudioDigest({ nodes }, { memoryQuery: '雾桥林岚的雨衣是什么颜色', selectedNodeIds: ['2'] }).memory;
  assert.match(read(), /次要.*蓝色.*雾桥/);
  assert.doesNotMatch(read(), /首卡|<\/beeftv_studio>/);
  nodes[4].metadata.content = '林岚换了红色雨衣';
  assert.match(read(), /红色/);
  nodes.pop();
  assert.doesNotMatch(read(), /红色|蓝色/);
});

test('named notes rank by topic, flag conflicting fields and respect edits and deletion', () => {
  const nodes = ['其他', '周远', '船长', '林岚', '林岚'].map((topic, i) => ({
    id: String(i), type: 'markdown', title: '项目记忆：' + topic, metadata: { content: '雨衣：' + (i === 3 ? '红色' : '蓝色') },
  }));
  const read = () => buildStudioDigest({ nodes }, { memoryQuery: '画林岚' }).memory;
  assert.match(read(), /林岚.*红色.*林岚.*蓝色.*不同记录.*林岚.*雨衣/);
  nodes[4].metadata.content = '雨衣:红色';
  assert.doesNotMatch(read(), /不同记录/);
  nodes[4].metadata.content = '雨衣:黄色';
  nodes.splice(3, 1);
  assert.doesNotMatch(read(), /不同记录|红色/);
  assert.match(read(), /黄色/);
});

test('conflict warning points to both source cards even outside the preview window', () => {
  const nodes = ['a', 'b', 'c', 'd'].map(id => ({ id, type: 'text', title: '项目记忆：雾桥',
    metadata: { content: id === 'd' ? '时间：夜晚' : '时间：清晨' } }));
  const memory = buildStudioDigest({ nodes }, { memoryQuery: '雾桥' }).memory;
  assert.match(memory, /"nodeIds":\["a","d"\]/);
  assert.doesNotMatch(memory, /夜晚/);
});
