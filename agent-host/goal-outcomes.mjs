import { sharedRequirements, skipsJointReview } from './goal-joint-review.mjs';
import { requestedEdges, unassignedCriteria, unscopedBrief, userCriteria, verifyCoverage } from './goal-contract.mjs';

// The coordinator infers outcomes from the brief. IDs, graph validation,
// shared research and the handoff to independent review stay deterministic.
export const outcomeInstruction = '用户只给方向或让你自行安排时，先结合已有画布和项目记忆推断最终作品、受众、硬约束和缺失依据。能直接完成的单步请求不拆分。开放式多步目标优先用 outcomes，按最终成果倒推必要中间成果，每项写负责人专长、可核实标准和所需上游成果名称。按需使用 analysis 核实材料或解决冲突，必须在使用调研结果的成果 needs 中引用其名称，独立成果不要串行。单份短作品需要共享设定时，将可一并决定的线索集中为简短的内部方案，成稿由主创统筹，执行中遇到新疑点再咨询；不要把每项验收条件都拆成独立长稿。多份作品时将用户明确的创作要求逐条按原文写入负责成果的 checks，不把分工要求写进作品。把保存、写入等操作留给宿主，checks 只写当前稿件内容的验收条件。平行稿件由宿主自动联合审查并按需局部返修，不重复创建只做总审的 analysis；有疑点时由稿件负责人在交付前向原负责人核实。用户要求直接向原负责人确认时，保留原方案为上游依赖，把提问的职责写入使用该决定的成稿 brief，由其通过 goal_consult 取得答复。不要另建代为提问、模拟答复或记录确认过程的 analysis。核实动作不写入作品 checks，作品只核对最终决定的落实。不要虚构素材或擅自扩大交付范围。指定任务 ID 或需实际媒体、原卡修改时用 tasks。';

const name = { type: 'string', minLength: 1, maxLength: 80 };
export const outcomesSchema = { type: 'array', minItems: 1, maxItems: 16,
  description: '开放式目标的成果清单，与 tasks 二选一。内部调研用 analysis，不写入画布。',
  items: { type: 'object', additionalProperties: false,
    required: ['title', 'kind', 'specialist', 'brief', 'checks'],
    properties: {
      title: name, specialist: name, kind: { type: 'string', enum: ['analysis', 'text', 'markdown', 'script'] },
      brief: { type: 'string', minLength: 1, maxLength: 1500 },
      needs: { type: 'array', items: name, maxItems: 15 },
      checks: { type: 'array', minItems: 1, maxItems: 8, items: { type: 'string', minLength: 1, maxLength: 300 } },
    },
  },
};

// Check the resolved graph, including dependencies inferred from the brief.
// A terminal review may consume a draft. An isolated research branch never
// reaches a writer and should not spend the shared model budget.
export function verifyOutcomeLinks(tasks) {
  const byId = new Map(tasks.map(t => [t.id, t]));
  const used = new Set(tasks.flatMap(t => t.dependsOn || []));
  function hasDraftAncestor(task) {
    const pending = new Set(task.dependsOn);
    for (const id of pending) {
      const parent = byId.get(id);
      if (parent.kind !== 'analysis') return true;
      for (const upstream of parent.dependsOn || []) pending.add(upstream);
    }
    return false;
  }
  const detached = tasks.filter(t => t.kind === 'analysis' && !used.has(t.id) && !hasDraftAncestor(t));
  if (detached.length) throw Error('内部任务' + detached.map(t => '《' + t.title + '》').join('、') +
    '没有关联成果。请在使用其结果的成果 needs 中列出任务名称，若无需调研请删除该任务。');
}

