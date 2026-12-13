import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAssistantMessageEventStream, getCurrentTools } from '@earendil-works/pi-ai';
import { modelFixture } from './test-support/durable-model-switch-probe.mjs';
import { createGoalSummaryWorker } from './goal-project-summary.mjs';
import { runGoalProjectTask } from './goal-project-worker.mjs';
import { GOAL_SPECIALIST_TOOL_STEPS } from './goal-specialist.mjs';
import { createTurnBudget } from './request-budget.mjs';

function runTaskWithReplies(task, reply, extra = {}, options = {}) {
  const model = options.model ?? { id: 'fixture', api: 'openai-completions' };
  const calls = [];
  const models = { streamSimple(current, context) {
    const user = context.messages.find(item => item.role === 'user');
    const brief = JSON.parse(typeof user.content === 'string' ? user.content : user.content[0].text);
    calls.push(brief);
    const replyValue = reply(brief, calls.length, getCurrentTools(context.messages), context.messages);
    const { body, toolCalls, errorMessage, stopReason = toolCalls ? 'toolUse' : 'stop' } = typeof replyValue === 'string' ? { body: replyValue } : replyValue;
    const stream = createAssistantMessageEventStream();
    const message = { role: 'assistant', api: current.api, provider: 'fixture', model: current.id,
      stopReason, content: toolCalls || [{ type: 'text', text: body }], timestamp: Date.now(), errorMessage };
    stream.push(stopReason === 'error' ? { type: 'error', reason: stopReason, error: message } : { type: 'done', reason: stopReason, message });
    return stream;
  } };
  const outcome = runGoalProjectTask({ task, runId: 'run-1', inputs: [], ...extra }, { models, author: model, reviewer: model, ...options });
  return { calls, outcome };
}

const grantText = (brief, evidence = brief.deliverable.draft) => JSON.stringify({ checks: brief.acceptance.map(({ id }) => ({ id, status: 'pass', evidence })) });
const grantScript = JSON.stringify({ pass: true, reasons: [], unchecked: [] });

test('two truncated Gemini text responses restart only the current model step and still require review', async () => {
  const saved = [];
  const draft = '她为了向守了三十年书店的老板道谢，赶在闭店前来还书。';
  const { calls, outcome } = runTaskWithReplies(
    { kind: 'text', title: '人物动机', instruction: '写归还书籍的原因' },
    (brief, attempt) => {
      if (attempt <= 2) return { body: '还没写完的半句', stopReason: 'error', errorMessage: 'Incomplete JSON segment at the end' };
      if (brief.deliverable.phase === 'review') return grantText(brief);
      return draft;
    }, {}, { model: { id: 'gemini-3.5-flash-lite', api: 'google-generative-ai' }, save: async checkpoint => saved.push(checkpoint) });
  const result = await outcome;
  assert.equal(result.text, draft);
  assert.equal(result.review.approved, true);
  assert.deepEqual(calls.map(brief => brief.deliverable.phase), ['work', 'work', 'work', 'review']);
  assert.deepEqual(calls[0], calls[1]);
  assert.deepEqual(calls[0], calls[2]);
  assert.deepEqual(saved, [{ version: 1, text: draft }]);
});

test('three consecutive incomplete Gemini streams stop without submitting the partial draft', async () => {
  const { calls, outcome } = runTaskWithReplies(
    { kind: 'text', title: '人物动机', instruction: '写归还书籍的原因' },
    () => ({ body: '还没写完的半句', stopReason: 'error', errorMessage: 'Incomplete JSON segment at the end' }),
    {}, { model: { id: 'gemini-3.5-flash-lite', api: 'google-generative-ai' }, save: async () => assert.fail('partial draft saved') });
  await assert.rejects(outcome, { goalFeedback: 'Gemini 的文字响应中途截断，当前稿件未验收' });
  assert.equal(calls.length, 3);
});

test('an unfinished Gemini response with a tool call is not replayed as a text draft', async () => {
  const { calls, outcome } = runTaskWithReplies(
    { kind: 'text', title: '人物动机', instruction: '写归还书籍的原因' },
    () => ({ toolCalls: [{ type: 'toolCall', name: 'canvas_get', id: 'read', arguments: {} }],
      stopReason: 'error', errorMessage: 'Incomplete JSON segment at the end' }),
    {}, { model: { id: 'gemini-3.5-flash-lite', api: 'google-generative-ai' } });
  await assert.rejects(outcome);
  assert.equal(calls.length, 1);
});

