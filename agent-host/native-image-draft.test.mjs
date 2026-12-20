import { expect, test } from 'bun:test';
import { runDurableNodeCases } from './durable-node-test-runner.mjs';

test('single-media requests use the real Durable draft and permission gates', async () => {
  expect(await runDurableNodeCases('./native-image-draft-cases.mjs')).toContain('fail 0');
}, 90000);