export function compileOutcomes(outcomes, request) {
  const ids = new Map(outcomes.map((item, i) => [item.title.trim(), 'outcome_' + (i + 1)]));
  if (ids.size !== outcomes.length || ids.has('')) throw Error('成果名称不能为空或重复');
  if (!outcomes.some(o => o.kind !== 'analysis')) throw Error('请指定至少一项面向用户的交付成果');
  const tasks = outcomes.map(item => {
    const title = item.title.trim();
    const checks = [...new Set(item.checks.map(c => c.trim()))];
    if (!item.brief.trim() || !item.specialist.trim() || !checks.length || checks.includes('')) throw Error('每份成果都需要负责人、工作说明和具体验收条件');
    const dependsOn = [...new Set((item.needs || []).map(parent => {
      const id = ids.get(parent.trim());
      if (!id) throw Error('计划缺少上游成果《' + parent + '》');
      return id;
    }))];
    return { id: ids.get(title), title, kind: item.kind, instruction: item.specialist.trim() + '。' + item.brief.trim(),
      dependsOn, acceptance: { checks } };
  });
  const pending = new Set(tasks.map(t => t.id));
  while (pending.size) {
    const ready = tasks.filter(t => pending.has(t.id) && !t.dependsOn.some(id => pending.has(id)));
    if (!ready.length) throw Error('成果之间循环等待，请拆出共享的前置依据');
    for (const t of ready) pending.delete(t.id);
  }
  // One common evidence pass, only for a brief relying on existing material.
  if (/(?:现有素材|已有素材|当前画布|现有画布|existing (?:assets|footage))/iu.test(request)) {
    const roots = tasks.filter(t => !t.dependsOn.length);
    if (tasks.length >= 16) throw Error('请合并任务，为核对已有素材留出一项');
    for (const t of roots) t.assistance = [{ specialty: 'facts', question: '核对本次目标相关的当前画布素材、已有成果和缺失依据，标明来源，禁止猜测。' }];
  }
  return tasks;
}

// Match the subject, not a quoted line or a secondary detail in the brief.
// Ambiguous matches go back to the planner before any work is dispatched.
const subjects = [
  [/画面|视觉|摄影|镜头|运镜|构图|机位|分镜/u, ['image', 'video', 'script']],
  [/声音|声响|听觉|音响|音效|声效|音轨|配乐|拟音|声场|录音/u, ['audio']],
  [/解说词?|独白|旁白|口播|配音/u, []],
  [/文案|广告语|宣传语|标语/u, []],
  [/剧情|情节|故事|剧本|叙事/u, []],
];

function recipients(clause, outputs, byTask) {
  if (outputs.length === 1) return outputs;
  const exact = outputs.filter(t => [...byTask.get(t)].some(check => check.includes(clause)));
  if (exact.length) return exact;
  const subject = clause.replace(/「[^」]*」|“[^”]*”|"[^"]*"/gu, '').replace(/^(?:希望|请让|请|让)/u, '');
  const named = outputs.filter(t => t.title?.trim().length >= 2 &&
    (subject.startsWith(t.title.trim()) || subject.startsWith('《' + t.title.trim() + '》')));
  if (named.length) return named.length === 1 ? named : [];
  const explicit = outputs.filter(t => t.instruction?.includes(clause));
  if (explicit.length) return explicit.length === 1 ? explicit : [];
  const matches = subjects.filter(([pattern]) => pattern.test(subject));
  if (matches.length !== 1) return [];
  const [[pattern, kinds]] = matches;
  const owners = outputs.filter(t => kinds.includes(t.kind) || pattern.test(t.title));
  return owners.length === 1 ? owners : [];
}

const creative = /^(?:希望(?!你|帮|能帮)|(?:成稿|作品|观众|画面|视觉|镜头|拍摄|声音|音效|配乐|旁白|口播|文案|主角|场景|故事|结局|开头|结尾|全片|全文|所有镜头|每个镜头)(?:都|要|需|必须|不得|不能|保持|留|严格|只能|至少|采用|使用|禁止|不要)|(?:靠|通过|用).{1,60}(?:线索|讲清|表现|体现)|(?:片尾|片头)字幕|最后一句(?:对白|台词))/u;

// Preserve an unfamiliar subject when the wording itself marks a hard
// constraint. Do not turn operating instructions or quoted dialogue into QA.
function hardConstraint(plain) {
  return /(?:必须|务必|不得|严禁|绝不能|不允许|一定要|切勿|禁止出现|只能出现|\bmust(?: not)?\b)/iu.test(plain) &&
    !/(?:画布|分配|分派|写卡|子任务|工具|审稿|核实|派人|保存|生成|并行|串行|交付|创建|卡片|任务编号|任务顺序|调用|确认|审批|预算|协作|咨询|通讯|联系|负责人)/u.test(plain) &&
    !/^(?:[-*•\d.、)\s]*)(?:□\s*[:：]|(?:文本卡|文字卡|分镜卡|markdown\s*卡)\s*□)/iu.test(plain);
}