test('paid goal media parks after its prompt and only accepts the original product receipt on resume', async () => {
  const media = { kind: 'audio', title: '台词', targetNodeId: 'original', mediaMode: 'confirm', instruction: '朗读“先喝杯热茶。”' };
  const lease = { goalId: 'goal', taskId: 'voice', revision: 1, token: 'preparation' };
  const checkpoints = [];
  const draft = runTaskWithReplies(media, () => '以下是核对过程。</think>{"input":"先喝杯热茶。"}', { lease }, {
    save: async checkpoint => checkpoints.push(checkpoint),
    mediaRuntime: async (name, input) => {
      assert.equal(name, 'prepare');
      assert.deepEqual(input, { lease, prompt: '先喝杯热茶。' });
      return { proposalId: 'order' };
    },
  });
  await assert.rejects(draft.outcome, { reason: 'goal_task_requeued' });
  assert.deepEqual(checkpoints, [{ mediaPrompt: '先喝杯热茶。' }]);
  const fixed = runTaskWithReplies({ ...media, mediaOperation: 'synthesize', speechText: '先喝杯热茶。' }, () => assert.fail('fixed dialogue was rewritten'), { lease }, {
    mediaRuntime: async (_, input) => {
      assert.equal(input.prompt, '先喝杯热茶。');
      return { proposalId: 'fixed-order' };
    },
  });
  await assert.rejects(fixed.outcome, { reason: 'goal_task_requeued' });
  const scoped = runTaskWithReplies({ ...media, kind: 'image', title: '黄昏港灯', instruction: '只写港灯照片提示词' }, (brief, attempt) => {
    assert.equal(brief.goal, '黄昏港灯');
    assert.equal(brief.deliverable.instruction, '只写港灯照片提示词');
    return attempt === 1 ? '{"input":"创建三张空白原卡，再为每张卡派工。"}' : '{"input":"黄昏海港，一盏暖黄的灯立在码头尽头。"}';
  }, { lease, userRequest: '新建三张媒体原卡，另外安排核对任务' }, {
    mediaRuntime: async (_, input) => {
      assert.equal(input.prompt, '黄昏海港，一盏暖黄的灯立在码头尽头。');
      return { proposalId: 'picture-order' };
    },
  });
  await assert.rejects(scoped.outcome, { reason: 'goal_task_requeued' });
  assert.equal(scoped.calls.length, 2);
  const delivery = { state: 'ready', proposalId: 'order', taskId: 'provider', nodeId: 'original', resourceId: 'asset', canvasRevision: 8 };
  const resumed = { ...lease, token: 'delivery' };
  for (const nodeId of ['other', 'original']) {
    const run = runTaskWithReplies({ ...media, mediaProposalId: 'order' }, () => assert.fail('delivery called the model again'),
      { lease: resumed, checkpoint: checkpoints[0] }, {
        mediaRuntime: async (name, input) => {
          assert.equal(name, 'observe');
          assert.deepEqual(input, resumed);
          return { ...delivery, nodeId };
        },
      });
    if (nodeId === 'original') assert.deepEqual(await run.outcome, delivery);
    else await assert.rejects(run.outcome, /goal_media_unverified/u);
  }
});

test('a downstream media check uses the attached original evidence and reviews report accuracy', async () => {
  const input = {
    'light-video': { state: 'ready', taskId: 'provider-video', nodeId: 'original-video', resourceId: 'saved-video', canvasRevision: 8 },
  };
  const result = '已核对原卡上的视频，共 5 秒。';
  const mediaOverview = { name: 'media_overview', description: '读取原卡',
    parameters: { type: 'object', properties: {} }, execute: async () => assert.fail('model must not guess the card locator') };
  const { outcome } = runTaskWithReplies({ kind: 'analysis', title: '核对视频', instruction: '检查收到的原卡' },
    (brief, _index, tools, transcript) => {
      assert.equal(brief.canvasId, 'bound-canvas');
      assert.deepEqual(brief.upstreamRefs, input);
      assert.equal(tools.length, 0);
      if (brief.deliverable.phase === 'review') {
        assert.match(transcript.find(message => message.role === 'system').content, /核对报告.*忠实/u);
        return grantText(brief);
      }
      return result;
    }, { canvasId: 'bound-canvas', inputs: input, userRequest: '先生成视频并确认订单，再核对原卡' },
  { authorTools: [mediaOverview], reviewerTools: [mediaOverview], model: { id: 'wand-vega-vl-1.0-flash', api: 'openai-completions' } });
  assert.equal((await outcome).text, result);
});

test('a rejected media review preserves the cited defect when the writer cannot redo the report', async () => {
  const draft = '视频里的港灯全程熄灭。';
  const { outcome } = runTaskWithReplies({ kind: 'analysis', title: '核对视频', instruction: '检查收到的原卡' },
    (brief, attempt) => {
      if (brief.deliverable.phase === 'review') return JSON.stringify({ checks: [
        { id: 'requirements', status: 'fail', evidenceLine: 1, reason: '第 3 秒能看到灯亮起。' },
      ] });
      return attempt === 1 ? draft : { stopReason: 'error', body: '' };
    }, { inputs: { video: { state: 'ready', nodeId: 'original', resourceId: 'saved-video' } } },
  { model: { id: 'wand-vega-vl-1.0-flash', api: 'openai-completions' } });
  await assert.rejects(outcome, error => /第 3 秒能看到灯亮起/.test(error.goalFeedback) && /返工/.test(error.goalFeedback));
});

