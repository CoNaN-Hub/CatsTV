import { setTimeout as delay } from 'node:timers/promises';

const backoffMs = [1800, 4000];
const maxRetryAfterMs = 12000;

function geminiRetryDelay(response, fallbackMs) {
  const hint = response.headers.get('retry-after');
  if (!hint) return fallbackMs;
  const seconds = Number(hint);
  const delayMs = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(hint) - Date.now();
  return Number.isFinite(delayMs) ? Math.max(0, delayMs) : fallbackMs;
}

// Retry only a Gemini HTTP 503 rejection. Once a response has been accepted,
// leave interrupted streams to the session so tools and billed work aren't replayed.
export async function retryGeminiOverload(send, signal) {
  for (let attempt = 0; ; attempt++) {
    signal?.throwIfAborted();
    const response = await send(attempt);
    const fallbackMs = backoffMs[attempt];
    if (response.status !== 503 || fallbackMs === undefined || response.headers.get('x-should-retry') === 'false') {
      return response;
    }
    const waitMs = geminiRetryDelay(response, fallbackMs);
    if (waitMs > maxRetryAfterMs) return response;
    await response.body?.cancel().catch(() => {});
    await delay(waitMs, undefined, { signal });
  }
}
