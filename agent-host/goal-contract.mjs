// The planner declares missing inputs. The host owns the tasks, permissions
// and edges, so parallel consumers share a single read-only specialist.
export const specialties = {
  continuity: '连续性核对', visual: '视觉参考核对', sound: '声音资料核对',
  facts: '事实核对', structure: '叙事结构分析',
};

// Scheduling instructions belong to the graph, never to manuscript QA.
export function requestedEdges(request, tasks) {
  const edges = new Map();
  const source = request.replace(/「[^」]*」|“[^”]*”/gu, '□');
  const link = (target, parent) => {
    if (!target || !parent) throw Error('请按用户指定的任务名称和 ID 核对前置依赖');
    if (!edges.has(target)) edges.set(target, new Set());
    edges.get(target).add(parent.id);
  };
  for (const [, id, list] of source.matchAll(/([a-zA-Z][\w-]*)\s*[（(][^()（）\n]*?\bdependsOn\s*必须(?:同时)?包含\s*([a-zA-Z][\w-]*(?:\s*(?:和|与|及|、)\s*[a-zA-Z][\w-]*)*)/gu)) {
    for (const name of list.split(/\s*(?:和|与|及|、)\s*/u)) {
      link(tasks.find(t => t.id === id), tasks.find(t => t.id === name));
    }
  }
  for (const [, clause, name] of source.matchAll(/(?:^|[。；\n])([^。；\n]{1,160}?)必须在《?([^《》。，；\n]{1,50}?)》?完成后(?:才|再)?执行/gu)) {
    const children = tasks.filter(t => t.title && (clause.trim().startsWith(t.title) || clause.trim().startsWith('《' + t.title + '》')));
    const parents = tasks.filter(t => t.title === name.trim() || t.id === name.trim());
    if (children.length && (children.length !== 1 || parents.length !== 1)) {
      throw Error('请明确前置任务《' + name.trim() + '》及其唯一的下游负责人');
    }
    if (children.length) link(children[0], parents[0]);
  }
  return edges;
}

export function assignSpecialists(tasks, request = '') {
  const edges = requestedEdges(request, tasks);
  const shared = new Map();
  const ids = new Set(tasks.map(t => t.id));
  const helpers = [];
  const plan = tasks.map(({ assistance = [], ...task }, index) => {
    const dependencies = new Set(task.dependsOn);
    if (dependencies.size !== (task.dependsOn?.length ?? 0)) throw Error('请去掉重复依赖');
    for (const parent of edges.get(tasks[index]) || []) dependencies.add(parent);
    const brief = [task.instruction, ...(task.acceptance?.checks || []).filter(c => typeof c === 'string'), ...userCriteria(request, task, false).map(c => c.instruction)]
      .join('。').replace(/「[^」]*」|“[^”]*”|『[^』]*』|"[^"]*"/gu, '□');
    for (const [, names] of brief.matchAll(/(?:^|[，,。；;\s])(?:请)?(?:依据|基于|根据|沿用|使用|汇总|对照|综合)\s*(《[^》\n]+》(?:[、，,和及与 \t]+《[^》\n]+》)*)/gu)) {
      for (const [, title] of names.matchAll(/《([^》]+)》/gu)) {
        const matches = tasks.filter(t => t.title?.trim() === title.trim());
        if (matches.length === 1 && matches[0].id !== task.id) dependencies.add(matches[0].id);
      }
    }
    for (const { specialty, question } of assistance) {
      if (!Object.hasOwn(specialties, specialty) || !question?.trim() || question.length > 500) throw Error('请明确协助专长与待核对的问题');
      const key = JSON.stringify([specialty, question.trim()]);
      if (!shared.has(key)) {
        if (tasks.length + helpers.length >= 16) throw Error('协助任务超出工程上限，请合并同类问题后重新分工');
        let n = helpers.length + 1;
        while (ids.has('assist_' + n)) n++;
        const id = 'assist_' + n;
        ids.add(id);
        shared.set(key, id);
        helpers.push({ id, kind: 'analysis', title: specialties[specialty],
          instruction: specialties[specialty] + '。只读检查项目资料，给出依据和未核实项。待核对的问题：' + question.trim() });
      }
      dependencies.add(shared.get(key));
    }
    return dependencies.size ? { ...task, dependsOn: [...dependencies] } : task;
  });
  const graph = [...helpers, ...plan];
  const byId = new Map(graph.map(t => [t.id, t]));
  const visiting = new Set(), done = new Set();
  function visit(task) {
    if (done.has(task.id)) return;
    if (visiting.has(task.id)) throw Error('计划中的成果循环等待，请拆出共享依据后再派工：《' + task.title + '》');
    visiting.add(task.id);
    for (const id of task.dependsOn || []) {
      const parent = byId.get(id);
      if (!parent) throw Error('《' + task.title + '》缺少指定的上游任务 ' + id);
      visit(parent);
    }
    visiting.delete(task.id);
    done.add(task.id);
  }
  graph.forEach(visit);
  return graph;
}

const cardKinds = { 文本卡: 'text', 文字卡: 'text', markdown卡: 'markdown', 分镜卡: 'script' };
const listItem = /^\s*(?:[-*•](?:\s*\[[ xX]\])?|\d+[.)、）]|[一二三四五六七八九十]+、|[（(][一二三四五六七八九十\d]+[）)])\s*(.+)$/u;