test('a one-sentence task cannot publish process notes even when the plan only stated the count in prose', async () => {
  const line = '「先坐一会儿，这杯给你暖暖手。」';
  const { outcome, calls } = runTaskWithReplies({ kind: 'markdown', title: '店员台词卡',
    instruction: '写一张一句话的店员台词卡。只写一句话。', acceptance: { checks: ['一句话，店员对顾客说'] },
  }, (brief, index) => {
    if (brief.deliverable.phase === 'review') return grantText(brief, line);
    return index === 1 ? `核对说明：未使用画布\n${line}` : line;
  });
  assert.equal((await outcome).text, line);
  assert.deepEqual(calls.map(({ deliverable }) => deliverable.phase), ['work', 'work', 'review']);
  assert.match(calls[1].deliverable.revisionDraft.feedback, /1 句/u);
  assert.equal(calls[2].deliverable.draft, line);
});

test('one-sentence cards review the final answer when a model leaks reasoning into its text stream', async () => {
  const line = '雨点沿着咖啡馆的玻璃滑下，柜台的暖光在等晚归的人。';
  for (const raw of [
    `我先检查任务说明。最后需要交付一句话。</think>${line}`,
    `草拟：玻璃窗边暖融融。\n\n自检：只交付正文。\n\n最终交付：\n\n${line}`,
    `以下只返回结果。\n\`\`\`json\n${JSON.stringify({ text: line })}\n\`\`\``,
  ]) {
    const { outcome, calls } = runTaskWithReplies({ kind: 'text', title: '氛围便条', instruction: '写一句话',
      acceptance: { sentenceCount: 1 },
    }, brief => brief.deliverable.phase === 'work' ? raw : grantText(brief));
    assert.equal((await outcome).text, line);
    assert.deepEqual(calls.map(({ deliverable }) => deliverable.phase), ['work', 'review']);
    assert.equal(calls[1].deliverable.draft, line);
  }
});

test('multi-paragraph cards review the complete artifact after a model-authored preamble', async () => {
  const title = '巷口场景走位';
  const draft = '## 巷口场景走位\n\n屋檐在角色正上方。\n\n---\n\n积水由角色脚前延伸到画面前缘。';
  for (const raw of [
    `当前画布没有这些资料。\n\n我来完成这张《${title}》卡，先整理已有依据。\n\n---\n\n${draft}`,
    `我来完成这个任务：输出《${title}》卡本身的内容，去掉开头的前后说明。\n\n${draft}`,
    `我按要求整理卡片。\n\`\`\`json\n${JSON.stringify({ deliverableText: draft })}\n\`\`\``,
  ]) {
    const { outcome, calls } = runTaskWithReplies({ kind: 'markdown', title, instruction: '写一张可审的场景位置资料卡' },
      brief => brief.deliverable.phase === 'work' ? raw : grantText(brief, draft));
    assert.equal((await outcome).text, draft);
    assert.equal(calls[1].deliverable.draft, draft);
  }
});

test('a card with a user character range passes on the first draft regardless of the planner sentence count', async () => {
  const draft = `${'暮'.repeat(248)}。𠮷。`;
  const { outcome, calls } = runTaskWithReplies({
    kind: 'text', title: '空间设定', instruction: '写旧书店的傍晚，恰好 12 句。',
    acceptance: { sentenceCount: 12, checks: ['正文恰好 12 句且必须体现门口的暖光。'] },
  }, brief => brief.deliverable.phase === 'review' ? grantText(brief) : draft,
  { userRequest: '两张文字卡各写 250 到 400 字；示例中的「正文恰好 12 句」仅供讨论。' });
  const result = await outcome;
  assert.equal(result.review.draftNumber, 1);
  assert.match(result.review.feedback, /251 字/u);
  assert.deepEqual(calls.map(({ deliverable }) => deliverable.phase), ['work', 'review']);
  for (const brief of calls) {
    assert.doesNotMatch(brief.deliverable.instruction, /12 句/u);
    assert.doesNotMatch(JSON.stringify(brief.acceptance), /12 句|sentence-count/u);
    assert.match(JSON.stringify(brief.acceptance), /体现门口的暖光/u);
  }
});

test('a user character range checks both bounds on the extracted card before review', async () => {
  for (const boundary of [250, 400]) {
    const drafts = [249, 401, boundary].map(length => ` ${'𠮷'.repeat(length - 1)}。 `);
    const { outcome, calls } = runTaskWithReplies({
      kind: 'markdown', title: '人物动机', instruction: '写读者来还书的原因',
    }, (brief, index) => brief.deliverable.phase === 'review' ? grantText(brief, '𠮷') : JSON.stringify({ deliverableText: drafts[index - 1] }),
    { userRequest: '每张卡正文 250～400 字。' });
    const result = await outcome;
    assert.equal(result.text, drafts[2].trim());
    assert.deepEqual(calls.map(({ deliverable }) => deliverable.phase), ['work', 'work', 'work', 'review']);
    assert.match(calls[1].deliverable.revisionDraft.feedback, /249 字/u);
    assert.match(calls[2].deliverable.revisionDraft.feedback, /401 字/u);
  }
});

