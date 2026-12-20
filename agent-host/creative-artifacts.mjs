// Durable, model-independent identities for the pieces users actually review.
// A visible draft can be written in rich Markdown. Authority comes only from
// the next user turn and only applies to the corresponding ordered artefacts.
const numeral = '一二三四五六七八九';
export function quantity(value) {
  if (!value) return 0;
  if (/^\d+$/.test(value)) return Number(value);
  if (value.includes('十')) {
    const [x,y] = value.split('十');
    return (x?quantity(x):1)*10+quantity(y);
  }
  return numeral.indexOf(value === '两' ? '二' : value) + 1;
}
export const compact = value => value.normalize('NFKC').replace(/[\s*#_「」『』《》“”"]/gu,'').toLowerCase();
const labelKey = value => quantity(value) || value.toUpperCase().charCodeAt(0)-64;
const heading = /^(?:(?:方案|方向|路线|版本|选项|创意|option|concept)\s*)?([A-H一二三四五六七八1-8])(?:[\s.。、:：/|｜·）)丨—\-]+|(?=[「“《『*])|$)(.*)/iu;
const stripStart = /^[\s#>*_•\-|（(·\p{Extended_Pictographic}\uFE0F]+/u;
function titleOf(body) {
  const input = body.replace(stripStart,'');
  const candidate = /^[「『“《"]([^」』”》"]+)[」』”》"]|^([^*\n]+?)\*\*/u.exec(input);
  const raw = candidate?.[1] || candidate?.[2] || input;
  return raw.split(/[:：﹕，,。|｜—（(•]/u)[0].replace(/^(?:叫做?|名为|是|为|[·\s])+/u,'').trim().slice(0,80);
}
export function proposalCandidates(reply='',brief='') {
  const choices = new Map();
  const add=(key,title) => {
    if (!choices.has(key) || !choices.get(key)) choices.set(key,title);
  };
  const lines=reply.normalize('NFKC').replace(/[\uFE0F\u20E3]/gu,'').split(/[\n；;]|[。/](?=\s*(?:方案|方向|路线|版本|选项|[A-H]\b))/u);
  const untitled=[];
  for(const line of lines) {
    const clean = line.replace(stripStart,'').replace(/^((?:方案|方向|路线|版本|选项|创意|option|concept)?\s*[A-H一二三四五六七八1-8])\*\*(?=[:：\s|·、])/iu,'$1');
    const match = heading.exec(clean);
    if (match) add(labelKey(match[1]),titleOf(match[2]));
    else {
      const quoted=/^[「『“《"]([^」』”》"\n]{2,60})[」』”》"]/u.exec(clean);
      if (quoted) untitled.push(quoted[1]);
    }
  }
  if (!choices.size && untitled.length>=2) untitled.slice(0,8).forEach((name,i)=>add(i+1,name));
  // Explicitly named options in the request survive a model formatting them
  // as prose. Do not invent a candidate when it is absent from the reply.
  const present=compact(reply);
  for (const [,id,text] of brief.matchAll(/(?:^|[，,。；;\s]|方案|方向)([A-H1-8])\s*(?:叫做?|命名为|名为|[：:])\s*([^，,。；;\n]+)/giu)) {
    const title=titleOf(text);
    if(compact(title).length>=2 && present.includes(compact(title))) add(labelKey(id),title);
  }
  const count=quantity(/([两二三四五六七八2-8])(?:个|种|套)(?:方向|方案)/u.exec(reply)?.[1]);
  return {items:Array.from(choices,([key,title])=>({key,title})),count:Math.max(count,choices.size,/\bA\s*\/\s*B\b/iu.test(reply)?2:0)};
}

// Permit one complete, explicit text block per shot. Never silently discard a
// truncated or differently labelled block and order the remaining subset.
export function promptBlocks(reply='', expected) {
  const lines=reply.replace(/\r\n/g,'\n').split('\n');
  const prompts=[];
  let current;
  for(const line of lines) {
    if (!/^\s*(?:\x60{3}|~{3})/u.test(line)) {
      if (current) current.push(line);
      continue;
    }
    if (!current) {
      if (!/^\s*\x60{3}text\s*$/iu.test(line)) return;
      current=[];
    } else {
      if (!/^\s*\x60{3}\s*$/u.test(line)) return;
      const value=current.join('\n').trim();
      if (!value || value.length>8000 || prompts.length>=24) return;
      prompts.push(value);
      current=undefined;
    }
  }
  if (current || !prompts.length || (expected && expected!==prompts.length)) return;
  return prompts;
}

export function matchesBatchSize(decision, total) {
  const mentions = [...decision.matchAll(/这([两一二三四五六七八九十\d]+)[条张镜个]/gu)];
  if (!mentions.length) return true;
  return !!total && mentions.every(([,n])=>quantity(n)===total);
}

export function matchesApprovalCount(source,decision) {
  const total = source.creativeReview.phase==='prompts'
    ? promptBlocks(source.reply,source.reviewBinding?.shotCount)?.length
    : source.creativeReview.shots ? source.reviewBinding?.shotCount
    : source.nativeExecution?.nodeIds?.length || source.reviewBinding?.shotCount;
  return matchesBatchSize(decision,total);
}

// Both the remaining shot list and the final frame check must refer to
// dispatches made from the very same approved prompt document.
export function previewBatches(turns,sourceTurnId) {
  return turns.filter(turn=>sourceTurnId && turn.creativeReview?.sourceTurnId===sourceTurnId &&
    turn.creativeReview.phase==='images' && !turn.creativeReview.hold &&
    turn.nativeExecution?.kind==='image' && !turn.undone && !turn.cancelled && !turn.error && !turn.clarification);
}

// Shot numbers are one-based in the conversation. Keep the complete source
// receipt intact so verification always covers changes to the entire board.
export function selectedBoard(binding, shots) {
  if (binding?.invalid || binding?.boards?.length !== 1 || !Array.isArray(shots) || !shots.length) return;
  const [board] = binding.boards;
  const rows = board.rowIds;
  if (board.references || !rows?.length || rows.length > 24 || rows.length !== binding.shotCount ||
      shots.some((n,i) => !Number.isInteger(n) || n <= (shots[i-1] || 0) || !rows[n-1])) return;
  return { ...board, rowIds: shots.map(n => rows[n-1]) };
}