// Match draftClauses in goal_supplement.go. A quoted example may span
// multiple sentences or lines and can itself contain card titles.
function* draftClauses(request, separators = '。；;\n') {
  const pairs = { '《': '》', '「': '」', '『': '』', '“': '”', '"': '"' };
  const ends = [];
  let start = 0;
  for (let i = 0; i < request.length; i++) {
    const c = request[i];
    if (ends.at(-1) === c) ends.pop();
    else if (pairs[c]) ends.push(pairs[c]);
    else if (!ends.length && separators.includes(c)) {
      yield request.slice(start, i);
      start = i + 1;
    }
  }
  if (!ends.length) yield request.slice(start);
}

// Only short deliverable labels in a manifest act as untyped headings.
// Never infer a card type or create work from a description alone.
function bareDeliverables(clause, listed) {
  const labels = clause.split(/[、，,]/u).map(s => s.trim().replace(/^\*\*(.+)\*\*$/u, '$1'));
  if (!listed && labels.length < 2) return [];
  if (!labels.every(s => /^[\p{L}\p{N} ·_-]{2,40}$/u.test(s) &&
    /(?:方案|大纲|分镜表|镜头表|时间表|清单|文案|脚本|旁白稿|台词稿|设定集|设计稿|故事板|剧本|梗概|人物小传|分场表|提示词)$/u.test(s) &&
    !/^(?:请|参考|备注|说明|例如|包含|使用|保留|提供|交付|无需|每份|每张)|必须|不得|需要|不要|禁止|可以|或是|或者|[一两二三四五六七八九十0-9]份|分别|各自|文本卡|文字卡|分镜卡|Markdown\s*卡/iu.test(s))) return [];
  return labels;
}

// The same evidence is consumed at admission and by each independent reviewer.
const commission = /^\s*(?:请)?(?:另请|另外|另|再|并|还需|同时)?(?:单独)?(?:新建|创建|增加|新增|补充|交付|输出)\s*(?:一张|一份)?\s*(文本卡|文字卡|markdown\s*卡|分镜卡)\s*[:：]?\s*《([^《》]+)》\s*(?:[:：]\s*(.+))?\s*$/isu;