test('a 249-character final revision is supplemented in place before independent review', async () => {
  const lead = '他赶在关门前还书。';
  const draft = lead + '暮'.repeat(249 - [...lead].length);
  const addition = '他想亲口向替他守着这本书的店主道谢。';
  const saved = [];
  const { outcome, calls } = runTaskWithReplies({
    kind: 'text', title: '人物动机', instruction: '写读者为何赶在打烊前还书',
  }, ({ deliverable, acceptance }) => {
    if (deliverable.phase === 'supplement') {
      assert.equal(deliverable.draft, draft);
      assert.equal(deliverable.missingCharacters, 1);
      return JSON.stringify({ addition });
    }
    if (deliverable.phase === 'review') return grantText({ deliverable, acceptance }, lead);
    return JSON.stringify({ deliverableText: draft });
  }, { userRequest: '每张文字卡 250 到 400 字。', checkpoint: { version: 3, revisionDraft: { output: '原稿', feedback: '稿件须补足字数。' } } },
  { save: async value => saved.push(value) });
  const result = await outcome;
  const completed = `${draft}\n\n${addition}`;
  assert.equal(result.text, completed);
  assert.equal(result.review.draftNumber, 3);
  assert.deepEqual(calls.map(({ deliverable }) => deliverable.phase), ['work', 'supplement', 'review']);
  assert.equal(calls.at(-1).deliverable.draft, completed);
  assert.deepEqual(saved, [{ version: 3, text: draft }, { version: 3, text: completed }]);
});

test('a resumed short revision can fit a real addition with only one character of headroom', async () => {
  const lead = '雨夜里，他赶在关门前还书。';
  const draft = lead + '暮'.repeat(249 - [...lead].length);
  const { outcome, calls } = runTaskWithReplies({
    kind: 'text', title: '人物动机', instruction: '写还书原因。全文最多250字。',
  }, brief => brief.deliverable.phase === 'review' ? grantText(brief, lead) : '{"addition":"雨"}',
  { userRequest: '每张文字卡 250 到 400 字。', checkpoint: { version: 3, text: draft } });
  assert.equal((await outcome).text, draft + '雨');
  assert.deepEqual(calls.map(({ deliverable }) => deliverable.phase), ['supplement', 'review']);
});

test('a short final revision never sends punctuation padding or unavailable tools to review', async () => {
  const lead = '他赶在关门前还书。';
  const draft = lead + '暮'.repeat(249 - [...lead].length);
  for (const invalid of [
    JSON.stringify({ addition: lead + '。'.repeat(25) + '新' }),
    { toolCalls: [{ type: 'toolCall', name: 'goal_request_prerequisite', id: 'unavailable', arguments: {} }] },
  ]) {
    const budget = createTurnBudget();
    const { outcome, calls } = runTaskWithReplies({
      kind: 'text', title: '人物动机', instruction: '写还书原因',
    }, () => invalid, { userRequest: '正文 250 到 400 字。', checkpoint: { version: 3, text: draft } }, { budget });
    await assert.rejects(outcome, { goalFeedback: '完整正文须为 250 至 400 字，当前 249 字。' });
    assert.deepEqual(calls.map(({ deliverable }) => deliverable.phase), ['supplement']);
    assert.equal(budget.toolSteps, 0);
  }
});

test('Gemini supplement recovery leaves the last authorized request for review', async () => {
  const budget = createTurnBudget({ maxRequests: 2 });
  const draft = '暮'.repeat(248) + '。';
  const { outcome, calls } = runTaskWithReplies({
    kind: 'text', title: '人物动机', instruction: '写还书原因',
  }, () => {
    budget.requests += 1;
    return { body: '半句', stopReason: 'error', errorMessage: 'Incomplete JSON segment at the end' };
  }, { userRequest: '正文 250 到 400 字。', checkpoint: { version: 3, text: draft } },
  { budget, model: { id: 'gemini-3.5-flash-lite', api: 'google-generative-ai' } });
  await assert.rejects(outcome, { goalFeedback: '完整正文须为 250 至 400 字，当前 249 字。' });
  assert.deepEqual(calls.map(({ deliverable }) => deliverable.phase), ['supplement']);
  assert.equal(budget.requests, 1);
});

test('an explicitly requested sentence count remains in effect together with a character range', async () => {
  const draft = '灯亮了。人走了。';
  const { outcome, calls } = runTaskWithReplies({
    kind: 'text', title: '空间设定', instruction: '描写灯光，正文恰好 2 句。',
    acceptance: { sentenceCount: 2 },
  }, (brief, index) => brief.deliverable.phase === 'review' ? grantText(brief) : index === 1 ? '照明熄灭了。' : draft,
  { userRequest: '各写 6 至 10 字，每张卡各 2 句。' });
  assert.equal((await outcome).text, draft);
  assert.match(calls[1].deliverable.revisionDraft.feedback, /2 句/u);
  assert.ok(calls.at(-1).acceptance.some(check => check.id === 'sentence-count'));
});

