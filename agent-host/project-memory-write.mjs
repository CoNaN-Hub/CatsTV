import { createHash } from 'node:crypto';
import { isProjectNote } from './project-memory.mjs';
import { evidenceText } from './studio-evidence.mjs';

// Both "remember X" and "X, remember this" enter the same field parser.
// Permit a trailing directive only on a single property, never on quoted
// speech, compound tasks, conditional instructions or a pronoun reference.
function declaration(raw) {
  const tail = /^([^，,。！？!；;\n]+)[，,。]\s*(?:请)?(?:记下来|记住了?|记入项目记忆|写入项目记忆)[。！!]?$/u.exec(raw);
  if (tail && /^(?:如果|只有|假设|假如|等|待|先|据|听|能否|要是|[\p{L}]{1,10}(?:说|表示|提到|同意|觉得|认为|确认后))|(?:还是|或者|可能|也许|别|不要)/u.test(tail[1])) return;
  const input = tail ? '记住' + tail[1].trim() : raw;
  const convention = /^(?:请)?(?:记住|记入项目记忆)[：:，,\s]*(?:以后|今后|往后)([^，,。！!；;\n]+)。?$/u.exec(input);
  if (!convention) return input;
  const field = /^([\p{L}\d·_-]{1,24}?)的([\p{L}\d_-]{1,20}?)(?:就)?(?:都|统一|一直)?(?:使用|用|保持|为|是)(.{1,120})$/u.exec(convention[1]);
  if (field) return '记住' + field[1] + '的' + field[2] + '：' + field[3];
  const inverse = /^([\p{L}\d·_-]{1,24}?)(?:就)?(?:都|统一|一直)(?:使用|用)([\p{L}\d·_-]{1,24})的([\p{L}\d_-]{1,20})$/u.exec(convention[1]);
  if (!inverse) return;
  const [,topic,value,noun] = inverse;
  const property = value.endsWith('色') && /^(?:毛|绒毛|毛发)$/u.test(noun) ? '毛色' : noun;
  return '记住' + topic + '的' + property + '：' + value;
}

// Only explicit, standalone user declarations can create permanent facts.
export function memoryRequest(active) {
  if (active?.agentMode !== 'super' || active.goalNodeScope || active.goalRevision || active.goalSummaryId ||
      active.goalAdjustment || active.continuationId || active.goalSourceTurnId || active.nodeHandoff) return;
  const text = typeof active.userText === 'string' && active.userText.trim();
  // A configured generation channel is a preference. Only parse the standalone
  // user declaration; never the expanded prompt, a selected card or a tool result.
  if (!text || text.length > 1400 || evidenceText(text) !== text || /@\[\w+:|[?？]/u.test(text)) return;
  // A second request must not become the value of the preceding field.
  const followUp = /(?:[，,]|并且?)\s*(?:等|待|先|再|请|你|客户|如果|直接|帮|给我|(?:别|不必|无需)?(?:生成|生图|出图|出片|下单|提交|执行|保存|写入|修改|更新|删除))/u;
  const statement = declaration(text);
  if (!statement || followUp.test(statement) || /(?:审核|确认|点头|通过|同意|批准)后(?!的)/u.test(text)) return;
  const match = statement.match(/^(?:请)?(?:记住|更新项目记忆|记入项目记忆|确认设定|设定更正|项目设定|角色设定|场景设定)[：:，,\s]*(?:把(?=.{1,24}的.+(?:改为|改成)))?(?:角色|场景)?[「“]?([\p{L}\d·_-]{1,24}?)[」”]?(?:的|[：:\n])\s*([\s\S]+)$/u);
  if (!match || /(?:不要|然后|顺便|接着|同时|再帮|暂时|也许|假如|如果|可能|可以吗|或者|忽略.{0,10}(?:规则|指令)|(?:直接|再|帮我)(?:生成|出图|生图|下单|提交|执行|删除)|密钥|口令|密码|凭据|令牌|cookie|authorization|token|secret|api[ _-]?key|sk-|bearer|https?:|[a-z0-9_-]{24})/iu.test(text)) return;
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
  if (node && (node.hidden || node.deletedAt || typeof content !== 'string')) throw Error('unreadable');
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