function handoffRecipient(part) {
  const draft = /^\s*(?:请)?(?:给我|我要|交付|提供|写|做|输出|还要|再给我)?(?:再|另|另外)?[一1]份(?:单独的?|独立的?)?([\p{Script=Han}]{2,10}?)(?:方案|稿件|脚本|成稿|设计稿|清单|计划|说明)(?=[：: ]|$)/u.exec(part);
  if (draft && !/给|供|参考|以及|和|与|或|不要/u.test(draft[1])) {
    return draft[1];
  }
  const recipient = /^\s*(?:请|给我|我要|再)?(?:另|另外|再)?(?:一|1)份(?:交给|给|供)([\p{Script=Han}]{2,8}?)(?:用|使用|执行|单独使用)?(?=[：: ]|$)/u.exec(part)
    || /^\s*(?:请|再|另|另外|还要)?给([\p{Script=Han}]{2,8}?)(?:也|单独)?(?:一|1)份(?:方案|稿件|文案|脚本|成稿)?(?=[：: ]|$)/u.exec(part);
  if (recipient && !['我们', '大家'].includes(recipient[1])) return recipient[1];
  else {
    const term = /^\s*([\p{Script=Han}]{2,8}?)(?:也|还|再)?(?:要|需要|拿到|拿|留)(?:一|1)份(?:方案|稿件|脚本|成稿)?(?=[：: ]|$)/u.exec(part)?.[1];
    if (term && !/不|别/u.test(term) && subjects.some(([pattern]) => pattern.test(term))) return term;
  }
}

// Separate finished drafts imply a count even when the user supplies no numeral.
const independentDrafts = /(?:各自|分别|分开|各)(?:成稿|交稿|出稿|(?:拿到|收到)(?:能|可)(?:直接|独立)(?:使用|执行|编辑|保存)的(?:方案|稿件|文案|脚本|成稿)|(?:准备|制作|提供|交付|写|出)(?:能|可)?独立(?:使用|执行|编辑|保存)?的?(?:方案|稿件|文案|脚本|成稿))(?=[：: ]|$)/u;