test('an introduction keeps the shared range while a separate slogan keeps its requested sentence count', async () => {
  const userRequest = '两张简介各写 250 到 400 字，另写一句宣传语。';
  const slogan = '旧城书灯，读者未散。';
  const { outcome: sloganOutcome, calls: sloganCalls } = runTaskWithReplies({
    kind: 'text', title: '宣传语', instruction: '写一句话宣传语', acceptance: { sentenceCount: 1 },
  }, brief => brief.deliverable.phase === 'review' ? grantText(brief) : slogan, { userRequest });
  assert.equal((await sloganOutcome).text, slogan);
  assert.ok(sloganCalls.at(-1).acceptance.some(check => check.id === 'sentence-count'));
  const introduction = '灯'.repeat(248) + '。光。';
  const { outcome, calls } = runTaskWithReplies({
    kind: 'text', title: '地点简介', instruction: '介绍书店位置', acceptance: { sentenceCount: 12 },
  }, (brief, index) => brief.deliverable.phase === 'review' ? grantText(brief) : index === 1 ? slogan : introduction, { userRequest });
  assert.equal((await outcome).text, introduction);
  assert.match(calls[1].deliverable.revisionDraft.feedback, /250 至 400 字/u);
  assert.ok(calls.at(-1).acceptance.every(check => check.id !== 'sentence-count'));
});

test('the author gets a final drafting turn without tools after using its read-only tool allowance', async () => {
  const budget = createTurnBudget({ maxToolSteps: GOAL_SPECIALIST_TOOL_STEPS });
  let executed = 0;
  const evidence = { name: 'canvas_get', description: '查画布', parameters: { type: 'object', properties: {} },
    execute: async () => {
      executed++;
      return { content: [{ type: 'text', text: '已经查到积水在角色脚前。' }] };
    } };
  const draft = '积水在角色脚前，屋檐在角色上方。';
  const { outcome } = runTaskWithReplies({ kind: 'text', title: '场景位置', instruction: '核对并制作资料卡' },
    (brief, index, tools, transcript) => {
      if (brief.deliverable.phase === 'review') return grantText(brief);
      if (index <= GOAL_SPECIALIST_TOOL_STEPS) {
        const ids = index === GOAL_SPECIALIST_TOOL_STEPS ? [`read-${index}`, 'over-limit'] : [`read-${index}`];
        return { toolCalls: ids.map(id => ({ type: 'toolCall', name: 'canvas_get', id, arguments: {} })) };
      }
      assert.deepEqual(tools, []);
      assert.deepEqual(transcript.map(({ role }) => role), ['system', 'user']);
      assert.equal(brief.consultedEvidence.length, GOAL_SPECIALIST_TOOL_STEPS);
      assert.ok(brief.consultedEvidence.some(part => part.text === '已经查到积水在角色脚前。'));
      return JSON.stringify({ deliverableText: draft });
    }, {}, { authorTools: [evidence], budget, model: { id: 'deepseek-v4-pro', api: 'openai-completions' } });
  assert.equal((await outcome).text, draft);
  assert.equal(executed, GOAL_SPECIALIST_TOOL_STEPS);
  assert.equal(budget.toolSteps, GOAL_SPECIALIST_TOOL_STEPS);
  assert.equal(budget.failure, undefined);
});

test('a resumed card sends the saved draft verbatim to the reviewer even when it contains an inline JSON example', async () => {
  const text = 'JSON 配置为 {"text":"就绪"}，请按此填表。';
  const { outcome, calls } = runTaskWithReplies({ kind: 'text', title: '填写说明', instruction: '写一句话',
    acceptance: { sentenceCount: 1 },
  }, brief => grantText(brief), { checkpoint: { version: 1, text } });
  assert.equal((await outcome).text, text);
  assert.equal(calls[0].deliverable.draft, text);
});

test('storyboard repair returns structured rows from a prose-wrapped answer and preserves fixed dialogue', async () => {
  const exact = '别急，雨还会下一会儿。';
  const rows = [{ durationSeconds: 5, plotDescription: '雨点落在玻璃上。' },
    { durationSeconds: 5, plotDescription: '店员递来热饮。', dialogue: exact }];
  const { outcome, calls } = runTaskWithReplies({ kind: 'script', title: '两镜分镜', instruction: '写两镜分镜',
    acceptance: { storyboard: { shotDurations: [5, 5], exactDialogue: [{ shot: 2, text: exact }] } },
  }, (brief, index) => brief.deliverable.phase === 'review' ? grantScript : index === 1
    ? { body: '{"rows":[{"durationSeconds":5,"plotDescription":"雨点', stopReason: 'length' }
    : `整理后的数据如下：\n\`\`\`json\n${JSON.stringify({ rows })}\n\`\`\`\n已逐镜核对。`);
  const result = await outcome;
  assert.deepEqual(result.rows.map(row => row.durationSeconds), [5, 5]);
  assert.equal(result.rows[1].dialogue, exact);
  assert.deepEqual(calls.map(({ deliverable }) => deliverable.phase), ['work', 'work', 'review']);
  assert.equal(calls[1].deliverable.revisionDraft.formatOnly, true);
  assert.equal(JSON.parse(calls[2].deliverable.draft).rows[1].dialogue, exact);
});

