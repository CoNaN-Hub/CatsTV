// Historical records only select a known technique. Never interpolate
// prior user input, failure messages or draft text into another assignment.
const techniques = {
  sentences: '按本次句数先分配每句的信息，再核对句末标点，避免多写标题或说明。',
  length: '按本次字数范围分配段落篇幅，先保留必写信息，再调整到范围内。',
  source: '先逐项匹配本次提供的原句、物品和地点，再写入正文，逐字要求不要改写。',
  storyboard: '先分配本次各镜时长，再逐行核对必填字段，压缩附加描述以保留完整结尾。',
  continuity: '先从当前上游稿提取人物、时间和地点，再核对本稿与上游的衔接。',
};

export function draftMethods(job, { sentenceCount, limited, source }) {
  const methods = [];
  if (job.task.kind === 'script') methods.push('storyboard');
  else {
    if (sentenceCount) methods.push('sentences');
    if (limited) methods.push('length');
    if (source) methods.push('source');
  }
  if (Object.keys(job.inputs || {}).length) methods.push('continuity');
  return methods;
}

export function draftAdvice(job, methods) {
  if (!Array.isArray(job.lessons) || /(?:不要|不必|无需|忽略|不参考|不沿用|不用).{0,8}(?:经验|历史|旧稿|之前|过去)|从零开始|ignore (?:history|past)/iu.test(job.userRequest || job.goal)) return;
  const result = [];
  for (const method of methods) {
    const item = job.lessons.find(t => t?.method === method);
    if (!item || !['passed', 'repaired', 'failed'].includes(item.outcome)) continue;
    const fix = Object.hasOwn(corrections, item.correction) && corrections[item.correction];
    result.push({ outcome: item.outcome, suggestion: item.outcome === 'repaired' && fix?.[0] === method ? fix[1] : techniques[method] });
  }
  return result.length ? result : undefined;
}

// Only deterministic precheck failures followed by a passing draft can
// establish a correction. A retry count alone says nothing about its cause.
const corrections = {
  expand: ['length', '之前因篇幅过短返修。按段落分配本次最低字数，用新动作和细节补足，避免复述。'],
  condense: ['length', '之前因超长返修。保留必写内容，先删重复解释，再核对本次上限。'],
  recount: ['sentences', '之前返修纠正了句数。先为本次每句分配一个叙事动作，最后按句末标点重新计数。'],
  restore: ['source', '之前返修补回了原文或地点。动笔前列出本次必须原样保留的内容，交付前对照出处。'],
  structure: ['storyboard', '之前分镜结构返修后通过。先按本次要求列全镜头和时长，再填画面和对白。'],
  shot: ['storyboard', '之前通过单镜返修解决了衔接问题。逐镜核对人物、道具和前后动作，保留不受影响的镜头。'],
};

export function correctionHistory(job) {
  const changes = new Set((Array.isArray(job.checkpoint?.corrections) ? job.checkpoint.corrections : []).filter(code => Object.hasOwn(corrections, code)));
  return {
    add(code) { changes.add(code); },
    evidence() { return changes.size ? { corrections: [...changes] } : {}; },
  };
}