export function distinctHandoffCount(request, terms = separateDeliveries(request)) {
  if (/(?:同一份(?:成稿|方案|脚本|文案)|一式[两二三四多\d]份|原样复制(?:成稿|方案|脚本|文案)|内容(?:相同|一致)的(?:副本|方案|稿件))/u.test(request.replace(/「[^」]*」|“[^”]*”|『[^』]*』|"[^"]*"|《[^》]*》/gu, '□'))) return 0;
  return new Set(terms).size;
}

// Only compare uniquely identifiable active owners after a scope change.
// A supplemental card must not compensate for two identical primary drafts.
export function reviewHandoffs(job) {
  const request = job.userRequest || job.goal || '';
  const terms = [...new Set(separateDeliveries(request))];
  const count = distinctHandoffCount(request, terms);
  if (count < 2) return { count };
  const active = (job.projectPlan || []).filter(t => job.task.dependsOn.includes(t.id));
  const owners = new Set();
  for (const term of terms) {
    const matches = active.filter(t => handoffMatches(term, t, terms) &&
      !terms.some(other => other !== term && handoffMatches(other, t, terms)));
    if (matches.length === 1) owners.add(matches[0].id);
  }
  if (owners.size === count || job.jointChanges?.length) return { count: owners.size, owners };
  return { count };
}

// A recipient alone may just be the audience for a single work. Require
// repeated, concrete requests before treating them as separate handoffs.
function audienceDraft(clause) {
  const match = /^(?:请|再|另|另外)?(?:给|为)([\p{Script=Han}]{2,8}?)(?:单独)?(?:撰写|编写|制作|准备|提供|写|做)(?:[一1]份)?([\p{Script=Han}]{0,10}?(?:稿|清单|手册|脚本|文案|方案|指南|说明|台本))$/u.exec(clause);
  if (!match || /同一份|共用|不要|不必|无需|如果|例如|假设/u.test(clause)) return;
  return { audience: match[1], purpose: match[2] };
}

function audienceMatches(target, task, peers) {
  const title = task.title || '';
  const others = peers.map(audienceDraft).filter(Boolean);
  const instruction = (task.instruction || '').replace(/「[^」]*」|“[^”]*”|『[^』]*』|"[^"]*"|《[^》]*》/gu, '□');
  const purpose = title.includes(target.purpose);
  const audience = title.includes(target.audience);
  if (others.some(o => (o.audience !== target.audience && title.includes(o.audience)) ||
    (o.purpose !== target.purpose && title.includes(o.purpose)))) return false;
  if (purpose && audience) return true;
  if (purpose && !others.some(o => o.purpose === target.purpose && o.audience !== target.audience)) return true;
  return (audience || instruction.includes(target.audience)) && instruction.includes(target.purpose);
}

function separateDeliveries(request) {
  const intent = request.replace(/「[^」]*」|“[^”]*”|『[^』]*』|"[^"]*"|《[^》]*》/gu, '□');
  const recipients = [];
  // All clauses draw from the same set of deliverables. Repeating a group
  // restates its requirements, while two explicit copies still need two cards.
  const counts = new Map();
  function collect(terms) {
    const local = new Map();
    for (const term of terms) {
      const n = (local.get(term) || 0) + 1;
      local.set(term, n);
      counts.set(term, Math.max(n, counts.get(term) || 0));
    }
  }
  // Repeated quantities identify separate handoffs even with no named cards.
  const ordered = intent.replace(/(?:和|与|以及|及|并)(?=(?:再|另)?[一1]份)/gu, '、');
  for (const sentence of ordered.split(/[。；;！？，,\n]/u)) {
    if (/无需|不必|不要分别|不用|禁止|不需要|不要求|合并成一份/u.test(sentence.split(/[：:]/u)[0])) continue;
    for (const part of sentence.split('、')) {
      const term = handoffRecipient(part);
      if (!term) continue;
      if (counts.has(term) && /^\s*(?:再|另|还要)/u.test(part)) counts.set(term, counts.get(term) + 1);
      else recipients.push(term);
    }
    const counted = sentence.replace(independentDrafts, '各一份方案');
    for (const [, list, suffix] of counted.matchAll(/(?:^|[，,])\s*(?:请给我|请|要求|提供|交付|给我|我要)?(?:分别给|给)?([\p{Script=Han}、]{5,80}?)(?:都要|要)?(?:各自?|分别)(?:拿到|有|给|做|写|出|制作|需|提供|交付)?(?:一|1)份([^，,]*)/gu)) {
      if (/不要|别给|不必|不许|别|不得|不$|不再|不应|如果|例如|假如/u.test(list)) continue;
      const terms = list.split(/以及|[、和与及]/u);
      if (terms.length < 2 || terms.some(t => t.length < 2 || t.length > 8)) continue;
      if (/^(?:可|能)?独立(?:使用|交付|编辑|保存)?的?(?:方案|稿件|文案|脚本|成稿)/u.test(suffix) ||
          (/^(?:方案|稿件|文案|脚本|成稿|$)/u.test(suffix) && terms.every(t => /(?:部门|团队|组)$/u.test(t) || subjects.some(([pattern]) => pattern.test(t))))) {
        collect(terms);
      }
    }
  }

  const requests = new Map();
  for (const clause of intent.split(/[。；;！？，,、\n]/u)) {
    const label = clause.split(/[：:]/u, 1)[0].trim();
    const target = audienceDraft(label);
    if (!target) continue;
    const key = target.audience + ':' + target.purpose;
    if (requests.has(key) && /^(?:再|另)/u.test(label)) requests.set(key + requests.size, label);
    else requests.set(key, label);
  }
  const directed = [...requests.values()];
  if (directed.length > 1) collect(directed);
  collect(recipients);
  return [...counts].flatMap(([term, n]) => Array(n).fill(term));
}

const specificRoles = [
  /配乐|音乐|作曲/u, /拟音|声效|音效/u, /录音|现场收音/u,
  /摄影|拍摄|机位|运镜/u, /分镜|镜头表/u, /旁白|解说|独白/u, /配音|配声/u,
];

function handoffMatches(term, task, peers = []) {
  const target = audienceDraft(term);
  if (target) return audienceMatches(target, task, peers);
  const base = term.replace(/(?:部门|小组|团队|组)$/u, '');
  const subject = base.length >= 2 ? base : term;
  const pattern = subjects.find(([p]) => p.test(subject))?.[0];
  // Broad synonyms are useful for a lone sound assignment, but "配乐"
  // must not stand in for "音效" when both were requested independently.
  const competing = peers.some(other => other !== term && pattern?.test(other));
  const specific = competing && specificRoles.find(p => p.test(subject) && !peers.some(other => other !== term && p.test(other)));
  const alias = competing ? specific : pattern;
  const matches = value => value && (value.includes(subject) || (alias && alias.test(value)));
  if (matches(task.title)) return true;
  // A checklist can describe how several departments work together.
  // Use the actual assignment, excluding quoted lines and references.
  return task.instruction?.replace(/「[^」]*」|“[^”]*”|『[^』]*』|"[^"]*"|《[^》]*》/gu, '□').split(/[。；;，,\n]/u).some(clause =>
    !independentDrafts.test(clause.trim()) && !/参考|结合|核对|对照|依照|依据|根据|沿用|无需|不要|交给|配合|来自|查阅|引用|咨询|依赖|(?:各自?|分别).{0,4}[一1]份/u.test(clause) && matches(clause));
}

// A concrete description ("画面显示…，录音却…") can be the creative brief
// even without a modal verb. Do not infer requirements from team directions.
const sceneStatement = /^(?:画面|镜头|录音|声音|音轨|旁白|配乐|音效)(?:中|里|却|只见|只有|只剩|显示|证明|看见|听见|出现|传来|从|跟随|切到|响起)/u;

// Keep punctuation inside titles and dialogue, and retain the original
// separator when a list or a scene description continues across a comma.
function* briefSentences(text) {
  const token = /『[^』]*』|「[^」\n]*」|“[^”\n]*”|"[^"\n]*"|《[^》\n]*》|[。；;\n，,、]/gu;
  let clauses = [], start = 0;
  for (const { 0: mark, index } of text.matchAll(token)) {
    if (mark.length > 1) continue;
    const current = text.slice(start, index).trim();
    if (/[，,、]/u.test(mark)) {
      const next = text.slice(index + 1).trimStart();
      if (mark === '、' && /[」”"]$/u.test(current) && /^[「“"]/u.test(next)) continue;
      if (sceneStatement.test(current) && /^(?:随后|接着|然后|最后|紧接着|再|渐渐|慢慢)(?:只剩|切到|推向|拉远|移至|淡出|消失|变成|响起|传来|停在|转向|跟随|出现)/u.test(next)) continue;
      if (current) clauses.push(current);
    } else {
      if (current) clauses.push(current);
      if (clauses.length) yield clauses;
      clauses = [];
    }
    start = index + 1;
  }
  const tail = text.slice(start).trim();
  if (tail) clauses.push(tail);
  if (clauses.length) yield clauses;
}