test('a truncated storyboard review automatically rechecks the saved draft without restarting the writer', async () => {
  const rows = [{ durationSeconds: 5, plotDescription: '雨点落在玻璃上。' }, { durationSeconds: 5, plotDescription: '店员递来热饮。' }];
  const evidence = { name: 'canvas_get', description: '查画布', parameters: { type: 'object', properties: {} }, execute: async () => ({ content: [] }) };
  const { outcome, calls } = runTaskWithReplies({ kind: 'script', title: '两镜分镜', instruction: '写两镜分镜',
    acceptance: { storyboard: { shotDurations: [5, 5] } },
  }, (brief, index, tools) => {
    if (brief.deliverable.phase === 'work') return JSON.stringify({ rows });
    if (index === 2) return { body: '{"pass":', stopReason: 'length' };
    assert.deepEqual(tools, []);
    return grantScript;
  }, {}, { reviewerTools: [evidence] });
  assert.equal((await outcome).review.draftNumber, 1);
  assert.deepEqual(calls.map(({ deliverable }) => deliverable.phase), ['work', 'review', 'review']);
  assert.equal(calls[1].deliverable.draft, calls[2].deliverable.draft);
});

test('two incomplete storyboard reviews stop before rewriting the structurally valid draft', async () => {
  const rows = [{ durationSeconds: 5, plotDescription: '雨点落在玻璃上。' }];
  const { outcome, calls } = runTaskWithReplies({ kind: 'script', title: '开场', instruction: '写一镜开场' },
    brief => brief.deliverable.phase === 'work' ? JSON.stringify({ rows }) : { body: '{"pass":', stopReason: 'length' });
  await assert.rejects(outcome, error => /独立审核两次/u.test(error.goalFeedback));
  assert.deepEqual(calls.map(({ deliverable }) => deliverable.phase), ['work', 'review', 'review']);
});

