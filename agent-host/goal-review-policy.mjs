// Keep UTF-16 offsets so the reviewer receives original wording, including
// quoted dialogue, while planning only interprets instructions outside it.
export function reviewInstructions(request) {
  return request.replace(/「[^」]*」|『[^』]*』|“[^”]*”|"[^"]*"|《[^》]*》|`[^`]*`/gu,
    quote => '□'.repeat(quote.length));
}

export function skipReview(request, joint = false) {
  const intent = reviewInstructions(request)
    .replace(/(?:不要|不能|不得|禁止|不允许|不应|别|不)\s*跳过|(?:do not|don't|never)\s+skip/giu, '□');
  return /(?:不要|无需|跳过|不需要)(?:自动)?(?:审查|审核|审片|验收|质检)|skip (?:review|verification)/iu.test(intent) ||
    (joint && /(?:不要|无需|跳过|不需要)(?:自动)?(?:联审|(?:联合|交叉)(?:审查|审核|审片|验收|质检))/u.test(intent));
}

// Only a direct edit naming the complete old and new clauses can retire a
// cross-draft check. A quoted example or agent-authored replan cannot do so.
export function jointReplacements(changes, original, dependencies) {
  const replacements = new Map();
  const owners = new Map();
  for (const change of changes || []) {
    if (!change.userInstruction || change.cancelled || !dependencies.includes(change.id)) continue;
    const parts = (change.instruction || '').split('\n\n用户最新补充（与先前要求冲突时以本条为准）\n');
    const text = parts.length > 1 ? parts.slice(1).join('\n') : parts[0];
    const active = new Map(original.map(rule => [rule, rule]));
    const edited = new Set();
    const masked = reviewInstructions(text);
    for (const match of text.matchAll(/(?:^|[。；;\n])\s*(?:请)?(?:将|把)[「“]([^」”]+)[」”](?:改为|替换为)[「“]([^」”]+)[」”](?=\s*(?:[。；;\n]|$))/gu)) {
      const [, old, next] = match;
      if (masked[match.index] === '□' || !next.trim() || old === next) continue;
      const roots = [...active].filter(([root, value]) => root === old || value === old);
      if (roots.length !== 1) continue;
      const root = roots[0][0];
      active.set(root, next);
      edited.add(root);
    }
    // Compare only final versions across tasks. A revision chain on one
    // task is ordered, while two independent task histories are not.
    for (const old of edited) {
      const next = active.get(old);
      if (replacements.has(old) && replacements.get(old) !== next) {
        throw Object.assign(Error('joint_review_conflict'), { goalFeedback: '同一跨稿要求存在不同替换指令，请统一后再审。' });
      }
      if (!owners.has(next)) owners.set(next, new Set());
      owners.get(next).add(change.id);
      replacements.set(old, next);
    }
  }
  return { replacements, owners };
}

// Preserve quoted dialogue and punctuation. Only rewrite complete clauses
// outside quotes so a character speaking an old rule remains untouched.
export function applyBriefChanges(text, replacements) {
  let result = '', offset = 0;
  for (const match of reviewInstructions(text).matchAll(/[^。；;，,\n]+/gu)) {
    const clause = text.slice(match.index, match.index + match[0].length);
    const next = replacements.get(clause.trim());
    if (!next) continue;
    result += text.slice(offset, match.index) + clause.replace(clause.trim(), () => next);
    offset = match.index + clause.length;
  }
  return result + text.slice(offset);
}