// Only the persisted project runtime schedules a joint reviewer. A direct
// team must still name an owner for each cross-draft constraint.
export function bindProjectBrief(request, tasks) {
  const drafts = tasks.filter(t => t.deliverToCanvas !== false && ['text', 'script', 'markdown'].includes(t.kind));
  const shared = new Set();
  if (!skipsJointReview(request) && drafts.some(a => handoffMatches('画面', a) &&
      drafts.some(b => b !== a && handoffMatches('声音', b)))) {
    for (const rule of sharedRequirements(request, true)) shared.add(rule);
  }
  return bindCreativeRequirements(request, tasks, 8, shared);
}

export function bindCreativeRequirements(request, tasks, maxChecks = 8, jointChecks = new Set()) {
  const outputs = tasks.filter(t => t.kind !== 'analysis' && t.deliverToCanvas !== false);
  const assignedHandoffs = new Map();
  const versionRules = new Map();
  let verifyVersions;
  const terms = separateDeliveries(request);
  if (terms.length >= 2) {
    const missing = () => Error('请将「' + terms.slice(0, 16).join('、') + '」分别安排为' + terms.length + '份可独立使用的成果，并在各自任务中写明对应要求');
    if (terms.length > outputs.length) throw missing();
    const candidates = new Map(terms.map(term => {
      const all = outputs.filter(task => handoffMatches(term, task, terms));
      const titled = all.filter(task => handoffMatches(term, { title: task.title }, terms) &&
        !terms.some(other => other !== term && handoffMatches(other, { title: task.title }, terms)));
      const named = titled.filter(task => task.title?.includes(term));
      return [term, named.length === 1 ? named : titled.length === 1 ? titled : all];
    }));
    // A broad card can satisfy only one handoff. Check for alternative
    // assignments before routing a scoped requirement to any one author.
    function match(excludeTerm, excludeTask) {
      const owners = new Map();
      function assign(term, seen) {
        for (const task of candidates.get(term)) {
          if (seen.has(task) || (term === excludeTerm && task === excludeTask)) continue;
          seen.add(task);
          if (!owners.has(task) || assign(owners.get(task), seen)) {
            owners.set(task, term);
            return true;
          }
        }
        return false;
      }
      if (terms.every(term => assign(term, new Set()))) return owners;
    }
    // All checks for a version must coexist on one card, with distinct
    // cards for sibling versions. Shared checks may appear on both.
    verifyVersions = byTask => {
      for (const [term, rules] of versionRules) {
        candidates.set(term, candidates.get(term).filter(task => rules.every(rule => byTask.get(task).has(rule))));
      }
      if (!match()) throw Error('请按版本分别安排以下要求，同一版本的要求须在同一份成果的 checks 中：' +
        [...versionRules.values()].map(rules => rules.join('、')).join('；'));
    };
    const owners = match();
    if (!owners) throw missing();
    for (const [task, term] of owners) {
      if (!assignedHandoffs.has(term)) assignedHandoffs.set(term, new Set());
      const targets = assignedHandoffs.get(term);
      targets.add(task);
      if (candidates.get(term).length > 1 && match(term, task)) {
        for (const possible of candidates.get(term)) targets.add(possible);
      }
    }
  }
  if (!outputs.length) return tasks;
  const byTask = new Map(outputs.map(t => [t, new Set(t.acceptance?.checks || [])]));
  const unresolved = new Set();
  function bind(owner, clause, exact = false) {
    const checks = byTask.get(owner);
    if (exact ? checks.has(clause) : [...checks].some(check => check.includes(clause))) return;
    if (checks.size >= maxChecks || clause.length > 300) unresolved.add(clause);
    else checks.add(clause);
  }
  if (outputs.length > 1) {
    for (const rule of unassignedCriteria(request, outputs)) {
      const owners = recipients(rule, outputs, byTask);
      if (!owners.length) unresolved.add(rule);
      for (const t of owners) bind(t, rule, true);
    }
  }
  // Media prompts have no text-worker userCriteria pass.
  for (const t of outputs.filter(t => ['image', 'video', 'audio'].includes(t.kind))) {
    for (const { instruction } of userCriteria(request, t, outputs.length === 1)) bind(t, instruction);
  }
  for (const clauses of briefSentences(unscopedBrief(request))) {
    let inBrief = false, currentRole;
    for (const clause of clauses) {
      const plain = clause.replace(/「[^」]*」|“[^”]*”|"[^"]*"|《[^》]*》/gu, '□');
      const required = hardConstraint(plain);
      if (/\bdependsOn\b|(?:必须|需要|务必)?在.{1,50}完成后(?:才|再)?执行|派工|分工|智能体|写入画布|生成媒体|调用工具|上传|联网|任务\s*ID|^(?:不要|无需|禁止|不得|不能)(?:合并|联审|返修|审核|重做|另建|新建|拆分)|^(?:成稿放|交付到|保存到|不要生成|创作方式)/iu.test(plain)) {
        inBrief = false;
        currentRole = undefined;
        continue;
      }
      const scoped = /^([^：:]+)[：:]\s*(.+)$/su.exec(clause);
      const subject = [...assignedHandoffs.keys()].find(term => plain.startsWith(term) &&
        /^(?:只用|只收|只拍|仅用|只保留|不得|必须|禁止|只能|要用|只允许)/u.test(plain.slice(term.length)));
      const continuation = /^(?:并且|同时|并|也)?(?:不能|不许|不要|不准|不得|禁止|只用|只能|只收|只拍|仅用|只保留|只允许|要用|必须|务必)/u.test(plain);
      const label = scoped?.[1].trim();
      const role = (assignedHandoffs.has(clause) && audienceDraft(clause) && clause) || subject || (label ? (assignedHandoffs.has(label) ? label : handoffRecipient(label)) : continuation && currentRole);
      currentRole = role;
      if (role && assignedHandoffs.has(role)) {
        const owners = [...assignedHandoffs.get(role)];
        const audience = audienceDraft(role);
        if (audience && scoped && owners.length === 1) bind(owners[0], role, true);
        if (audience && owners.length > 1 && owners.every(t => t.title?.includes(audience.audience) && t.title.includes(audience.purpose))) {
          for (const owner of owners) bind(owner, '面向' + audience.audience + '的' + audience.purpose, true);
          // Same audience and purpose can still have different instructions per version.
          if (scoped || continuation) {
            const rule = scoped ? scoped[2].trim() : clause;
            if (!versionRules.has(role)) versionRules.set(role, []);
            versionRules.get(role).push(rule);
          }
        } else if (owners.length === 1) bind(owners[0], scoped && !subject ? scoped[2].trim() : clause, true);
        else unresolved.add(clause);
        inBrief = false;
        continue;
      }
      inBrief ||= creative.test(plain.replace(/^请(?:让)?/u, ''));
      if ((!inBrief && !required && !sceneStatement.test(plain)) || clause.length < 4) continue;
      if (jointChecks.has(clause)) continue;
      const owners = recipients(clause, outputs, byTask);
      if (!owners.length) unresolved.add(clause);
      for (const owner of owners) bind(owner, clause);
    }
  }
  if (versionRules.size) verifyVersions(byTask);
  if (unresolved.size) throw Error('请将这些原文要求逐项写入负责成果的 checks，合并重复标准后再派工：' + [...unresolved].join('；'));
  return tasks.map(t => byTask.get(t)?.size ? { ...t, acceptance: { ...t.acceptance, checks: [...byTask.get(t)] } } : t);
}