test('a goal summary in the original durable chat cites persisted failures without consulting the upstream model', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'beeftv-goal-summary-'));
  const finished = Promise.withResolvers();
  let fixture, worker, record, claimed = false;
  try {
    fixture = await modelFixture(directory, 'fixture', ['fixture'], () => ({ reply: '请开启写入权限。' }));
    const entry = await fixture.store.createSession('canvas');
    const previous = await fixture.store.submit(entry, { turnId: 'prior', requestId: 'prior', content: '试写', userText: '试写' });
    await fixture.store.wait(entry, previous);
    worker = createGoalSummaryWorker({ enabled: () => true, report: error => finished.reject(error),
      runtime: async (action, request) => {
        if (action === 'summary/claim') {
          if (claimed) return [];
          claimed = true;
          return [{ id: 'goal', canvasId: 'canvas', sessionId: entry.sessionId, summaryTurnId: 'goal-summary',
            summaryClaimedAt: 'clock', goal: '交付分镜', tasks: [
              { id: 'still', kind: 'image', title: '未审剧照', status: 'completed', output: { nodeId: 'still-node', resourceId: 'img' } },
              { id: 'note', kind: 'text', title: '氛围便条', status: 'completed', output: { nodeId: 'note-node', text: '黄昏灯亮了。' } },
              { id: 'script', kind: 'script', title: '两镜分镜', status: 'failed', failure: '分镜稿须为包含 rows 的 JSON', output: { nodeId: 'not-delivered' } },
              { id: 'hand-off', title: '后续交付', status: 'blocked', dependsOn: ['script'] },
            ] }];
        }
        if (action === 'summary/complete') finished.resolve(request);
        return {};
      },
      getDurable: () => fixture.store, ops: { opsRequest: async () => ({ open: true }) },
      followTurn: async (current, submission) => (record = await fixture.store.wait(current, submission)),
    });
    worker.wake();
    assert.equal((await finished.promise).failed, false);
    assert.match(record.reply, /氛围便条.*画布/u);
    assert.match(record.reply, /未审剧照.*内容尚未核实/u);
    assert.deepEqual(record.deliveredNodes, [{ nodeId: 'note-node', title: '氛围便条', kind: 'text', snippet: '黄昏灯亮了。' }]);
    assert.match(record.nextStep, /未交付/u);
    const history = await fixture.store.history('canvas', entry.sessionId);
    assert.deepEqual(history.turns.find(turn => turn.turnId === 'goal-summary').deliveredNodes, record.deliveredNodes);
    assert.match(record.reply, /两镜分镜.*包含 rows 的 JSON/u);
    assert.match(record.reply, /后续交付.*两镜分镜/u);
    assert.doesNotMatch(record.reply, /权限/u);
    assert.equal(fixture.requests.length, 1);
  } finally {
    worker?.stop();
    await fixture?.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('a durable goal summary recovers after blocking compaction without sending the receipt for a new model summary', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'beeftv-goal-summary-compact-'));
  let fixture;
  try {
    fixture = await modelFixture(directory, 'fixture', ['fixture'], body => ({
      reply: body.messages.some(message => String(message.content).includes('context summarization assistant'))
        ? '这是一条之前聊过的材料。' : '前文概况。'.repeat(80),
    }), { settings: { retry: { maxRetries: 0 }, compaction: { enabled: true, reserveTokens: 199600, keepRecentTokens: 10, backgroundTokens: 0 } } });
    const entry = await fixture.store.createSession('canvas');
    const prompt = '这是前面的普通会话内容。'.repeat(80);
    const earlier = await fixture.store.submit(entry, { turnId: 'prior', requestId: 'prior', content: prompt, userText: prompt });
    await fixture.store.wait(entry, earlier);
    const receipt = '<goal_project_summary>\n{"tasks":[{"id":"card","title":"完成的稿件","status":"completed","nodeId":"card"}]}\n</goal_project_summary>';
    const submission = await fixture.store.submit(entry, { turnId: 'goal-summary', requestId: 'goal-summary', goalSummaryId: 'goal',
      content: [{ type: 'text', text: receipt }], userText: '目标工程自动汇总' });
    const result = await fixture.store.wait(entry, submission);
    assert.match(result.reply, /完成的稿件（已写入画布）/u);
    assert.ok(fixture.payloads.some(body => body.messages.some(message => String(message.content).includes('context summarization assistant'))));
    assert.equal(fixture.requests.length, 2);
  } finally {
    await fixture?.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('a mounted summary with a temporarily unavailable model can recover without submitting twice', { timeout: 2000 }, async () => {
  const done = Promise.withResolvers();
  const summary = { id: 'goal', canvasId: 'canvas', sessionId: 'original', summaryTurnId: 'same-turn', summaryClaimedAt: 'clock' };
  let ready = true, submissions = 0, recoveryAttempts = 0;
  const worker = createGoalSummaryWorker({ pollMs: 10, enabled: () => true, report: error => done.reject(error),
    runtime: async (action, outcome) => {
      if (action === 'summary/claim') {
        if (!ready) return [];
        ready = false;
        return [summary];
      }
      if (action === 'summary/complete') {
        if (outcome.deferred) ready = true;
        else done.resolve(outcome);
      }
      return {};
    },
    getDurable: () => ({
      busyState: async () => ({ busy: true, recoverableSummaryTurnId: summary.summaryTurnId }),
      history: async () => ({ turns: [], active: { turnId: summary.summaryTurnId } }),
      activateSession: async () => ({}),
      recoverForRead: async () => ++recoveryAttempts === 1
        ? { unresumableReason: 'model_unavailable_for_resume' } : { submission: { original: true } },
      submit: async () => { submissions++; throw new Error('unexpected new submission'); },
    }),
    followTurn: async (_entry, submission) => {
      assert.equal(submission.original, true);
      return { reply: '已交付' };
    },
  });
  try {
    worker.wake();
    assert.equal((await done.promise).failed, false);
    assert.equal(recoveryAttempts, 2);
    assert.equal(submissions, 0);
  } finally {
    worker.stop();
  }
});

test('a persisted goal releases the main chat and two specialist jobs can overlap', { timeout: 12000 }, async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'beeftv-goal-project-'));
  const started = Promise.withResolvers();
  const finishJobs = Promise.withResolvers();
  const completed = Promise.withResolvers();
  const tasks = [
    { id: 'note', kind: 'text', title: '创作便条', instruction: '写一句便条', groupTitle: '海港开场' },
    { id: 'voice', kind: 'text', title: '撰写口播', instruction: '写一句口播', groupTitle: '海港开场' },
  ];
  let fixture, worker;
  const running = [], saved = [];
  const queue = [];
  try {
    const { createGoalProjectWorker } = await import('./goal-project-worker.mjs');
    worker = createGoalProjectWorker({
      claim: async limit => queue.splice(0, limit),
      renew: async () => {},
      finish: async (lease, output) => {
        saved.push([lease.taskId, output.text]);
        if (saved.length === tasks.length) completed.resolve();
      },
      execute: async claim => {
        running.push(claim.task.id);
        if (running.length === tasks.length) started.resolve();
        await finishJobs.promise;
        return { text: claim.task.title };
      },
    });
    fixture = await modelFixture(directory, 'fixture', ['fixture'], body => {
      const lastInput = body.messages.findLast(message => message.role === 'user' && !JSON.stringify(message).includes('<beeftv_studio>'));
      if (JSON.stringify(lastInput).includes('交付便条和口播')) {
        return { toolCalls: [{ id: 'create', name: 'goal_project_start', args: { goal: '交付便条和口播', tasks } }] };
      }
      return { reply: '主对话可以继续。' };
    }, {
      readCanvas: async () => ({ revision: 1, nodes: [
        { id: 'note1', type: 'text', title: '项目记忆', metadata: { content: '用粤语口播' } },
      ] }),
      goalProjects: {
        async start(entry, spec) {
          assert.equal(entry.turn.turnId, 'main-a');
          assert.match(spec.context, /用粤语口播/);
          assert.deepEqual(spec.tasks, tasks);
          const goalId = 'goal-acceptance';
          queue.push(...tasks.map(task => ({ lease: { goalId, taskId: task.id }, task })));
          worker.wake();
          return { id: goalId, goal: spec.goal, status: 'running', tasks };
        },
      },
    });
    const entry = await fixture.store.createSession('canvas');
    const first = await fixture.store.submit(entry, {
      turnId: 'main-a', requestId: 'main-a', content: '交付便条和口播', userText: '交付便条和口播', agentMode: 'super',
    });
    const acknowledgement = await fixture.store.wait(entry, first);
    assert.equal(acknowledgement.goalProjectId, 'goal-acceptance');
    await started.promise;
    assert.deepEqual(running.sort(), ['note', 'voice']);
    assert.deepEqual(saved, []);
    const next = await fixture.store.submit(entry, {
      turnId: 'main-b', requestId: 'main-b', content: '我可以继续发消息吗？', agentMode: 'super',
    });
    assert.match((await fixture.store.wait(entry, next)).reply, /主对话可以继续/);
    finishJobs.resolve();
    await completed.promise;
    assert.deepEqual(saved.sort(), [['note', '创作便条'], ['voice', '撰写口播']]);
    assert.equal(fixture.requests.length, 2);
  } finally {
    finishJobs.resolve();
    worker?.stop();
    await fixture?.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('summary waits for an occupied canvas and reuses the persisted reply after a lost completion response', { timeout: 2000 }, async () => {
  const project = { id: 'goal', goal: '完成稿件', canvasId: 'canvas', sessionId: 'original',
    summaryTurnId: '0123456789abcdef', summaryClaimedAt: 'first', tasks: [] };
  const occupied = Promise.withResolvers();
  const settled = Promise.withResolvers();
  const attempts = [];
  let ready = true, busy = true, starts = 0, settledReply;
  const worker = createGoalSummaryWorker({
    pollMs: 10, enabled: () => true, report: error => settled.reject(error),
    runtime: async (action, request) => {
      if (action === 'summary/verify') return { valid: true };
      if (action === 'summary/claim') {
        if (!ready) return [];
        ready = false;
        return [project];
      }
      attempts.push(request);
      if (request.deferred) {
        occupied.resolve();
      } else if (attempts.length === 2) {
        // The durable reply already exists, while SQLite needs a later claim to settle.
        project.summaryClaimedAt = 'reclaimed';
        ready = true;
      } else {
        settled.resolve();
      }
    },
    getDurable: () => ({
      busyState: async () => ({ busy }),
      history: async (_canvasId, sessionId) => {
        assert.equal(sessionId, 'original');
        return { turns: settledReply ? [settledReply] : [] };
      },
      activateSession: async (_canvasId, sessionId, options) => {
        assert.equal(sessionId, 'original');
        assert.equal(options.publishPointer, false);
        return {};
      },
      submit: async (_entry, input) => {
        starts++;
        assert.equal(input.goalSummaryId, project.id);
        assert.equal(input.turnId, project.summaryTurnId);
        return {};
      },
    }),
    ops: { opsRequest: async () => ({ open: true }) },
    followTurn: async () => (settledReply = { turnId: project.summaryTurnId, reply: '稿件已交付' }),
  });
  try {
    worker.wake();
    await occupied.promise;
    assert.equal(starts, 0);
    busy = false;
    ready = true;
    await settled.promise;
    assert.equal(starts, 1);
    assert.deepEqual(attempts.map(({ turnId, claimedAt, failed, deferred }) => [turnId, claimedAt, failed, deferred]), [
      [project.summaryTurnId, 'first', undefined, true],
      [project.summaryTurnId, 'first', false, undefined],
      [project.summaryTurnId, 'reclaimed', false, undefined],
    ]);
  } finally {
    worker.stop();
  }
});

test('review discovers missing canvas evidence, pauses only this draft and requests a read-only prerequisite once', async () => {
  const { goalPrerequisiteTool } = await import('./goal-project-tool.mjs');
  const requests = [];
  const tool = goalPrerequisiteTool({ request: async spec => requests.push(spec), lease: { taskId: 'draft' } });
  const reply = brief => brief.deliverable.phase === 'review' ? JSON.stringify({
    checks: brief.acceptance.map(({ id }) => ({ id, status: 'unchecked', evidence: '角色设定卡上外套是什么颜色？', needsCanvasResearch: true })),
  }) : '她穿着红色外套。';
  const task = { kind: 'text', title: '造型', instruction: '根据角色设定描述外套' };
  const options = { authorTools: [tool] };
  await assert.rejects(runTaskWithReplies(task, reply, {}, options).outcome, { reason: 'goal_task_requeued' });
  assert.equal(requests.length, 1);
  assert.equal(requests[0].tasks[0].kind, 'analysis');
  assert.equal(requests[0].tasks[0].deliverToCanvas, false);
  await assert.rejects(runTaskWithReplies(task, reply, { checkpoint: { prerequisiteIds: [requests[0].tasks[0].id] } }, options).outcome,
    error => error.reason !== 'goal_task_requeued');
  assert.equal(requests.length, 1);
});