function requirements(request, unscoped) {
  const result = [];
  let section, parent, plainList = false, awaitingItem = false;
  for (const line of draftClauses(request, '\n')) {
    const header = /^\s*(?:#{1,6}\s+)?(验收标准|验收要求|必验项|Acceptance criteria|交付物|交付卡片|成果清单|交付清单)\s*(?:[:：]\s*(.*))?$/iu.exec(line);
    const item = listItem.exec(header?.[2] ?? line);
    const indent = line.match(/^\s*/u)[0].replace(/\t/gu, '    ').length;
    if (parent && line.trim() && (header || indent <= parent.indent ||
        /^\s*#{1,6}\s/u.test(line) || /^(?:文本卡|文字卡|markdown\s*卡|分镜卡)\s*[:：]?\s*《/iu.test(item?.[1] ?? line.trim()))) parent = undefined;
    const nested = parent && indent > parent.indent;
    if (header) {
      section = /^(交付|成果)/u.test(header[1]) ? 'output' : 'check';
      awaitingItem = !header[2]?.trim();
      plainList = awaitingItem;
    } else if (!line.trim()) {
      if (!awaitingItem) plainList = false;
      continue;
    } else if (!nested && !item && (!plainList || /^\s*(?:#|背景|参考|备注|执行方式|分工|补充说明|注意事项|创作方式|操作要求|交付方式|说明)[^。\n]{0,12}[:：]|^\s*#{1,6}\s/u.test(line))) {
      section = undefined;
      plainList = false;
    } else if (item) plainList = false;
    const clause = (item?.[1] ?? (header ? header[2] ?? '' : line)).trim();
    if (!clause) continue;
    awaitingItem = false;
    const global = /^(?:每张卡片?|每份交付物|所有卡片|全部交付物)(?:都)?[:：]?\s*((?:必须|不得|禁止|需|应).+)$/u.exec(clause);
    const globalLabel = /^(?:每张卡片?|每份交付物|所有卡片|全部交付物)(?:都)?[:：]\s*(.+)$/u.exec(clause);
    if (global || globalLabel) {
      result.push({ global: true, instruction: (global || globalLabel)[1] });
      continue;
    }
    if (nested) {
      for (const title of parent.titles) result.push({ title, instruction: clause });
      continue;
    }
    const scoped = /^(?:(文本卡|文字卡|markdown\s*卡|分镜卡)\s*[:：]?\s*)?《([^》]+)》\s*[:：]\s*(.+)$/isu.exec(clause);
    if (scoped) {
      if (section) parent = { indent, titles: [scoped[2].trim()] };
      result.push({ title: scoped[2].trim(), kind: cardKinds[scoped[1]?.replace(/\s/gu, '').toLowerCase()], instruction: scoped[3], manifest: section === 'output', required: Boolean(section) });
      continue;
    }
    if (!section && unscoped) {
      const parts = [...draftClauses(line)];
      if (parts.some(part => commission.test(part))) unscoped.push(...parts.filter(part => !commission.test(part)));
      else unscoped.push(line);
    }
    if (section === 'output') {
      // In a manifest, a typed label or an explicit heading with a brief
      // identifies a card even when the writer omits book-title brackets.
      const typed = /^(文本卡|文字卡|markdown\s*卡|分镜卡)(?:\s*[:：]\s*|\s+)([^《》：:、，,。；;]{1,80})(?:\s*[:：]\s*(.+))?$/isu.exec(clause);
      const heading = /^(?!文本卡|文字卡|markdown\s*卡|分镜卡|备注|参考|说明|背景)([^《》：:、，,。；;]{1,40})\s*[:：]\s*(.+)$/isu.exec(clause);
      const label = (typed?.[2] ?? heading?.[1])?.trim().replace(/^\*\*(.+)\*\*$/u, '$1');
      if (label && !/^(?:需要|必须|不要|请|禁止|不必|至少|最多|要求|每张|每份|所有|全部)/u.test(label)) {
        parent = { indent, titles: [label] };
        result.push({ title: label, kind: cardKinds[typed?.[1].replace(/\s/gu, '').toLowerCase()],
          instruction: typed?.[3] ?? heading?.[2], manifest: true, required: true });
        continue;
      }
      const titles = bareDeliverables(clause, item);
      if (titles.length) {
        parent = { indent, titles };
        for (const title of titles) result.push({ title, required: true, manifest: true });
        continue;
      }
      // A type applies until the next explicit type. Stop at prose so a
      // reference title inside a brief cannot become another required card.
      const entry = /(?:^|[、，,和及与；; \t]+)\s*(?:(文本卡|文字卡|markdown\s*卡|分镜卡)\s*[:：]?\s*)?《([^》]+)》/iuy;
      let kind, match;
      const before = result.length;
      while ((match = entry.exec(clause))) {
        if (match[1]) kind = cardKinds[match[1].replace(/\s/gu, '').toLowerCase()];
        result.push({ title: match[2].trim(), kind, manifest: true, required: true });
      }
      if (before === result.length) unscoped?.push(line);
      else parent = { indent, titles: result.slice(before).map(rule => rule.title) };
      continue;
    }
    if (section === 'check') result.push({ instruction: clause });
  }
  for (const clause of draftClauses(request)) {
    const one = commission.exec(clause);
    if (one) result.push({ commissioned: true, required: true, title: one[2].trim(), kind: cardKinds[one[1].replace(/\s/gu, '').toLowerCase()], instruction: one[3] });
  }
  return result;
}

// A single storyboard can still have sibling deliverables. Keep whole-film
// constraints but leave scoped lists to the assigned reviewer.
export function storyboardScope(request, task, singleBoard, sharedPlan) {
  if (singleBoard && !sharedPlan) return request;
  const lines = [];
  if (singleBoard) requirements(request, lines);
  const remaining = lines.flatMap(line => [...draftClauses(line)])
    .filter(line => !/^(?:\s*)(?:请)?(?:另外|另|再|并|同时)?(?:单独)?(?:新建|创建|增加|新增|补充|交付|输出)\s*(?:一张|一份)?\s*(?:文本卡|文字卡|markdown\s*卡)/iu.test(line));
  if (!singleBoard) remaining.push(task.instruction);
  const scoped = userCriteria(request, task, false).map(c => c.instruction);
  return [...new Set([...remaining, ...scoped, ...(task.acceptance?.checks || [])].filter(Boolean))].join('。') || task.instruction;
}

export function unscopedBrief(request) {
  const lines = [];
  requirements(request, lines);
  return lines.join('\n');
}

export function unassignedCriteria(request, outputs) {
  return requirements(request).filter(rule => rule.instruction && !rule.title && !rule.global &&
    !outputs.some(t => assigned(t, rule.instruction))).map(rule => rule.instruction);
}

function assigned(task, instruction) {
  return task.acceptance?.checks?.some(c => (c.instruction ?? c).trim() === instruction);
}

export function userCriteria(request, task, single) {
  const result = new Set();
  for (const { title, global, instruction } of requirements(request || '')) {
    if (instruction && (title ? title === task.title?.trim() : global || single || assigned(task, instruction))) result.add(instruction);
  }
  return [...result].map((instruction, i) => ({ id: 'user-' + (i + 1), required: true, fromUser: true, instruction }));
}

// Only add new prose cards with explicit titles, types and individual briefs.
// Unscoped lists, media generation and edits to existing work stay with the planner.
export function completeNamedDrafts(request, tasks) {
  const result = [...tasks];
  const rules = requirements(request);
  const drafts = rules.filter(r => (r.manifest || (r.commissioned && r.instruction)) && ['text', 'markdown'].includes(r.kind));
  const manifest = /^\s*(?:请)?(?:新建|创建|交付|输出)(?:以下)?(文本卡|文字卡|Markdown卡)\s*[:：]\s*(《[^》\n]+》(?:[、，,和及与 \t]+《[^》\n]+》)*)[。 \t]*$/u;
  for (const line of draftClauses(request, '\n')) {
    const match = manifest.exec(line.trim());
    if (!match) continue;
    const [, label, names] = match;
    const kind = label === 'Markdown卡' ? 'markdown' : 'text';
    for (const [, raw] of names.matchAll(/《([^》]+)》/gu)) {
      drafts.push({ title: raw.trim(), kind });
    }
  }
  for (const { title, kind } of drafts) {
    const existing = result.filter(t => t.title?.trim() === title);
    if (existing.length === 1 && existing[0].kind === kind) continue;
    const checks = [...new Set(rules.filter(r => r.title === title && r.instruction).map(r => r.instruction.trim()).filter(Boolean))];
    const label = kind === 'markdown' ? 'Markdown卡' : '文本卡';
    if (rules.filter(r => r.commissioned && r.title === title).length > 1 ||
        existing.length || !title || [...title].length > 80 || !checks.length || checks.length > 8 ||
        checks.some(c => [...c].length > 300) || result.length >= 16 ||
        /(?:无需|不要|禁止|取消|改为|替换|覆盖|原卡|已有卡|仅规划|不写入|先别|暂不|不得|不再|不允许|仅限|只需|只要|只做|只读|如果|假如|例如|举例|示例|仅审|只审|do not|don't|review only)/iu.test(request) ||
        tasks.some(t => t.targetNodeId)) {
      throw Error('请核对并补齐用户指定的' + label + '《' + title + '》后再提交计划');
    }
    let n = 1;
    while (result.some(t => t.id === 'draft_' + n)) n++;
    result.push({ id: 'draft_' + n, title, kind, instruction: checks.join('。'), acceptance: { checks } });
  }
  return result;
}

export function verifyCoverage(request, tasks) {
  const outputs = tasks.filter(t => t.kind !== 'analysis' && t.deliverToCanvas !== false);
  const intent = request.replace(/「[^」]*」|“[^”]*”|『[^』]*』|"[^"]*"|《[^》]*》/gu, '□');
  if (/(?:^|[。；，,\n])\s*(?:请)?(?:(?:只|仅)(?:做|交付|输出|需要)文[字本]|(?:不要|禁止|不|无需)(?:实际)?生成(?:任何)?媒体)/u.test(intent) &&
      tasks.some(t => ['image', 'video', 'audio'].includes(t.kind))) {
    throw Error('用户限制了媒体生成，请移除生成任务，只安排文字成果或资料核对');
  }
  if (/(?:^|[，,。；;\n])\s*(?:请)?(?:在画布上)?(?:只|仅)?(?:交付|制作|输出|新建|创建|提供)(?:一|1)(?:张|份)(?:可编辑的?)?(?:结构化)?分镜表/u.test(intent) &&
      outputs.filter(t => t.kind === 'script').length !== 1) throw Error('用户要求一张分镜表，请用一个 script 任务交付');

  const drafts = outputs.filter(t => ['text', 'markdown', 'script'].includes(t.kind));
  for (const { title, kind, instruction, required, global } of requirements(request)) {
    if (title) {
      const owners = outputs.filter(t => t.title?.trim() === title && (!kind || kind === t.kind));
      if (required && owners.length !== 1) throw Error('计划缺少或重复分配了交付物《' + title + '》，请核对名称和类型');
    } else if (instruction && !global && drafts.length && outputs.length > 1 && !outputs.some(t => assigned(t, instruction))) {
      throw Error('验收项未分配，请逐字写入负责该项的任务 acceptance.checks：' + instruction);
    }
  }
  // Quantities after a conjunction share the first verb, but quoted
  // examples, alternatives and later instructions are separate scopes.
  const prefix = /(?:^|[，,。；;！!?？\n])\s*(?:请)?(?:在画布上)?(分别|单独|独立|创建|新建|交付|输出|提供|制作|需要|给我|只交付|仅输出|共)\s*(共计|一共|恰好|共|正好)?\s*/gu;
  const card = /([1-9]\d?|[一二两三四五六七八九十])\s*张(?:独立的?|单独的?)?\s*(文本卡|文字卡|Markdown\s*卡|分镜卡)(?!或|到|至|左右|以内|以上)/iyu;
  const join = /\s*(?:以及|和|与|及|、|，|,)\s*/yu;
  for (const match of intent.matchAll(prefix)) {
    const counts = new Map();
    card.lastIndex = match.index + match[0].length;
    let item;
    while ((item = card.exec(intent))) {
      const [, raw, label] = item;
      const kind = cardKinds[label.replace(/\s/gu, '').toLowerCase()];
      const n = Number(raw) || '零一二三四五六七八九十'.indexOf(raw.replace('两', '二'));
      counts.set(kind, { label, count: (counts.get(kind)?.count ?? 0) + n });
      join.lastIndex = card.lastIndex;
      if (!join.test(intent)) break;
      card.lastIndex = join.lastIndex;
    }
    const exact = match[2] || ['只交付', '仅输出', '共'].includes(match[1]);
    for (const [kind, { label, count }] of counts) {
      const actual = outputs.filter(t => t.kind === kind).length;
      if (actual < count || (exact && actual !== count)) throw Error('请将' + count + '张' + label + '分别安排任务，当前计划有' + actual + '张');
    }
  }
}
