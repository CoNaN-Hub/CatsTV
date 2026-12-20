import { expect, test } from 'bun:test';
import { runDurableNodeCases } from './durable-node-test-runner.mjs';

test('structured creative handoff survives provider changes in official Durable', async () => {
  expect(await runDurableNodeCases('./creative-workflow-cases.mjs')).toContain('fail 0');
}, 90000);
