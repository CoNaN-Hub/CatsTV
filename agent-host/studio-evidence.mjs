// Only the model-facing projection is sanitized. Do this before windowing:
// a page boundary must never detach a credential from its identifying prefix.
export const REDACTED = '［已脱敏］';

export function sensitiveField(key) {
  return /(?:authorization|cookie|apiKey|accessKey(?:Id)?|token|password|passwd|secret|privateKey|signedUrl|signature|credentials?)$/i
    .test(String(key).replace(/[-_\s]/g, ''));
}

export function redactSecrets(text) {
  return text
    .replace(/(?:https?|file|blob):\/\/[^\s<>"'，。；、]+|data:[\w.+/-]+(?:;[\w=.+-]+)*,[^\s<>"'，。；、]+/giu, REDACTED)
    .replace(/(?:^|(?<=[\s"'(]))(?:\/(?:Users|home|private|var|tmp)\/|[A-Za-z]:\\)[^\s"')，。；]+/gu, REDACTED)
    .replace(/\b(?:bearer\s+|sk-)[\w./+~=-]+/giu, REDACTED)
    .replace(/(?:authorization|(?:set-)?cookie|(?:x-)?api[ _-]?key|(?:access|refresh|auth|host|client|session)?[ _-]?token|password|passwd|secret|signature|密钥|口令|令牌|密码)["']?\s*(?:[:=：]|是|为)\s*[^\r\n，。；]+/giu, REDACTED);
}

// Never interpolate a card into the studio or input envelope as markup.
export function evidenceText(value) {
  return redactSecrets(String(value ?? '')).replaceAll('<', '\\u003c').replaceAll('>', '\\u003e')
    .replace(/\[CATSTV_/gi, '\\u005bCATSTV_').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
}

export function clip(value, limit) {
  const text = evidenceText(value).replace(/\s+/g, ' ').trim();
  if (text.length <= limit) return text;
  return text.slice(0, Math.max(0, limit - 1)).replace(/[\uD800-\uDBFF]$/, '') + '…';
}

export function textField(node) {
  const meta = node?.metadata;
  return meta?.content || typeof meta?.composerContent !== 'string' ? 'content' : 'composerContent';
}

export function documentText(node) {
  const text = node?.metadata?.[textField(node)];
  // Preserve the offset used by canvasReadView. Escape markup after slicing.
  return typeof text === 'string' ? redactSecrets(text) : '';
}

export function readLocation(nodeId, fieldPath, revision, textOffset) {
  if (!nodeId || !Number.isSafeInteger(revision) || revision < 0) return;
  return { nodeId: evidenceText(nodeId), ...(fieldPath ? { fieldPath } : {}),
    ...(textOffset ? { textOffset } : {}), expectedRevision: revision };
}

export function locator(...args) {
  const address = readLocation(...args);
  return address ? 'readView=' + JSON.stringify(address) : '';
}

// Query terms and overlapping windows are ephemeral, scoped to this read only.
export function terms(text) {
  const result = new Set();
  for (const word of text.normalize('NFKC').toLowerCase().match(/\p{Script=Han}+|(?:(?!\p{Script=Han})[\p{L}\p{N}])+/gu) || []) {
    if (/^\p{Script=Han}/u.test(word)) {
      for (let i = 1; i < word.length; i++) result.add(word.slice(i - 1, i + 1));
    } else if (word.length > 1 && !/^\d+$/u.test(word)) result.add(word);
  }
  return result;
}

export function matchWindow(text, wanted, limit = 120) {
  if (!wanted.size || !text) return { score: 0, start: 0 };
  const normalized = text.normalize('NFKC').toLowerCase();
  // Short queries usually do not match most cards. Skip all the windows on
  // those cards instead of building a set of bigrams for every overlap.
  const needles = wanted.size <= 48 ? [...wanted].filter(term => normalized.includes(term)) :
    [...terms(normalized)].filter(term => wanted.has(term));
  let score = 0, start = 0;
  for (let i = 0; needles.length && i < normalized.length; i += Math.floor(limit / 2)) {
    const window = normalized.slice(i, i + limit);
    let hits = 0, first = limit;
    for (const term of needles) {
      const index = window.indexOf(term);
      if (index < 0) continue;
      hits++;
      first = Math.min(first, index);
    }
    if (hits > score) {
      score = hits;
      start = Math.max(0, i + first - Math.floor(limit / 4));
    }
    if (score === needles.length || i + limit >= normalized.length) break;
  }
  // Normalization may expand ligatures or full-width units. Match against a
  // normalized view, but always locate the original UTF-16 source.
  if (start && normalized.length !== text.length) {
    let lo = 0, hi = text.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (text.slice(0, mid).normalize('NFKC').toLowerCase().length < start) lo = mid + 1;
      else hi = mid;
    }
    start = lo;
  }
  if (start && /[\uDC00-\uDFFF]/.test(text[start])) start--;
  return { score, start };
}

export function excerpt(text, start, limit) {
  const end = start + limit;
  return (start ? '…' : '') + evidenceText(text.slice(start, end).replace(/[\uD800-\uDBFF]$/, '')) + (end < text.length ? '…' : '');
}

// Identity material for hashes only. Never publish storage keys or addresses.
export function mediaVersion(meta = {}) {
  return [meta.resourceId, meta.storageKey, meta.assetId, meta.taskId, meta.taskOutputIndex,
    meta.nativeCreation?.id, meta.nativeCreation?.runId, meta.externalCreation?.runId,
    meta.durationMs, meta.assetVersion, meta.characterVersionId];
}
