import { isJointReview } from './goal-joint-review.mjs';
// An accurate review may describe a defective artifact. Keep these verdicts independent.
export function mediaFindings(receipts, findings, lines) {
  const rows = Array.isArray(findings) ? findings : [];
  return receipts.map(({ id, nodeId, resourceId }) => {
    const matches = rows.filter(row => row?.taskId === id);
    const row = matches.length === 1 ? matches[0] : null;
    const quote = Number.isSafeInteger(row?.evidenceLine) && lines[row.evidenceLine - 1];
    const valid = quote && ['pass', 'fail'].includes(row.status);
    return { taskId: id, nodeId, resourceId, status: valid ? row.status : 'unchecked',
      ...(valid ? { evidence: quote } : {}) };
  });
}

export function projectAcceptance(tasks) {
  const results = [];
  for (const task of tasks) {
    if (task.status !== 'completed' || !['image', 'video', 'audio'].includes(task.kind)) continue;
    const reviews = tasks.filter(t => t.kind === 'analysis' && t.dependsOn?.includes(task.id));
    const checks = reviews.map(t => {
      const review = t.output?.review;
      if (!review?.approved || !Array.isArray(review.mediaFindings)) return;
      return review.mediaFindings.find(row => row?.taskId === task.id && row.evidence &&
        (t.status === 'completed' || (t.status === 'failed' && t.qualityGate && row.status === 'fail')) &&
        row.resourceId && row.resourceId === task.output?.resourceId && row.nodeId === task.output?.nodeId);
    });
    const rejected = checks.find(row => row?.status === 'fail');
    results.push({ id: task.id, title: task.title, status: rejected ? 'fail' :
      checks.length && checks.every(row => row?.status === 'pass') ? 'pass' : 'unchecked',
      evidence: rejected?.evidence });
  }
  for (const gate of tasks.filter(isJointReview)) {
    if (gate.status === 'completed') continue;
    for (const id of gate.dependsOn || []) {
      const finding = gate.output?.findings?.find(item => item?.id === id);
      if (finding?.status === 'pass') continue;
      if (finding?.status === 'fail' && finding.reason) results.push({ id, status: 'fail', evidence: finding.reason });
      else results.push({ id, status: 'unchecked' });
    }
  }
  return results;
}
