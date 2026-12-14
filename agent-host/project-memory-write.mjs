import { createHash } from 'node:crypto';
import { isProjectNote } from './project-memory.mjs';

// Only explicit, standalone user declarations can create permanent facts.
export function memoryRequest(active) {
  if (active?.agentMode !== 'super' || active.goalNodeScope || active.goalRevision || active.goalSummaryId ||
      active.goalAdjustment || active.continuationId || active.goalSourceTurnId || active.nativeMedia) return;
  const text = active.userText?.trim();
  if (!text || text.length > 1400) return;
  const match = text.match(/^(?:请)?(?:记住|更新项目记忆|记入项目记忆|确认设定|设定更正|项目设定|角色设定|场景设定)[：:，,\s]*(?:把(?=.{1,24}的.+(?:改为|改成)))?(?:角色|场景)?[「“]?([\p{L}\d·_-]{1,24}?)[」”]?(?:的|[：:\n])\s*([\s\S]+)$/u);
  if (!match || /(?:不要|然后|顺便|接着|同时|再帮|暂时|也许|假如|如果|可能|可以吗|或者|[?？]|密钥|口令|密码|token|secret|api[ _-]?key|sk-|bearer|https?:|[a-z0-9_-]{24})/iu.test(text)) return;
  const fields = new Map(), expected = new Map();
  for (const part of match[2].split(/[；;\n]/u)) {
    const correction = part.trim().match(/^([\p{L}\d_-]{1,20}?)(?:从|由)([^。！？!?\n]{1,120}?)(?:改为|改成)\s*([^。！？!?\n]{1,120})。?$/u);
    if (correction) {
      const [, key, before, after] = correction;
      if (fields.has(key) || !before.trim() || !after.trim()) return;
      expected.set(key, before.trim());
      fields.set(key, after.trim());
      continue;
    }
    const pair = part.trim().match(/^([\p{L}\d_-]{1,20}?)(?:[：:]|改为|改成|是|为)\s*([^。！？!?\n]{1,120})。?$/u);
    if (!pair || fields.has(pair[1]) || !pair[2].trim()) return;
    fields.set(pair[1], pair[2].trim());
  }
  if (fields.size <= 10) return { topic: match[1], fields, expected };
}

function matchingCards(canvas, request) {
  return canvas.nodes.filter(n => isProjectNote(n) && n.title.trim().replace(/^项目记忆\s*[:：]\s*/u, '') === request.topic);
}

export function memoryFingerprint(canvas, request) {
  const cards = matchingCards(canvas, request).map(n => [n.id, n.type, n.metadata?.content]);
  return createHash('sha256').update(JSON.stringify(cards)).digest('hex');
}

function plan(canvas, request) {
  const title = '项目记忆：' + request.topic;
  const cards = matchingCards(canvas, request);
  if (cards.length > 1) throw Error('duplicate');
  const node = cards[0];
  const content = node?.metadata?.content;
  if (node && typeof content !== 'string') throw Error('unreadable');
  const separator = content?.includes('\r\n') ? '\r\n' : '\n';
  const lines = content ? content.split(separator) : [];
  const redundant = new Set();
  for (const [key, value] of request.fields) {
    const found = lines.flatMap((line, i) => {
      const m = line.match(/^(\s*(?:[-*] )?)([^:：]+?)\s*[:：]\s*(.*)$/u);
      return m && m[2] === key ? [{ i, prefix: m[1], value: m[3].trim() }] : [];
    });
    if (new Set(found.map(row => lines[row.i])).size > 1) throw Error('ambiguous');
    const current = found[0];
    if (request.expected.has(key) && current?.value !== request.expected.get(key) && current?.value !== value) {
      throw Object.assign(Error('memory mismatch'), { field: key });
    }
    for (const row of found.slice(1)) redundant.add(row.i);
    if (current?.value === value) continue;
    const line = key + '：' + value;
    if (current) lines[current.i] = current.prefix + line;
    else lines.push(line);
  }
  const next = lines.filter((_, i) => !redundant.has(i)).join(separator);
  return { title, node, next, unchanged: content === next };
}

export async function maintainMemory({ active, read, tools, guard, signal }) {
  const request = memoryRequest(active);
  if (!request || active.supplementIds?.length || active.stopped || active.permissionMode === 'read-only') return;
  await guard();
  const canvas = await read();
  if (!Number.isSafeInteger(canvas?.revision)) throw Error('no revision');
  const { title, node, next, unchanged } = plan(canvas, request);
  if (unchanged) return;
  if (active.memoryBaseHash !== memoryFingerprint(canvas, request)) throw Error('canvas changed');
  const tool = tools.find(t => t.label === (node ? 'canvas.node.update' : 'canvas.nodes.create'));
  const args = node ? { nodeId: node.id, patch: { content: next } } : { nodes: [{ type: 'text', title, prompt: next }] };
  await guard();
  signal?.throwIfAborted();
  const result = await tool.execute('memory:' + active.turnId, { expectedRevision: canvas.revision, ...args }, signal);
  if (result?.isError) throw Error('write failed');
}

export async function memoryReceipt(active, read) {
  const request = memoryRequest(active);
  if (!request || active.supplementIds?.length) return;
  try {
    if (plan(await read(), request).unchanged) return { reply: `已核对「项目记忆：${request.topic}」中的${[...request.fields.keys()].join('、')}。` };
  } catch (cause) {
    if (cause?.message === 'memory mismatch') {
      const error = `「项目记忆：${request.topic}」中的「${cause.field}」与指定旧值不符，未覆盖。请核对原卡后再更正。`;
      return { errorReason: 'goal_delivery_incomplete', error, reply: error };
    }
  }
  const error = '未能确认项目记忆已保存。请检查写入权限、同名卡片或重复字段。';
  return { errorReason: 'goal_delivery_incomplete', error, reply: error };
}
