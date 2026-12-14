import test from 'node:test';
import assert from 'node:assert/strict';
import { validateToolArguments } from '@earendil-works/pi-ai/utils/validation';
import { consultTool, teamBrief } from './goal-dialogue.mjs';
import { compileOutcomes } from './goal-outcomes.mjs';
import { assignSpecialists } from './goal-contract.mjs';

const outcome = (title, needs) => ({ title, needs, kind: 'text', specialist: '导演', brief: '提出具体拍法', checks: ['可用自然光完成'] });
test('open goals share evidence across independent branches, preserve checks and reject missing or cyclic results', () => {
  const tasks = assignSpecialists(compileOutcomes([outcome('合稿', ['外景', '内景']), outcome('外景'), outcome('内景')], '用现有素材拍成短片'));
  const [survey, result, ext, int] = tasks;
  assert.equal(survey.kind, 'analysis');
  assert.deepEqual(result.dependsOn, [ext.id, int.id]);
  assert.deepEqual(ext.dependsOn, [survey.id]);
  assert.deepEqual(int.dependsOn, [survey.id]);
  assert.deepEqual(ext.acceptance.checks, ['可用自然光完成']);
  assert.throws(() => compileOutcomes([outcome('外景', ['内景'])], ''), /缺少上游/);
  assert.throws(() => compileOutcomes([outcome('外景', ['内景']), outcome('内景', ['外景'])], ''), /循环/);
  assert.throws(() => compileOutcomes([outcome('外景'), outcome('外景')], ''), /重复/);
});

const job = {
  task: { id: 'writer' }, peers: [{ id: 'sound', title: '声音' }],
  inputs: { sound: { text: '铃声' }, old: { text: '第八秒' }, other: { text: '第九秒' } },
  correspondence: [{ id: 'old', from: 'writer', to: 'sound', question: '何时？' }],
};
const tool = consultTool(job, { execute: (_id, spec) => spec });
const ask = questions => tool.execute('call', validateToolArguments(tool, { name: tool.name, arguments: { questions } }));
test('follow-up uses the same logical recipient, prior answer and original work only', () => {
  const q = { peerId: 'sound', question: '有什么依据？' };
  const [task] = ask([q]).tasks;
  assert.deepEqual(task.dependsOn, ['sound', 'old']);
  const turn = { ...job, task: { ...task, requestedByTaskId: 'writer' },
    correspondence: [...job.correspondence, { id: task.id, from: 'writer', to: 'sound', question: q.question }] };
  assert.equal(teamBrief(turn).questionId, task.id);
  assert.equal(teamBrief(turn).agentId, 'sound');
  assert.throws(() => teamBrief({ ...turn, inputs: {} }), /缺少/);
  assert.throws(() => ask([q, q]), /相同/);
  assert.throws(() => ask([{ ...q, specialty: 'sound' }]), /指定同伴/);
  assert.throws(() => ask([{ ...q, peerId: 'stranger' }]));
});

test('conflict resolution depends on two different supplied sources and cannot write to canvas', () => {
  const q = { specialty: 'arbitration', question: '以哪个时间点为准？', sourceIds: ['old', 'other'] };
  const [task] = ask([q]).tasks;
  assert.equal(task.kind, 'analysis');
  assert.deepEqual(task.dependsOn, q.sourceIds);
  assert.equal(task.id, ask([{ ...q, sourceIds: ['other', 'old'] }]).tasks[0].id);
  assert.throws(() => ask([{ ...q, sourceIds: ['old', 'unknown'] }]));
  assert.throws(() => ask([{ ...q, sourceIds: ['old', 'old'] }]));
});

test('temporary specialists get relevant evidence without unrelated conversations', () => {
  const q = { specialty: 'sound', question: '这个时间点合适吗？' };
  assert.deepEqual(ask([{ ...q, sourceIds: ['sound'] }]).tasks[0].dependsOn, ['sound']);
  const single = consultTool({ ...job, inputs: { sound: job.inputs.sound } }, { execute: (_, spec) => spec });
  assert.deepEqual(single.execute('call', { questions: [q] }).tasks[0].dependsOn, ['sound']);
  assert.throws(() => ask([{ peerId: 'sound', question: q.question, sourceIds: ['other'] }]));
});

