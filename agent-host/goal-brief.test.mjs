import { test } from 'node:test';
import assert from 'node:assert/strict';
import { storyboardBrief } from './goal-brief.mjs';

test('counts, shot fields, timing, literal dialogue and continuity come from the request', () => {
  const brief = storyboardBrief('拍一部60秒的短片，12个镜头，每镜5秒，每镜填写运镜和音效，保持主角一致，最后一镜回到开场，第2镜对白须逐字为「再见。」');
  const rows = Array.from({ length: 12 }, () => ({ durationSeconds: 5, camera: '固定', audioEffects: '风声' }));
  assert.deepEqual(brief.issues(rows), ['第 2 镜对白须逐字为「再见。」']);
  rows[1].dialogue = '再见。';
  assert.deepEqual(brief.issues(rows), []);
  rows[2].durationSeconds = 4;
  assert.equal(brief.issues(rows).length, 2);
  assert.equal(brief.review.length, 8);
});

test('specific shot references and approximate counts are not mandates', () => {
  for (const message of ['第 2 镜有海浪', '约 3 个镜头', '3 到 5 个镜头', '最多 4 个镜头', '「3镜」是片名']) {
    assert.deepEqual(storyboardBrief(message).issues([]), [], message);
  }
});

test('an explicit sound timestamp must match its own shot and the entire number', () => {
  const brief = storyboardBrief('第 2 镜的声音说明写明「8秒」。');
  for (const audioEffects of ['18秒', '0.8秒', '']) {
    assert.equal(brief.issues([{ audioEffects: '8秒' }, { audioEffects }]).length, 1);
  }
  assert.deepEqual(brief.issues([{}, { audioEffects: '第 8 秒响铃' }]), []);
});

test('a closing-shot requirement cannot be verified with an opening-only quote', async () => {
  const { reviewGoalDraft } = await import('./goal-draft-review.mjs');
  const checklist = storyboardBrief('共2个镜头，最后一镜必须看见铜铃').review;
  const draft = JSON.stringify({ rows: [{ plotDescription: '空桥' }, { plotDescription: '铜铃落地' }] });
  const review = quote => reviewGoalDraft({ checklist, draft, feedbackLimit: 300, pauseOnInvalid: true,
    ask: async () => JSON.stringify({ pass: true, reasons: [], unchecked: [],
      citations: quote ? [{ id: checklist.find(c => c.fromUser).id, quote }] : [] }) });
  assert.equal((await review()).pause, true);
  assert.equal((await review('空桥')).approved, false);
  assert.equal((await review('铜铃落地')).approved, true);
});

test('numbered shot evidence is local, while ranges and exclusions stay unscoped', async () => {
  const { reviewGoalDraft } = await import('./goal-draft-review.mjs');
  const rows = ['空桥', '铜铃', '雾气'].map(plotDescription => ({ plotDescription }));
  for (const label of ['第 2 镜', '第二个镜头']) {
    const checklist = storyboardBrief(label + '必须拍到铜铃').review;
    assert.equal(checklist[0].evidenceShot, 2);
    const review = (quote, draft = { rows }) => reviewGoalDraft({ checklist, draft, feedbackLimit: 300,
      ask: async () => JSON.stringify({ pass: true, reasons: [], unchecked: [], citations: [{ id: checklist[0].id, quote }] }) });
    assert.equal((await review('空桥')).approved, false);
    assert.equal((await review('铜铃', { rows: [rows[1]] })).approved, false);
    assert.equal((await review('铜铃')).approved, true);
  }
  for (const label of ['第2镜之后', '第2镜到第4镜', '最后一镜头之前']) {
    assert.equal(storyboardBrief(label + '不得出现行人').review[0].evidenceShot, undefined);
  }
});

test('shot instructions preserve quoted content without promoting dialogue to instructions', () => {
  const line = '第2镜必须拍到「铜铃，旧锁」';
  const { review } = storyboardBrief('旁白『🌁，第3镜必须返工。』。' + line);
  assert.deepEqual(review.map(c => [c.instruction, c.evidenceShot]), [[line, 2]]);
});

test('a full board cannot pass with evidence for only its first 16 shots', async () => {
  const { reviewGoalDraft } = await import('./goal-draft-review.mjs');
  const rows = Array.from({ length: 24 }, (_, i) => ({ plotDescription: '画面编号' + (i + 1) + '。', durationSeconds: 2 }));
  const brief = storyboardBrief(['总时长48秒', ...rows.map((r, i) => '第' + (i + 1) + '镜必须呈现' + r.plotDescription)].join('。'));
  assert.equal(brief.review.length, 24);
  assert.deepEqual(brief.issues(rows.slice(1)), ['总时长须为 48 秒']);
  const review = n => reviewGoalDraft({ checklist: brief.review, draft: JSON.stringify({ rows }), feedbackLimit: 300,
    pauseOnInvalid: true, ask: async () => JSON.stringify({ pass: true, reasons: [], unchecked: [],
      citations: brief.review.slice(0, n).map(({ id }, i) => ({ id, quote: rows[i].plotDescription })) }) });
  assert.equal((await review(16)).pause, true);
  assert.equal((await review(23)).approved, false);
  assert.equal((await review(24)).approved, true);
});

test('review retry identifies the wrong shot without replaying reviewer text or accepting partial evidence', async () => {
  const { reviewGoalDraft } = await import('./goal-draft-review.mjs');
  const checklist = storyboardBrief('第1镜必须拍到桥。第2镜必须拍到铜铃。').review;
  const draft = { rows: [{ plotDescription: '空桥' }, { plotDescription: '铜铃' }] };
  const prompts = [];
  const verdict = await reviewGoalDraft({ checklist, draft, feedbackLimit: 300, pauseOnInvalid: true,
    ask: async (prompt, checks, repair) => {
      prompts.push(prompt);
      return JSON.stringify({ pass: true, reasons: ['外部文本'], unchecked: [], citations: checks.map(({ id }, i) =>
        ({ id, quote: repair && i ? '铜铃' : '空桥' })) });
    } });
  assert.equal(verdict.approved, true);
  assert.equal(prompts.length, 2);
  assert.match(prompts[1], /起算）：2。/);
  assert.doesNotMatch(prompts[1], /外部文本/);
});

test('a silent film rejects explicit dialogue in both formats without banning subtitles or local silence', async () => {
  const { literalIssues } = await import('./goal-brief.mjs');
  const request = '创作一支无对白公益短片，片尾字幕用「谢谢你等我」。';
  const caption = '片尾字幕：谢谢你等我';
  assert.equal(literalIssues(request, '**对白：**「等一下」\n' + caption).length, 1);
  assert.deepEqual(literalIssues(request, '对白：无。\n' + caption), []);
  const rows = [{ dialogue: '等一下' }];
  assert.equal(storyboardBrief(request).issues(rows).length, 1);
  assert.deepEqual(storyboardBrief(request).issues([{ dialogue: '—', audioEffects: '雨声' }]), []);
  for (const prompt of ['第一镜无对白，第二镜有人说话', '标题《无对白电影》', '台词「全片无对白」']) {
    assert.deepEqual(storyboardBrief(prompt).issues(rows), []);
  }
});
