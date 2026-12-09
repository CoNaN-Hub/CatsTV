import assert from 'node:assert/strict';
import test from 'node:test';
import { requestedCharacterRange, requestedSentenceCount, reviewTextDraft, sourceTextChecks } from './goal-text-review.mjs';

test('quoted prose does not override the requested sentence count', () => {
  assert.equal(requestedSentenceCount('保留原稿里的「全文一句话」，输出三句说明。'), 3);
  assert.equal(requestedSentenceCount('每张卡正好十二句，正文 250 到 400 字。'), 12);
});

test('a shared character range can be read without treating aggregate or ambiguous ranges as a per-card rule', () => {
  assert.deepEqual(requestedCharacterRange('各写 ２５０ 字至 ４００ 字。'), { min: 250, max: 400 });
  assert.equal(requestedCharacterRange('两张卡加起来 250 到 400 字。'), undefined);
  assert.equal(requestedCharacterRange('分别写 250 到 400 字和 100 到 150 字。'), undefined);
  assert.equal(requestedCharacterRange('示例「各写 250 到 400 字」只用于排版。'), undefined);
});

test('long drafts use a source excerpt without preventing deterministic checks on the full draft', async () => {
  const first = '雨'.repeat(180) + '。';
  const output = first + '灯'.repeat(180) + '。';
  const checklist = [{ id: 'sentence-count', required: true, sentenceCount: 2, instruction: '完整正文恰好 2 句。' }];
  const ask = async () => JSON.stringify({ checks: [{ id: 'sentence-count', status: 'pass', evidence: first }] });
  assert.equal((await reviewTextDraft({ output, facts: [], checklist, ask, feedbackLimit: 1000 })).approved, true);
  assert.equal((await reviewTextDraft({ output: output + '店门开了。', facts: [], checklist, ask, feedbackLimit: 1000 })).approved, false);
});

test('long exact excerpts from an artifact verdict are verified before shortening the recorded feedback', async () => {
  const output = '# 巷口场景走位\n\n' + '积水在角色脚前，屋檐在角色上方。\n'.repeat(26).trim();
  const checklist = [{ id: 'artifact-only', required: true, instruction: '仅交付卡片正文' }];
  const verdict = evidence => reviewTextDraft({ checklist, output, facts: [], feedbackLimit: 1000, ask: async () =>
    JSON.stringify({ checks: [{ id: 'artifact-only', status: 'pass', evidence }] }) });
  const reviewed = await verdict(output);
  assert.equal(reviewed.approved, true);
  assert.ok(reviewed.feedback.length <= 340);
  assert.equal((await verdict(output + '\n不存在的补充')).approved, false);
});

test('media review can cite a numbered verbatim line without copying its punctuation', async () => {
  const output = '{\n  "图片": "黄昏的港灯在水面投下倒影。",\n  "配音": "港灯亮了。"\n}';
  const checklist = [{ id: 'requirements', required: true, instruction: '按原素材核对三项' }];
  const review = (evidenceLine, useLineCitations = true) => reviewTextDraft({ output, checklist, facts: [], feedbackLimit: 1000,
    useLineCitations, ask: async prompt => {
      if (useLineCitations) assert.match(prompt, /1[^\n]+港灯在水面投下倒影/u);
      return JSON.stringify({ checks: [{ id: 'requirements', status: 'pass', evidenceLine }] });
    } });
  const checked = await review(1);
  assert.equal(checked.approved, true);
  assert.match(checked.feedback, /"图片": "黄昏的港灯在水面投下倒影。",/u);
  assert.equal((await review(99)).approved, false);
  assert.equal((await review(1, false)).approved, false);
});

test('a paragraph length limit is not enforced on the entire draft', () => {
  const partial = sourceTextChecks('第一段最多30字，第二段展开原因。写进原卡。');
  assert.equal(partial.limit, undefined);
  assert.ok(!partial.checks.some(({ id }) => id === 'source-length'));
  assert.equal(sourceTextChecks('写两段。全文最多30字。').limit, 30);
});

test('a cited issue is retained without restarting the author while another required check is unverified', async () => {
  const output = '六点开门。';
  const checklist = [
    { id: 'time', instruction: '省略时间', required: true },
    { id: 'tone', instruction: '语气亲切', required: true },
  ];
  const attempts = [];
  const verdict = await reviewTextDraft({ output, checklist, facts: [], feedbackLimit: 1000, ask: async (_prompt, pending) => {
    attempts.push(pending.map(({ id }) => id));
    return JSON.stringify({ checks: pending.some(({ id }) => id === 'time')
      ? [{ id: 'time', status: 'fail', evidence: output, reason: '正文仍有时间。' }] : [] });
  } });
  assert.deepEqual(attempts, [['time', 'tone'], ['tone'], ['tone']]);
  assert.equal(verdict.approved, false);
  assert.equal(verdict.pause, true);
  assert.equal(verdict.verification, 'unchecked');
  assert.match(verdict.reasons[0], /正文仍有时间/u);
});
