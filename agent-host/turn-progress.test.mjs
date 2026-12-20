import { test, expect } from 'bun:test';
import { createTurnProgress, recordedSteps } from './turn-progress.mjs';

test('Super Agent 仅真实事件推进时钟，重连快照和内容相同的业务轮询不影响等待判断', () => {
  const tracker = createTurnProgress(1000);
  const start = { type: 'lifecycle', phase: 'tool', toolName: 'canvas_generation_submit', arguments: 'private' };
  tracker.observe(start, 1100);
  const task = { type: 'lifecycle', phase: 'business', toolName: start.toolName, stage: 'saving', saved: 0, total: 3, raw: 'private' };
  tracker.observe(task, 1300);
  tracker.observe(task, 9000);
  expect(tracker.snapshot().updatedAt).toBe(1300);
  tracker.observe({ ...task, saved: 1 }, 12000);
  tracker.observe({ type: 'lifecycle', phase: 'tool_end', toolName: start.toolName, success: false }, 13000);
  expect(tracker.snapshot().steps).toEqual([
    { phase: 'tool', toolName: start.toolName, elapsedMs: 100 },
    { phase: 'business', toolName: start.toolName, stage: 'saving', saved: 0, total: 3, elapsedMs: 300 },
    { phase: 'business', toolName: start.toolName, stage: 'saving', saved: 1, total: 3, elapsedMs: 11000 },
    { phase: 'tool_end', toolName: start.toolName, success: false, elapsedMs: 12000 },
  ]);
  const steps = recordedSteps([{ ...tracker.snapshot().steps[3], raw: 'private', note: 'private' },
    { phase: 'model', stage: 'private', elapsedMs: 22 }, { phase: 'retry', elapsedMs: 14000 }], 13000);
  expect(steps).toEqual([tracker.snapshot().steps[3]]);
});

test('只有简短的公开说明可见，真实信号不替换当前步骤，换到执行时移除过时说明', () => {
  const tracker = createTurnProgress(0);
  tracker.observe({ type: 'lifecycle', phase: 'model', stage: 'reasoning' }, 10);
  tracker.observe({ type: 'update', text: '我会先读画布，再分配每个镜头的时长。' }, 100);
  for (const text of ['<think>内部内容</think>', 'Authorization: Bearer 123', 'https://example.com/?key=123',
    'canvas_get', 'TOKEN=123', '多行\n内容', '{"tool":"canvas_get"}', '文件 ~/example/file.pdf', 'a'.repeat(201)]) {
    tracker.observe({ type: 'update', text }, 200);
  }
  expect(tracker.snapshot().note).toBe('我会先读画布，再分配每个镜头的时长。');
  expect(tracker.snapshot().updatedAt).toBe(100);
  tracker.observe({ type: 'pulse' }, 8500);
  expect(tracker.snapshot()).toMatchObject({ updatedAt: 8500, steps: [{ phase: 'model', stage: 'reasoning', elapsedMs: 10 }] });
  tracker.observe({ type: 'lifecycle', phase: 'tool', toolName: 'canvas_get' }, 9100);
  expect(tracker.snapshot().note).toBeUndefined();
  expect(createTurnProgress(9200).snapshot()).toBeUndefined();
});

test('public creative updates stay readable across steps and partial prompts are ephemeral, bounded and never copied into metrics', () => {
  const tracker = createTurnProgress(0);
  tracker.observe({ type: 'lifecycle', phase: 'model', stage: 'started' }, 1);
  tracker.observe({ type: 'update', text: '我用逆光勾勒紫色的绒毛。' }, 10);
  tracker.observe({ type: 'lifecycle', phase: 'model', stage: 'output' }, 12);
  tracker.observe({ type: 'draft_prompt', kind: 'image', text: '金色的天空，', index: 0, raw: 'other' }, 20);
  const snapshot = tracker.snapshot();
  expect(snapshot.updates).toEqual(['我用逆光勾勒紫色的绒毛。']);
  expect(snapshot.draftPrompt).toEqual({ kind: 'image', text: '金色的天空，', index: 0 });
  expect(JSON.stringify(snapshot.steps)).not.toContain('金色');
  expect(JSON.stringify(snapshot)).not.toContain('other');
  for (const text of ['<think>private', 'Bearer abc', 'api_key=1234', 'sk-testsecret', 'file:///example/frame.png', 'x'.repeat(8200)]) {
    tracker.observe({ type: 'draft_prompt', kind: 'image', index: 0, text }, 30);
    expect(JSON.stringify(tracker.snapshot())).not.toContain(text);
  }
  tracker.observe({ type: 'lifecycle', phase: 'tool', toolName: 'canvas_nodes_create' }, 50);
  expect(tracker.snapshot().draftPrompt).toBeUndefined();
  expect(tracker.snapshot().updates).toHaveLength(1);
  tracker.observe({ type: 'lifecycle', phase: 'model', stage: 'retrying' }, 60);
  expect(tracker.snapshot().draftPrompt).toBeUndefined();
});

test('only the admitted phase is shared while a reviewed task runs, without its reference identifiers', () => {
  const active = { phase: 'storyboard', sourceTurnId: 'never-show-this', frames: [{ resourceId: 'private-image' }] };
  const event = { type: 'lifecycle', phase: 'model', stage: 'started' };
  const snapshot = createTurnProgress(0, {}, active).observe(event, 1);
  expect(snapshot.reviewPhase).toBe('storyboard');
  expect(JSON.stringify(snapshot)).not.toMatch(/never-show-this|private-image/);
  for (const ignored of [{ phase: 'video', hold: true }, { phase: 'arbitrary' }]) {
    expect(createTurnProgress(0, {}, ignored).observe(event, 1).reviewPhase).toBeUndefined();
  }
});
