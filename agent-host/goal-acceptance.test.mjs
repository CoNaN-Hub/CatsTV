import test from 'node:test';
import assert from 'node:assert/strict';
import { reviewTextDraft } from './goal-text-review.mjs';
import { projectAcceptance } from './goal-acceptance.mjs';

test('truthful review may pass while the image fails, and old findings never certify a replacement', async () => {
  const raw = { id: 'third', nodeId: 'original', resourceId: 'blue' };
  const output = '第三镜实际为蓝衣，要求红衣。';
  const review = await reviewTextDraft({ checklist: [{ id: 'qa', required: true }], facts: [], output, feedbackLimit: 200,
    useLineCitations: true, mediaReview: true, receipts: [raw], ask: async () => JSON.stringify({
      checks: [{ id: 'qa', status: 'pass', evidenceLine: 1 }],
      mediaFindings: [{ taskId: raw.id, status: 'fail', evidenceLine: 1 }],
    }) });
  assert.equal(review.approved, true);
  const media = { id: raw.id, kind: 'image', status: 'completed', output: raw };
  const report = { kind: 'analysis', status: 'completed', dependsOn: [raw.id], output: { review } };
  const result = () => projectAcceptance([media, report])[0].status;
  assert.equal(result(), 'fail');
  assert.deepEqual(projectAcceptance([report]), []);
  assert.equal(projectAcceptance([media])[0].status, 'unchecked');
  review.mediaFindings[0].status = 'pass';
  assert.equal(result(), 'pass');
  media.output = { ...raw, resourceId: 'replacement' };
  assert.equal(result(), 'unchecked');
});

test('a failed or stale gate cannot certify an old passing verdict', () => {
  const media = { id: 'a', kind: 'image', status: 'completed', output: { nodeId: 'n', resourceId: 'r' } };
  const finding = { taskId: 'a', ...media.output, status: 'pass', evidence: '红衣' };
  const audit = { kind: 'analysis', qualityGate: 'repair', status: 'failed', dependsOn: ['a'],
    output: { review: { approved: true, mediaFindings: [finding] } } };
  assert.equal(projectAcceptance([media, audit])[0].status, 'unchecked');
  finding.status = 'fail';
  assert.equal(projectAcceptance([media, audit])[0].status, 'fail');
});

test('a rejected joint review isolates the cited conflict and missing evidence never counts as approval', () => {
  const gate = { id: 'joint', qualityGate: 'joint-review', status: 'failed', dependsOn: ['intro', 'ending'],
    output: { findings: [{ id: 'intro', status: 'pass' }, { id: 'ending', status: 'fail', reason: '围巾颜色冲突' }] } };
  assert.deepEqual(projectAcceptance([gate]), [{ id: 'ending', status: 'fail', evidence: '围巾颜色冲突' }]);
  assert.deepEqual(projectAcceptance([{ ...gate, output: undefined }]).map(t => t.status), ['unchecked', 'unchecked']);
});
