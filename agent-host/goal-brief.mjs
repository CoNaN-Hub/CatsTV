export function spokenLine(value) {
  return typeof value === 'string' && !!value.trim() && !/^(?:无(?:对白|台词)?|[-—]+)$/u.test(value.trim());
}

function silentFilm(request) {
  const plain = request.replace(/「[^」]*」|“[^”]*”|『[^』]*』|"[^"]*"|《[^》]*》/gu, '□');
  return /(?:全片|全程|所有镜头|每一镜)(?:都)?(?:无|不要|不得有|禁止出现)(?:对白|台词)|(?:^|[，。；\n])\s*无(?:对白|台词)(?=[，。；\n]|$)|无(?:对白|台词)(?:的)?(?:公益|悬疑|剧情|广告)?(?:短片|电影|视频)/u.test(plain)
    && !/不要无对白|并非无对白|不是无对白|改为有对白|允许对白/u.test(plain);
}

export function labeledDialogue(text) {
  return text.split(/\r?\n/u).some(line => {
    const value = /^\s*(?:[-*+]\s+)?(?:\*\*)?(?:人物|角色)?(?:对白|台词)(?:\*\*)?\s*[:：](?:\*\*)?\s*(.+)$/u.exec(line)?.[1];
    return value && spokenLine(value.replace(/[。；;]+$/u, ''));
  });
}

// A whole-film request applies only to a single storyboard. Never divide
// durations across shots unless the user actually requested equal lengths.
function unique(text, pattern) {
  const values = new Set(Array.from(text.matchAll(pattern), match => Number(match[1])));
  return values.size === 1 ? [...values][0] : undefined;
}

function evidenceShot(clause) {
  const match = /^\s*(最后一镜头?|最后一个镜头|首镜|第\s*([1-9]\d?|[一二两三四五六七八九十])\s*个?镜头?)\s*(.*)$/u.exec(clause);
  if (!match || /^(?:前|后|之前|之后|以外|之外|除外|至|到|和|与|或|、|[-~～])/u.test(match[3])) return;
  if (!match[2]) return match[1] === '首镜' ? 1 : 'last';
  return Number(match[2]) || '〇一二三四五六七八九十'.indexOf(match[2].replace('两', '二'));
}

