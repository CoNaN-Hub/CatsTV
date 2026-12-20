import { storyboardInputs } from './storyboard-links.mjs';
import { reviewInstructions } from './goal-review-policy.mjs';
import { isProjectNote } from './project-memory.mjs';
import { documentText, evidenceText, matchWindow, terms } from './studio-evidence.mjs';

const numerals = '(?:\\d{1,6}|[零〇一二两三四五六七八九十百千]{1,10})';
const separator = '(?:[-~–—至到、,和及与]|或者?|还是|and|to|or)';
const list = numerals + '(?:\\s*(?:个?镜头?\\s*)?' + separator + '\\s*(?:(?:第|镜头?|shots?)\\s*)?#?' + numerals + ')*';
// Require a shot marker. A duration, asset number, or "生成 40 镜" count is not a locator.
const shotRequest = new RegExp('第\\s*(' + list + ')\\s*个?镜头?|(?:镜头?|\\bshots?\\b)\\s*[:#]?\\s*(' + list + ')', 'giu');
const shotToken = new RegExp(numerals, 'gu');

function numberOf(value) {
  if (/^\d+$/.test(value)) return Number(value);
  let total = 0, next = 0;
  for (const digit of value.replaceAll('两', '二').replaceAll('〇', '零')) {
    const unit = { 十: 10, 百: 100, 千: 1000 }[digit];
    if (unit) { total += (next || 1) * unit; next = 0; }
    else next = next * 10 + '零一二三四五六七八九'.indexOf(digit);
  }
  return total + next;
}

function shotRanges(query) {
  const ranges = [];
  for (const match of query.matchAll(shotRequest)) {
    const expression = match[1] || match[2];
    if (match[2]) {
      const after = query.slice(match.index + match[0].length);
      if (/^\s*(?:秒|分钟|毫秒|帧|张|幅|个|镜|组|套|段|次|万|[.:]\d|(?:s|sec(?:onds?)?|mins?|ms|fps|k|p)\b)/iu.test(after)) continue;
      // A Chinese numeral inside a word ("镜头一致") is not a label.
      if (/\p{Script=Han}$/u.test(expression) && /^(?!的)\p{Script=Han}/u.test(after)) continue;
    }
    const offset = match.index + match[0].indexOf(expression);
    let previous, end = 0;
    for (const token of expression.matchAll(shotToken)) {
      const number = numberOf(token[0]);
      const range = previous && /[-~–—至到]|to/i.test(expression.slice(end, token.index));
      const start = range ? ranges.pop().start : offset + token.index;
      const from = range ? previous : number;
      previous = number;
      end = token.index + token[0].length;
      ranges.push({ start, end: offset + end, min: Math.min(from, number), max: Math.max(from, number) });
    }
  }
  return ranges;
}

function isNamed(query, label) {
  if (typeof label !== 'string' || !label.trim()) return false;
  const name = label.normalize('NFKC').trim().toLowerCase();
  if (name.length < 2 || /^\d+$/.test(name)) return false;
  const index = query.indexOf(name);
  return index >= 0 && !(/[a-z0-9_-]$/.test(name) && /[a-z0-9_-]/.test(query.charAt(index + name.length)))
    && !(/^[a-z0-9_-]/.test(name) && /[a-z0-9_-]/.test(query.charAt(index - 1)));
}

export function storyboardRows(node) {
  const rows = node?.metadata?.storyboard?.rows;
  if (!Array.isArray(rows)) return [];
  // Keep the JSON Pointer index of every valid row even on a partially damaged board.
  return rows.some(row => !row) ? rows.map(row => row || {}) : rows;
}