test('upstream owners only list answers delivered to this author', () => {
  const brief = teamBrief({ ...job, correspondence: [...job.correspondence,
    { id: 'other', from: 'someone', to: 'sound' }, { id: 'pending', from: 'writer', to: 'sound' }] });
  assert.deepEqual(brief.upstreamOwners, [{ peerId: 'sound', answers: ['old'] }]);
});

test('two questions to the same owner share one assignment and retain the history', () => {
  const questions = ['何时响起？', '持续多久？'].map(question => ({ peerId: 'sound', question }));
  const { tasks } = ask(questions);
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0].instruction, '何时响起？\n持续多久？');
  assert.deepEqual(tasks[0].dependsOn, ['sound', 'old']);
  assert.equal(ask([questions[0], { ...questions[1], specialty: 'visual', peerId: undefined }]).tasks.length, 2);
  assert.throws(() => ask([questions[0], { ...questions[1], specialty: 'sound' }]));
});

test('reuse is scoped to a delivered answer and does not discard new questions', () => {
  const duplicate = { peerId: 'sound', question: ' 何时? ' };
  assert.match(ask([duplicate]).content[0].text, /old/);
  const fresh = { peerId: 'sound', question: '在 1.5 秒还是 15 秒？' };
  assert.equal(ask([duplicate, fresh]).tasks[0].instruction, fresh.question);
  const q = { specialty: 'facts', question: '在哪？' };
  const first = consultTool({ task: job.task }, { execute: (_, spec) => spec }).execute('1', { questions: [q] }).tasks[0];
  const resumed = consultTool({ task: job.task, inputs: { [first.id]: { text: '室内' } } }, { execute: (_, spec) => spec });
  const repeat = { ...q, question: '在哪?' };
  assert.ok(resumed.execute('2', { questions: [repeat] }).content[0].text.includes(first.id));
  const next = resumed.execute('3', { questions: [repeat, { ...q, question: '几时？' }] });
  assert.deepEqual(next.tasks.map(t => t.instruction), ['几时？']);
  assert.equal(next.reason, '几时？');
});

test('arbitration merges a pair, reuses its verdict after resume and allows an unrelated dispute', () => {
  const q = { specialty: 'arbitration', question: '确认响铃时间？', sourceIds: ['old', 'other'] };
  const result = ask([q, { ...q, question: '确认地点？', sourceIds: ['other', 'old'] }]);
  assert.equal(result.tasks.length, 1);
  const [verdict] = result.tasks;
  assert.match(verdict.instruction, /响铃时间.*\n确认地点/);
  const resumed = consultTool({ ...job, peers: [...job.peers, verdict], inputs: { ...job.inputs, [verdict.id]: { text: '码头' } } },
    { execute: (_, spec) => spec });
  const reused = resumed.execute('second', { questions: [{ ...q, question: '什么时候响铃？' }] });
  assert.ok(reused.content[0].text.includes(verdict.id));
  assert.throws(() => resumed.execute('chain', { questions: [{ ...q, sourceIds: [verdict.id, 'sound'] }] }));
  assert.equal(resumed.execute('fresh', { questions: [{ ...q, sourceIds: ['sound', 'other'] }] }).tasks.length, 1);
});

test('inherited decisions stay separate from personal replies and require a live draft', () => {
  const shared = { from: 'sound', to: 'director', id: 'decision', answer: '第八秒' };
  const brief = teamBrief({ ...job, correspondence: [...job.correspondence, shared, { ...shared, from: 'removed' }] });
  assert.deepEqual(brief.correspondence, job.correspondence);
  assert.deepEqual(brief.upstreamConsultations, [shared]);
  assert.deepEqual(brief.upstreamOwners, [{ peerId: 'sound', answers: ['old'] }]);
});