export function storyboardBrief(request = '') {
  const text = request.replace(/「[^」]*」|“[^”]*”/gu, '□');
  const compact = text.replace(/\s+/gu, '');
  const count = unique(compact, /(?<![第\d.至到~约多不超少或过前后到～—-])([1-9]\d*)\s*个?\s*镜(?:头)?(?!\s*[至到~或-])/gu);
  const total = unique(compact.replace(/(?<![第前每约\d.])(\d+)\s*秒(?:的)?(?:短片|视频|结构化分镜|分镜表|广告片)/gu, '总时长$1秒'), /(?:总时长|全片时长|全片严格|总长|片长|共计|合计)\s*(?:为|是)?\s*(\d+(?:\.\d+)?)\s*秒(?!左右|以内|以上|以下)/gu);
  const duration = unique(compact, /每(?:个)?镜(?:头)?\s*(?:时长)?\s*(?:为|是)?\s*(\d+(?:\.\d+)?)\s*秒(?!左右|以内|以上|以下)/gu);
  const dialogue = [...request.matchAll(/第\s*([1-9]\d*)\s*镜(?:头)?(?:的)?\s*(?:对白|台词)(?:须|必须|要)?(?:逐字|原样)?(?:为|是|写|保留)?[：:\s]*[「“]([^」”]+)[」”]/gu)];
  const audio = [...request.matchAll(/第\s*([1-9]\d*)\s*镜(?:头)?(?:的)?\s*(?:声音说明|音效|声音)(?:中)?(?:须|必须|要)?(?:写明|包含|标明)[：:\s]*[「“"](\d+(?:\.\d+)?)\s*秒[」”"]/gu)];
  const fields = [];
  for (const [, clause] of text.matchAll(/(?:每(?:个)?镜|逐镜)(?:头)?(?:都)?(?:须|需|要|必须)?(?:填写|写明|包含|给出)([^，。；\n]+)/gu)) {
    for (const [name, key] of [['摄影机', 'camera'], ['运镜', 'camera'], ['音效', 'audioEffects'], ['声音说明', 'audioEffects'], ['对白', 'dialogue']]) {
      if (clause.includes(name) && !/可选|不必|无需|或|可以不/u.test(clause)) fields.push(key);
    }
  }
  const checks = [];
  if (silentFilm(request)) checks.push(['全片无对白，请清空对白栏并保留字幕和音效', rows => !rows.some(row => spokenLine(row.dialogue))]);
  if (count) checks.push([`镜头数须为 ${count}`, rows => rows.length === count]);
  if (total) checks.push([`总时长须为 ${total} 秒`, rows => Math.abs(rows.reduce((n, r) => n + r.durationSeconds, 0) - total) < 1e-6]);
  if (duration) checks.push([`每镜时长须为 ${duration} 秒`, rows => rows.every(r => r.durationSeconds === duration)]);
  for (const [, shot, line] of dialogue) checks.push([`第 ${shot} 镜对白须逐字为「${line}」`, rows => rows[shot - 1]?.dialogue === line]);
  for (const [, shot, seconds] of audio) checks.push([`第 ${shot} 镜声音说明须写明 ${seconds} 秒`, rows =>
    [...(rows[shot - 1]?.audioEffects || '').matchAll(/(\d+(?:\.\d+)?)\s*秒/gu)].some(m => m[1] === seconds)]);
  for (const key of new Set(fields)) checks.push([`每镜须填写 ${key}`, rows => rows.every(r => /[^\s—–-]/u.test(r[key] || ''))]);
  const last = request.match(/(?:最后一句|末句)(?:对白|台词)(?:须|必须|要)?(?:逐字|原样)?(?:为|是|用|写|保留)[：:\s]*[「“]([^」”\n]+)[」”]/u);
  if (last) {
    const clean = value => value.trim().replace(/[。！？!?.」”"’]+$/u, '');
    checks.push(['最后一句对白须为「' + last[1] + '」', rows => {
      const line = rows.map(row => row.dialogue?.trim()).findLast(value => value && !/^(?:无(?:对白)?|[-—]+)$/u.test(value));
      if (!line) return false;
      const sentence = clean(line).split(/[。！？!?\n]/u).at(-1).replace(/^.{1,16}[：:]\s*/u, '').replace(/^[「“"]/u, '');
      return sentence === clean(last[1]);
    }]);
  }
  // Mask quoted punctuation for clause detection, then recover the exact user wording.
  const masked = request.replace(/「[^」]*」|“[^”]*”|『[^』]*』|"[^"]*"/gu, value => '□'.repeat(value.length));
  const semantic = new Map();
  for (const { 0: clause, index } of masked.matchAll(/[^，。；\n]+/gu)) {
    const shot = evidenceShot(clause);
    if (!(shot && /必须|务必|不得|禁止|只能|需要/u.test(clause)) &&
        !/保持.{1,18}一致|不能出现|不得出现|禁止出现|最后一镜|最后一个镜头|所有镜头都|只有.{1,32}(?:人|角色)/u.test(clause)) continue;
    semantic.set(request.slice(index, index + clause.length).trim(), shot);
  }
  return {
    // Only the redundant summary of machine-checked rules can be shortened.
    // Semantic checks need reviewer evidence even on the last shot of a long board.
    review: [...semantic.keys(), ...checks.slice(0, Math.max(0, 16 - semantic.size)).map(([label]) => label)].map((instruction, i) =>
      ({ id: 'brief-' + i, required: true, instruction,
        ...(semantic.has(instruction) ? { fromUser: true } : {}),
        ...(semantic.get(instruction) ? { evidenceShot: semantic.get(instruction) } : {}) })),
    issues: rows => checks.filter(([, matches]) => !matches(rows)).map(([label]) => label),
  };
}

// Only literal constraints are decidable here. Leave paraphrases to review.
export function literalIssues(request, output) {
  const issues = new Set();
  if (silentFilm(request) && labeledDialogue(output)) issues.add('全片无对白，请移除人物对白，保留字幕和音效');
  for (const [, quote] of request.matchAll(/(?:^|[，,；;。\n])\s*(?:片尾|结尾|开头)字幕(?:必须)?(?:逐字)?(?:用|为|是|写)[：:\s]*[「“]([^」”\n]+)[」”]/gu)) {
    if (!output.includes(quote)) issues.add('字幕须保留「' + quote + '」');
  }
  const clauses = /(?:^|[，,；;。\n])\s*(?:(?:全文|正文|文案|字幕|旁白|台词)\s*[:：]?)?\s*(必须逐字包含|必须包含|逐字保留|不得出现|禁止出现|不能包含|开头必须为|结尾必须为)\s*[：:]?\s*((?:[「“"][^」”"\n]+[」”"](?:\s*、\s*)?)+)(?=\s*(?:[，,；;。\n]|$))/gu;
  for (const [, op, phrases] of request.matchAll(clauses)) {
    for (const [, phrase] of phrases.matchAll(/[「“"]([^」”"\n]+)[」”"]/gu)) {
      const ok = op === '开头必须为' ? output.trimStart().startsWith(phrase)
        : op === '结尾必须为' ? output.trimEnd().endsWith(phrase)
        : /不得|禁止|不能/u.test(op) ? !output.includes(phrase) : output.includes(phrase);
      if (!ok) issues.add(op + '「' + phrase + '」');
    }
  }
  return [...issues];
}