// Direct teams persist structured checks; background goals use strings.
// Keep the planner's IDs, optional flags and non-text rules intact.
export function bindTeamBrief(goal, tasks, limit) {
  const inputs = tasks.map(t => ({
    ...t, kind: t.deliveryKind || t.media?.kind || 'analysis',
    acceptance: { checks: (t.acceptance?.checks || []).filter(c => c.required !== false).map(c => c.instruction) },
  }));
  const bound = bindCreativeRequirements(goal, inputs, limit);
  verifyCoverage(goal, bound);
  for (const [task, parents] of requestedEdges(goal, tasks)) {
    task.dependsOn = [...(task.dependsOn || []), ...[...parents].filter(id => !task.dependsOn?.includes(id))];
  }
  for (const [index, task] of tasks.entries()) {
    const additions = bound[index].acceptance.checks.filter(rule => !inputs[index].acceptance.checks.includes(rule));
    if (!additions.length) continue;
    task.acceptance ??= {};
    const checks = task.acceptance.checks ??= [];
    let n = 1;
    for (const instruction of additions) {
      const same = checks.find(c => c.instruction === instruction);
      if (same) {
        same.required = true;
        continue;
      }
      if (checks.length >= limit) throw Error('请合并重复检查，为原文要求留出位置：' + instruction);
      while (checks.some(c => c.id === 'brief-' + n)) n++;
      checks.push({ id: 'brief-' + n++, instruction, required: true });
    }
  }
}
