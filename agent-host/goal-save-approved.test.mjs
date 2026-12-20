import test from 'node:test';
import assert from 'node:assert/strict';
import { versionedDraft, priorGoalDraft, reviseTiming, rowChanges, saveApproved, finalDeliveryIssue, timingIssue } from './goal-save-approved.mjs';
import { parseScriptGoalDraft } from './goal-delivery.mjs';

test('rework patches just the changed row field and preserves media bindings', () => {
  const row = { plotDescription: 'fog', durationSeconds: 5 };
  const rows = [{ ...row, id: 'a' }, { ...row, id: 'b', audioEffects: 'bell', imageNodeId: 'asset' }];
  const node = { metadata: { storyboard: { rows } } };
  const task = { output: JSON.stringify({ rows: [row, { ...row, soundCues: 'chime' }] }) };
  assert.deepEqual(rowChanges(task, node), [{ rowId: 'b', audioEffects: 'chime' }]);
  assert.throws(() => parseScriptGoalDraft(JSON.stringify({ rows: [{ ...row, soundCues: 'a', audioEffects: 'b' }] })));
});

test('approved revisions stop before overwriting a manual edit', async () => {
  const task = { id: 'draft', status: 'completed', version: 2, deliveryKind: 'text', output: 'new',
    deliveryRef: { nodeId: 'n', revision: 1, kind: 'text' }, reviewHistory: [{ approved: true, version: 2 }] };
  const active = { turnId: 'revision', agentMode: 'super', goalTeam: { status: 'completed', tasks: [task], sourceTurnId: 'source' } };
  const saving = saveApproved({ entry: { turn: active, generation: {} }, authorization: async () => {},
    state: async () => ({ active, turns: [{ turnId: 'source', goalTeam: { tasks: [{ ...task, version: 1, output: 'old', reviewHistory: [{ approved: true, version: 1 }] }] } }] }),
    readCanvas: async () => ({ revision: 3, nodes: [{ id: 'n', type: 'text', metadata: { content: 'manual' } }] }), tools: [] });
  await assert.rejects(saving, /原节点已被修改/);
});

test('a timing edit updates related criteria without rewriting history or independent tasks', () => {
  const tasks = [
    { id: 'a', instruction: '全片第 12 秒开灯', output: '12秒开灯', acceptance: { checks: [{ instruction: '12秒开灯' }] } },
    { id: 'b', dependsOn: ['a'], instruction: '每镜5秒，第12秒开灯' },
    { id: 'c', instruction: '第12秒开场' },
  ];
  const changed = reviseTiming(tasks, ['a'], '开灯改为全片第 14 秒');
  assert.equal(changed[0].acceptance.checks[0].instruction, '14秒开灯');
  assert.equal(changed[0].output, '12秒开灯');
  assert.equal(tasks[0].acceptance.checks[0].instruction, '12秒开灯');
  assert.equal(changed[1].instruction, '每镜5秒，第14秒开灯');
  assert.equal(changed[2], tasks[2]);
  assert.equal(reviseTiming(tasks, ['a'], '开灯改为第14秒，15秒关灯'), tasks);
});

test('final verification checks current content and upstream versions even when every receipt exists', async () => {
  const tasks = ['a', 'b'].map(id => ({ id, deliveryKind: 'text', version: 2, output: id, status: 'completed',
    deliveryRef: { kind: 'text', nodeId: id, revision: 2 }, reviewHistory: [{ version: 2, approved: true }] }));
  const active = { agentMode: 'super', userText: '保存到画布，绑定已审核稿次', goalTeam: { status: 'completed', tasks } };
  const nodes = tasks.map(({ id }) => ({ type: 'text', id, metadata: { content: id } }));
  const check = () => finalDeliveryIssue(active, async () => ({ nodes }));
  tasks[1].dependsOn = ['a'];
  tasks[1].dependencyVersions = { a: 1 };
  assert.match(await check(), /「b」/);
  tasks[1].dependencyVersions.a = 2;
  assert.equal(await check(), undefined);
  nodes[0].metadata.content = '用户修改';
  assert.match(await check(), /「a」/);
  assert.equal(nodes[0].metadata.content, '用户修改');
  nodes.shift();
  assert.match(await check(), /「a」/);
  assert.match(await finalDeliveryIssue(active, async () => null), /无法核对/);
});

test('sound check only applies to a single explicit instant and the dependent shot', () => {
  const active = { agentMode: 'super', goalRevision: { taskIds: ['sound'] },
    userText: '沿用原节点，把汽笛改为第12秒，更新第 1 镜音效' };
  const task = { id: 'shot', deliveryKind: 'script', dependsOn: ['sound'] };
  const draft = audioEffects => JSON.stringify({ rows: [{ plotDescription: '船', durationSeconds: 15, audioEffects }] });
  assert.match(timingIssue(active, task, draft('112秒')), /audioEffects/);
  assert.equal(timingIssue(active, task, draft('第12 秒响')), undefined);
  assert.equal(timingIssue(active, { ...task, dependsOn: [] }, draft('第9秒')), undefined);
  active.userText += '，第 13 秒结束';
  assert.equal(timingIssue(active, task, draft('第9秒')), undefined);
});

test('failed revision keeps the original bound draft available for review and safe writeback', () => {
  const ref = { nodeId: 'sound', revision: 1 };
  const draft = { id: 'cue', version: 1, status: 'completed', output: '第8秒', deliveryKind: 'text', deliveryRef: ref,
    reviewHistory: [{ approved: true, version: 1 }] };
  const unbound = { ...draft, version: 2, output: '第9秒', reviewHistory: [{ approved: true, version: 2 }] };
  const turns = [{ turnId: 'a', goalTeam: { tasks: [draft] } },
    { turnId: 'b', goalTeam: { sourceTurnId: 'a', tasks: [unbound] } }];
  const retry = { ...unbound, version: 3 };
  assert.equal(priorGoalDraft(turns, 'b', retry, ref), draft);
  assert.equal(priorGoalDraft(turns, 'b', retry, { ...ref, nodeId: 'other' }), undefined);
  turns[0].undone = true;
  assert.equal(priorGoalDraft(turns, 'b', retry, ref), undefined);
});

test('a selected media preference cannot disable a written manuscript review or turn it into media production',()=>{
  const check=userText=>versionedDraft({agentMode:'super',userText,nativeMedia:{image:{model:'local-x::image'}}});
  assert.equal(check('独立审核，保存到画布，绑定审核版本，不要捏造情节。'), true);
  assert.equal(check('不要保存到画布，绑定审核版本。'),false);
  assert.equal(check('讨论「保存到画布，绑定审核版本」。'),false);
  assert.equal(check('先给我看，等确认后保存到画布并绑定审核版本。'),false);
  assert.equal(check('写完立即生成视频，保存到画布并绑定审核版本。'),false);
});

test('a requested internal quality check can precede saving, but must never stand in for a human decision',()=>{
  const check = userText=>versionedDraft({agentMode:'super',userText});
  assert.equal(check('请派工和独立质检，审核通过后保存到当前画布，并绑定已审核稿次。'),true);
  assert.equal(check('先让美术独立质检，等客户审核通过后保存到画布并绑定稿次。'),false);
  assert.equal(check('请先内部审核，质检通过后等我确认再保存到画布并绑定审核版本。'),false);
  assert.equal(check('等我看完后写回画布并关联稿次。'),false);
});