// Track the text between locators so a comparison, a protected shot or an
// alternative cannot silently enlarge an edit. The read projection keeps all.
function constrainEdits(query, markers) {
  const groups = [];
  const gap = (start, end) => query.slice(start, end).replace(/^\s*个?镜头?/u, '')
    .replace(/(?:第|镜头?|\bshots?)\s*[:#]?\s*$/iu, '').trim();
  let previous = 0;
  for (const marker of markers.sort((a, b) => a.start - b.start)) {
    const between = gap(previous, marker.start);
    if (groups.length && /^(?:或者?|还是|or)$/iu.test(between)) return true;
    if (groups.length && /^(?:和|与|及|、|and)$/iu.test(between)) groups.at(-1).markers.push(marker);
    else groups.push({ start: marker.start, markers: [marker] });
    previous = marker.end;
    groups.at(-1).end = previous;
  }
  const exclude = '(?:不(?:要|许|得|用|能)?|别|禁止|无需|避免)(?:再|去)?(?:改动|修改|更改|更新|调整|替换|碰|改|动)';
  const protectBefore = new RegExp('(?:保留|保护|跳过|忽略|排除|除了?|' + exclude + ')$', 'u');
  const protectAfter = new RegExp('^(?:都|也|全部|继续)?(?:保持(?:原样|不变|一致|现状)|不变|' + exclude + ')(?:$|[，,。；;！!\\s])', 'u');
  const referenceBefore = /(?:参考|参照|对照|对比|模仿|照着|仿照|看齐|[改换调][成为])$/u;
  const referenceAfter = /^(?:仅|只)?(?:[做作](?:为)?|用作|为)(?:对照|参考|基准|例子)/u;
  const englishBefore = /(?:(?:do not|don't|never)\s+(?:edit|change|modify)|\b(?:leave|preserve|keep|except|skip|like|match|reference))$/iu;
  const englishAfter = /^(?:as (?:a )?reference|unchanged|untouched)\b/iu;
  for (const [index, group] of groups.entries()) {
    const left = gap(groups[index - 1]?.end || 0, group.start);
    const right = gap(group.end, groups[index + 1]?.start);
    if (protectBefore.test(left) || protectAfter.test(right) || referenceBefore.test(left) || referenceAfter.test(right) ||
        englishBefore.test(left) || englishAfter.test(right)) {
      for (const marker of group.markers) marker.excluded = true;
    }
  }
  return false;
}

// A constraint for an already authorized edit, never an authorization. Only
// structured locators from userText can request a row. Selections may disambiguate
// a number but text similarity, neighbor rows, and card instructions never can.
export function resolveStudioScope(canvas, userText, selectedNodeIds = []) {
  const nodes = Array.isArray(canvas?.nodes) ? canvas.nodes.filter(n => n && !n.deletedAt && !n.hidden) : [];
  const connections = Array.isArray(canvas?.connections) ? canvas.connections.filter(Boolean) : [];
  const target = locateScenes(nodes, connections, { memoryQuery: reviewInstructions(String(userText ?? '')), selectedNodeIds, edit: true });
  const { scenes, byId, requested, ambiguous, missing, mentioned } = target;
  const mentionedNodeIds = [...mentioned].filter(id => byId.has(id));
  const result = { requested, ambiguous, missing, rows: [], mentionedNodeIds };
  if (!requested || ambiguous || missing) return result;
  const otherBindings = new Set(scenes.filter(scene => !scene.requested).flatMap(scene => scene.bound));
  for (const { board, row, number } of scenes.filter(scene => scene.requested)) {
    const imageNodeId = byId.get(row.imageNodeId)?.type === 'image' ? row.imageNodeId : undefined;
    const videoNodeId = byId.get(row.videoNodeId)?.type === 'video' ? row.videoNodeId : undefined;
    result.rows.push({ boardId: board.id, rowId: row.id, number,
      ...(imageNodeId ? { imageNodeId } : {}), ...(videoNodeId ? { videoNodeId } : {}),
      sharedImage: otherBindings.has(imageNodeId), sharedVideo: otherBindings.has(videoNodeId) });
  }
  return result;
}

// Free-text matches are read candidates, not a target selection or write scope.
function findStoryBeats(scenes, scoped, wanted, warnings) {
  if (wanted.size < 2) return;
  let best = 1, candidates = [];
  for (const scene of scenes) {
    if (!scoped.has(scene.board.id)) continue;
    const row = scene.row;
    const body = [row.plotDescription, row.dialogue, row.narrativeIntent, row.camera, row.continuityOut,
      row.imageGenerationPrompt, row.videoMotionPrompt].filter(Boolean).join(' ');
    const { score } = matchWindow(body, wanted);
    if (score > best) { best = score; candidates = [scene]; }
    else if (score === best && score > 1) candidates.push(scene);
  }
  if (candidates.length > 1) warnings.push('描述匹配多处，仅列候选，需核对原行。');
  for (const scene of candidates.slice(0, 4)) {
    scene.match = true;
    scene.candidate = true;
  }
}

function locateScenes(nodes, connections, { memoryQuery = '', selectedNodeIds = [], references = [], attachments = [], edit = false }) {
  const input = String(memoryQuery ?? '').normalize('NFKC').slice(0, 8000);
  const mentioned = new Set(Array.from(input.matchAll(/@\[node:([^\]\n]+)\]/g), m => m[1]));
  const explicit = new Set(mentioned);
  const query = input.replace(/@\[node:[^\]\n]+\]/g, '').toLowerCase();
  const selected = new Set(selectedNodeIds);
  const assets = new Set(references?.filter(r => r?.kind === 'asset' && r.id).map(r => r.id));
  const resources = new Set(attachments?.map(a => a?.resourceId).filter(Boolean));
  const byId = new Map(nodes.map(node => [node.id, node]));
  const warnings = [];
  const named = new Map();
  for (const node of nodes) {
    const meta = node.metadata || {};
    if (isNamed(query, node.id) || assets.has(meta.assetId) || resources.has(meta.resourceId)) explicit.add(node.id);
    if (isNamed(query, node.title)) {
      if (!named.has(node.title)) named.set(node.title, []);
      named.get(node.title).push(node.id);
    }
  }
  for (const matches of named.values()) {
    if (matches.length === 1) explicit.add(matches[0]);
  }
  let missing = false, ambiguous = false;
  for (const id of explicit) if (!byId.has(id)) { missing = true; warnings.push('未找到点名节点 ' + id); }
  const boards = nodes.filter(node => node.type === 'script');
  const byMention = boards.filter(board => mentioned.has(board.id));
  const directlyNamed = byMention.length ? byMention : boards.filter(board => explicit.has(board.id));
  const cited = boards.filter(board => storyboardRows(board).some(row => mentioned.has(row.imageNodeId) || mentioned.has(row.videoNodeId)));
  const scope = directlyNamed.length ? directlyNamed : cited.length ? cited : boards.filter(board => selected.has(board.id));
  const scoped = new Set((scope.length ? scope : boards).map(board => board.id));
  const ranges = shotRanges(query);
  const markers = [...ranges];
  for (const match of query.matchAll(/(?:最后一|末)个?镜头?|\blast shot\b|首镜|\bfirst shot\b/gu)) {
    markers.push({ start: match.index, end: match.index + match[0].length, edge: /^首|^first/u.test(match[0]) ? 'first' : 'last' });
  }
  const numbered = markers.length > 0;
  const namedRows = new Set();
  for (const board of boards) for (const row of storyboardRows(board)) {
    if (namedRows.has(row.id) || !isNamed(query, row.id)) continue;
    namedRows.add(row.id);
    const id = row.id.normalize('NFKC').trim().toLowerCase();
    const start = query.indexOf(id);
    markers.push({ start, end: start + id.length, rowId: row.id });
  }
  if (edit) ambiguous = constrainEdits(query, markers);
  const active = markers.filter(marker => !marker.excluded);
  const excluded = markers.filter(marker => marker.excluded);
  const boundary = active.some(marker => marker.edge);
  const anchors = new Set([...explicit, ...selected]);
  const inputs = storyboardInputs(nodes.map(node => {
    const board = node.type === 'script' && node.metadata?.storyboard;
    if (!board || !Array.isArray(board.rows)) return node;
    const rows = storyboardRows(node);
    return rows === board.rows ? node : { ...node, metadata: { ...node.metadata, storyboard: { ...board, rows } } };
  }), connections);
  const scenes = [];
  const rowBound = new Set();
  for (const board of boards) {
    const rows = storyboardRows(board);
    const ids = rows.map(row => row.id).filter(Boolean);
    const duplicate = new Set(ids).size !== ids.length;
    rows.forEach((row, index) => {
      if (!board.metadata.storyboard.rows[index]) return;
      const refs = [...(inputs.get(board.id)?.get(row.id) || [])];
      const bound = [row.imageNodeId, row.videoNodeId, ...refs].filter(Boolean);
      for (const id of bound) rowBound.add(id);
      const number = Number.isSafeInteger(row.shotNumber) ? row.shotNumber : row.shotNumber == null ? index + 1 : undefined;
      const matches = marker => marker.rowId ? marker.rowId === row.id : marker.edge ? index === (marker.edge === 'first' ? 0 : rows.length - 1)
        : number >= marker.min && number <= marker.max;
      const requested = scoped.has(board.id) && active.some(matches) && !excluded.some(matches);
      const linkedRow = bound.some(id => anchors.has(id));
      const match = requested || (!numbered && linkedRow);
      if (requested && duplicate) ambiguous = true;
      if (requested && (!row.id || !board.id || !Number.isSafeInteger(row.shotNumber))) missing = true;
      scenes.push({ board, row, index, refs, number, requested, match, bound });
    });
  }
  let matched = scenes.filter(scene => scene.requested);
  if (!directlyNamed.length && scoped.size > 1) {
    const chosen = matched.filter(scene => scene.bound.some(id => explicit.has(id)));
    const narrowed = chosen.length ? chosen : matched.filter(scene => scene.bound.some(id => selected.has(id)));
    if (narrowed.length) {
      const boards = new Set(narrowed.map(scene => scene.board));
      for (const scene of matched) if (!boards.has(scene.board)) scene.requested = scene.match = false;
      matched = matched.filter(scene => scene.requested);
    }
  }
  for (const { min, max } of ranges.filter(range => !range.excluded)) {
    const found = new Set(matched.filter(s => s.number >= min && s.number <= max).map(s => s.number));
    if (found.size < max - min + 1) {
      missing = true;
      warnings.push('未找到' + (min === max ? '镜' + min : '全部镜号 ' + min + '–' + max));
    }
  }
  if (active.length && !matched.length) { missing = true; warnings.push('未找到对应分镜行'); }
  ambiguous ||= new Set(matched.map(s => s.number)).size !== matched.length ||
      (boundary && new Set(matched.map(s => s.board)).size > 1) || byId.size !== nodes.length;
  if (ambiguous) warnings.push('镜号或节点不唯一，先核对分镜板和行，无法区分时请用户确认。');
  return { byId, query, selected, explicit, anchors, named, warnings, boards, scoped, scenes, rowBound,
    requested: markers.length > 0, ambiguous, missing, mentioned };
}

export function focusCanvas(nodes, connections, options) {
  const target = locateScenes(nodes, connections, options);
  const { byId, query, selected, explicit, anchors, named, warnings, boards, scoped, scenes, rowBound } = target;
  const wanted = terms(query);
  if (!target.requested && !scenes.some(scene => scene.match)) findStoryBeats(scenes, scoped, wanted, warnings);
  const linked = new Set();
  const hints = [];
  const outputs = new Set();
  for (const [i, scene] of scenes.entries()) {
    if (!scene.match) continue;
    const { board, row, bound } = scene;
    for (const other of [scenes[i - 1], scenes[i + 1]]) if (other?.board === board && !other.match) other.neighbor = true;
    for (const id of bound) linked.add(id);
    if (row.imageNodeId) outputs.add(row.imageNodeId);
    if (row.videoNodeId) outputs.add(row.videoNodeId);
    if (Array.isArray(row.characters)) for (const actor of row.characters) hints.push(actor?.characterName);
    hints.push(row.plotDescription);
  }
  // Generic duplicate titles (such as "首帧") must not turn the whole board
  // into explicitly named nodes. Prefer direct IDs and the actual row binding.
  for (const matches of named.values()) {
    if (matches.length < 2 || matches.some(id => anchors.has(id) || linked.has(id))) continue;
    warnings.push('同名节点不唯一，请核对 ' + matches.slice(0, 4).join('、'));
    for (const id of matches.slice(0, 4)) linked.add(id);
  }
  const rootIds = new Set([...anchors, ...linked]);
  function link(a, b) {
    if (rootIds.has(a) && b) linked.add(b);
    if (rootIds.has(b) && a) linked.add(a);
  }
  for (const edge of connections) {
    if (!String(edge.toHandleId || '').startsWith('row:')) link(edge.fromNodeId, edge.toNodeId);
  }
  for (const node of nodes) {
    const meta = node.metadata;
    link(node.id, meta?.generatedFromNodeId);
    if (Array.isArray(meta?.referenceAssetNodeIds)) for (const id of meta.referenceAssetNodeIds) link(node.id, id);
    if (Array.isArray(meta?.assetBindings)) for (const binding of meta.assetBindings) link(node.id, binding?.nodeId);
  }
  for (const id of new Set([...anchors, ...linked])) {
    const node = byId.get(id);
    if (node) hints.push(node.title, node.metadata?.characterName);
  }
  const priority = id => explicit.has(id) ? 4 : selected.has(id) ? 3 : outputs.has(id) ? 2 : linked.has(id) ? 1 : 0;
  const documents = nodes.filter(node => !['image', 'video', 'audio', 'script'].includes(node.type) && !isProjectNote(node)).map(node => {
    const text = documentText(node);
    const { start, score } = matchWindow(text, wanted);
    return { node, text, start, score, rank: priority(node.id) };
  }).sort((a, b) => b.rank - a.rank || b.score - a.score);
  // Limit excerpts to the current selections. They only rank existing notes.
  const passages = documents.filter(doc => doc.rank >= 3).slice(0, 3).map(({ text, start }) => text.slice(start, start + 160));
  const memoryHints = evidenceText([...passages, ...hints].filter(Boolean).join(' ')).slice(0, 1200);
  return { byId, explicit, selected, linked, scenes, rowBound, boards, documents, warnings, memoryHints, priority, outputs };
}
