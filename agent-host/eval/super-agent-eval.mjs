import { spawn } from 'node:child_process';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { createSuperAgentMeter, readSuperAgentModel, startSuperAgentModelProxy } from './super-agent-meter.mjs';
import { reviewOpenCreation } from './fog-review.mjs';
import { evaluateSuperAgentScenario, revisionDiagnostics, openCases, resolveSuperAgentScenarios } from './super-agent-scenarios.mjs';
import { publicSuperAgentStop, renderSuperAgentMarkdown, summarizeSuperAgentRuns } from './super-agent-report.mjs';

const providerKeys = ['CATSTV_SUPER_AGENT_EVAL_URL', 'CATSTV_SUPER_AGENT_EVAL_MODEL', 'CATSTV_SUPER_AGENT_EVAL_KEY'];
const setOfStableStatuses = new Set(['completed', 'failed', 'blocked', 'cancelled']);
const codec = value => encodeURIComponent(value);
const terminalOf = (stream, type) => stream.split('\n').map(line => {
  try { return JSON.parse(line); } catch { return null; }
}).findLast(event => event?.type === type);

// A re-dispatch may restart numbering. Only the latest receipt describes the delivered version.
export function projectDrafts(turns) {
  const projects = new Map();
  for (const { project } of turns) {
    if (project?.id && Array.isArray(project.tasks)) projects.set(project.id, project.tasks);
  }
  const counts = { first: 0, revised: 0, edited: 0, unknown: 0 };
  for (const tasks of projects.values()) {
    for (const { status, output, qualityGate } of tasks) {
      if (status !== 'completed' || qualityGate?.startsWith('joint-') ||
          !(typeof output?.text === 'string' || Array.isArray(output?.rows))) continue;
      const number = output.review?.draftNumber;
      if (output.canvasEdit) counts.edited++;
      else if (!output.review?.approved || !Number.isSafeInteger(number) || number < 1) counts.unknown++;
      else if (number === 1) counts.first++;
      else counts.revised++;
    }
  }
  return counts;
}

export function summarizeGoalDrafts(turns) {
  const authored = new Map();
  const manuallyReviewed = new Set();
  for (const turn of turns) {
    const manuallyEdited = turn.end?.goalRevision?.editedNode?.taskId;
    for (const task of turn.end?.goalTeam?.tasks || []) {
      if (task.media || typeof task.id !== 'string') continue;
      const key = version => JSON.stringify([task.id, version]);
      if (manuallyEdited === task.id && Number.isSafeInteger(task.version)) manuallyReviewed.add(key(task.version));
      const observed = task.reviewHistory || [];
      for (const review of observed) {
        if (!Number.isSafeInteger(review.version) || review.version < 1 || manuallyReviewed.has(key(review.version))) continue;
        authored.set(key(review.version), { task, version: review.version, approved: review.approved === true });
      }
      if (setOfStableStatuses.has(task.status) && task.version > 0 && !manuallyReviewed.has(key(task.version)) && !authored.has(key(task.version))) {
        authored.set(key(task.version), { task, version: task.version, approved: false });
      }
    }
  }
  const data = [...authored.values()];
  const originals = data.filter(item => item.version === 1);
  return { firstPass: originals.length ? originals.every(item => item.approved) : null,
    draftAttempts: data.length || null, reworkCount: data.length ? data.filter(item => item.version > 1).length : null };
}

async function startHost(config, proxy, model, maxPerTurn, used = 0) {
  const env = { ...process.env };
  for (const key of providerKeys) delete env[key];
  // The child only receives the ephemeral local proxy credential.
  Object.assign(env, { CATSTV_AGENT_PORT: String(config.port), CATSTV_AGENT_INSTANCE_NONCE: config.nonce,
    CATSTV_AGENT_DATA_DIR: config.dataDir, CATSTV_OPS_URL: config.backend + '/api',
    CATSTV_AGENT_HOST_TOKEN: config.hostToken, CATSTV_AGENT_BASE_URL: proxy.baseUrl, CATSTV_AGENT_API_KEY: proxy.token,
    CATSTV_AGENT_MODEL: model.model, CATSTV_AGENT_API: model.api,
    CATSTV_AGENT_MAX_REQUESTS_PER_TURN: String(maxPerTurn), CATSTV_AGENT_TOTAL_REQUEST_BUDGET: '0',
    // The CLI proxy owns the hard stop and its reason, including across host restarts.
    CATSTV_AGENT_EVAL_REMAINING: config.codex ? String(Math.max(0, config.codex.limit - used - (config.reviewReserve ?? 0))) : '',
    ...(model.freeLocal ? { CATSTV_AGENT_CONTEXT_WINDOW: env.CATSTV_AGENT_CONTEXT_WINDOW || '16384', CATSTV_AGENT_MAX_TOKENS: '1536',
      CATSTV_AGENT_GOAL_MAX_TOKENS: '1536' } : {}) });
  delete env.CATSTV_AGENT_GOAL_REVIEWER_MODEL;
  delete env.CATSTV_AGENT_LOCAL_THINKING;
  env.CATSTV_AGENT_LOCAL_RUNTIME = config.codex ? (config.codex.runtime ?? 'codex') : '';
  const endpoint = `http://127.0.0.1:${config.port}`;
  const child = spawn(process.execPath, [fileURLToPath(new URL('../server.mjs', import.meta.url))], { env, stdio: 'ignore' });
  const exited = new Promise(resolve => { child.once('exit', resolve); child.once('error', resolve); });
  const stop = async (hard = false) => {
    if (hard) { child.kill('SIGKILL'); await exited; return; }
    if (child.exitCode === null) child.kill();
    await Promise.race([exited, delay(2000)]);
    if (child.exitCode === null) child.kill('SIGKILL');
  };
  for (let attempt = 0; attempt < 100; attempt++) {
    try {
      const response = await fetch(endpoint + '/health', { headers: { 'X-Catstv-Instance-Nonce': config.nonce },
        signal: AbortSignal.timeout(350) });
      if (response.ok) return stop;
    } catch {}
    if (child.exitCode !== null) break;
    await delay(100);
  }
  await stop();
  throw new Error('eval_host_unavailable');
}

function client(config) {
  return async function request(route, body) {
    try {
      const response = await fetch(config.backend + route, { method: body === undefined ? 'GET' : 'POST',
        headers: { 'content-type': 'application/json', 'X-Catstv-Ui-Session': config.uiToken },
        body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(route === '/__eval/fog-review' ? 250000 : route === '/api/assistant/chat' ? 480000 : 10000) });
      if (!response.ok) throw new Error('eval_route_failed');
      return await (route === '/api/assistant/chat' ? response.text() : response.json());
    } catch (error) {
      if (route === '/api/assistant/chat' && error.name === 'TimeoutError') throw new Error('eval_turn_timeout');
      throw new Error('eval_route_failed');
    }
  };
}

export async function waitForProject(request, canvasId, end, { timeout = 480000, interval = 400, onPoll } = {}) {
  const deadline = Date.now() + timeout;
  let version, lastProject;
  do {
    const response = await request('/api/assistant/goals/' + codec(end.goalProjectId));
    const project = response?.data;
    if (response?.code !== 0 || project?.id !== end.goalProjectId || project.canvasId !== canvasId ||
        !end.turnId || ![project.sourceTurnId, project.latestTurnId].includes(end.turnId) ||
        (end.sessionId && project.sessionId !== end.sessionId) || !Number.isInteger(project.planVersion) ||
        !Array.isArray(project.tasks) || !project.tasks.length) throw new Error('eval_project_invalid');
    if (version !== undefined && project.planVersion < version) throw new Error('eval_project_invalid');
    version = project.planVersion;
    lastProject = project;
    if (setOfStableStatuses.has(project.status) && project.tasks.every(task => setOfStableStatuses.has(task.status)) &&
        ['completed', 'failed'].includes(project.summaryStatus)) return project;
    await onPoll?.();
    await delay(interval);
  } while (Date.now() < deadline);
  throw Object.assign(new Error('eval_project_timeout'), { graph: openTaskGraph({ project: lastProject }) });
}

export async function runScenario(request, scenario, canvasId, meter, restartHost) {
  const path = '/__eval/canvases/' + codec(canvasId);
  const turns = [];
  let sessionId;
  let canvas = await request(path, { create: true });
  for (const spec of scenario.turns) {
    if (meter.stopReason) break;
    const turn = { id: spec.id };
    turns.push(turn);
    const related = spec.manualEdit || spec.revision;
    let goalRevision;
    if (related) {
      const source = turns.find(item => item.id === related.sourceTurnId)?.end;
      const taskId = spec.manualEdit?.taskId ?? spec.revision.upstream;
      const exact = source?.goalTeam?.tasks?.find(task => task.id === taskId);
      if (!source?.turnId || !exact?.deliveryRef?.nodeId) continue;
      goalRevision = { sourceTurnId: source.turnId, taskIds: [taskId] };
      if (spec.manualEdit) {
        const { nodeId, kind } = exact.deliveryRef;
        if (kind !== spec.manualEdit.kind) continue;
        canvas = await request(path, { nodeId, kind, content: spec.manualEdit.content, revision: canvas.revision });
        goalRevision.editedNode = { taskId, nodeId };
      }
    }
    if (spec.newSession) {
      const created = await request('/api/assistant/sessions', { canvasId });
      sessionId = created.sessionId ?? created.data?.sessionId;
      if (!sessionId) throw new Error('eval_route_failed');
    }
    turn.canvasBefore = canvas;
    const stream = await request('/api/assistant/chat', { canvasId, sessionId, agentMode: 'super',
      permissionMode: goalRevision?.editedNode ? 'full-access' : 'canvas', message: spec.message, goalRevision });
    turn.end = terminalOf(stream, 'turn_end');
    if (!turn.end) throw new Error('eval_turn_incomplete');
    sessionId = turn.end?.sessionId || terminalOf(stream, 'session')?.sessionId || sessionId;
    turn.sessionId = sessionId;
    if (turn.end.goalProjectId) {
      const interrupt = scenario.id === 'fog-background' && restartHost;
      let restarted = false;
      turn.project = await waitForProject(request, canvasId, turn.end, { onPoll: interrupt ? async () => {
        if (!restarted && (await request('/__eval/codex')).interruptedAt > 0) {
          // Exercise the same pause/resume endpoints used by the dispatch panel.
          const route = '/api/assistant/goals/' + codec(turn.end.goalProjectId);
          const verify = (reply, paused) => {
            if (reply?.code !== 0 || reply.data?.id !== turn.end.goalProjectId ||
                (reply.data.paused ?? false) !== paused || reply.data.status !== 'running') {
              throw new Error('eval_project_invalid');
            }
          };
          verify(await request(route + '/pause', {}), true);
          await restartHost();
          verify(await request(route), true);
          verify(await request(route + '/resume', {}), false);
          restarted = true;
        }
      } : undefined });
      if (restarted) {
        const stats = await request('/__eval/codex');
        turn.resumed = stats.reclaimed && stats.reclaimedAt === stats.interruptedAt;
      }
    }
    turn.canvasAfter = canvas = await request(path);
  }
  return { turns, canvas };
}

// Keep graph evidence useful after the isolated canvas disappears. Never
// serialize model-supplied identifiers, drafts, feedback or error messages.
export function openTaskGraph(turn) {
  const tasks = turn.project?.tasks ?? turn.end?.goalTeam?.tasks ?? [];
  const index = id => id ? tasks.findIndex(t => t.id === id) : -1;
  const positive = n => Number.isSafeInteger(n) && n > 0 ? n : null;
  return tasks.map(t => {
    const source = index(t.requestedByTaskId);
    const owner = tasks[source];
    const joint = t.qualityGate === 'joint-review' || t.qualityGate === 'joint-repair';
    const findings = joint && Array.isArray(t.output?.findings) ? t.output.findings : [];
    const parents = t.dependsOn || [];
    const complete = joint && t.status === 'completed' && parents.length >= 2 &&
      Array.isArray(t.output?.missing) && !t.output.missing.length && findings.length === parents.length &&
      parents.every(id => findings.filter(f => f?.id === id && f.status === 'pass').length === 1);
    // Detect remaining parallel analysis on the same inputs without saving
    // the model's instructions. Same inputs alone do not establish duplication.
    const parallelAnalysis = joint ? tasks.filter(other => other.kind === 'analysis' && !other.qualityGate &&
      parents.length > 0 && other.dependsOn?.length === parents.length && parents.every(id => other.dependsOn.includes(id)) &&
      !tasks.some(child => child.dependsOn?.includes(other.id))).map(other => index(other.id)) : [];
    return {
      source, peer: index(t.replyAs), dependencies: (t.dependsOn || []).map(index),
      analysis: t.kind === 'analysis', reviewed: joint ? complete : t.output?.review?.approved === true,
      ...(joint ? { parallelAnalysis, findings: findings.length,
        missing: Array.isArray(t.output?.missing) ? t.output.missing.length : null } : {}),
      status: ['queued','running','completed','failed','blocked'].includes(t.status) ? t.status : 'unknown',
      gate: ['joint-review','joint-repair','review','repair'].includes(t.qualityGate) ? t.qualityGate : null,
      ...(t.status === 'failed' ? { savedDraft: t.hasRevisionDraft === true,
        failureClass: /额度|预算|上限/u.test(t.failure) ? 'limit' : /格式|截断/u.test(t.failure) ? 'format'
          : /未核实|未通过|审稿|审核/u.test(t.failure) ? 'review' : 'unknown' } : {}),
      revision: positive(t.revision), draft: positive(t.output?.review?.draftNumber),
      criteria: Array.isArray(t.acceptance?.checks) ? t.acceptance.checks.length : 0,
      size: typeof t.output?.text === 'string' ? t.output.text.length : 0,
      shots: Array.isArray(t.output?.rows) ? t.output.rows.length : 0,
      returned: !!owner && owner.dependsOn?.includes(t.id) === true && t.status === 'completed' && t.output?.review?.approved === true,
    };
  });
}

export function evaluateCase(scenario, evidence, meter, meterId, verdict) {
  const { checks, qa, prechecks } = evaluateSuperAgentScenario(scenario, evidence);
  const creative = checks.find(c => c.id.endsWith(':creative-quality'));
  if (creative && ['pass', 'fail'].includes(verdict)) creative.status = verdict;
  const counts = checks.reduce((totals, { status }) => {
    totals[status] = (totals[status] || 0) + 1;
    return totals;
  }, {});
  const terminal = evidence.turns.some(turn => turn.end);
  const skippedTurns = scenario.turns.filter(spec => !evidence.turns.some(t => t.id === spec.id && t.end)).length;
  const missing = checks.filter(c => c.status === 'unavailable' && !c.id.endsWith(':creative-quality')).length;
  return { id: scenario.id, status: !terminal && meter.stopReason ? 'blocked' : counts.fail || skippedTurns ? 'fail' :
      !terminal || counts.unavailable ? 'unchecked' : 'pass', reasonCode: meter.stopReason,
    failedChecks: checks.filter(c => c.status === 'fail').map(c => c.id),
    skippedTurns, missing, checks: counts, creativeReview: creative ? (creative.status === 'unavailable' ? 'unchecked' : creative.status) : undefined,
    projectDrafts: projectDrafts(evidence.turns), ...summarizeGoalDrafts(evidence.turns), ...meter.measure(meterId), qa, prechecks };
}

// The optional judge cannot erase objective results or turn insufficient
// evidence into a successful live run. Never retry an inconclusive verdict.
export async function reviewEvaluatedCase(row, scenario, evidence, request, meter, caseId, includeOther) {
  const creativeChecks = {};
  let verdict, failure;
  try {
    verdict = await reviewOpenCreation(scenario, evidence, request, includeOther, creativeChecks);
  } catch (error) {
    failure = publicSuperAgentStop(error?.message);
  }
  await meter.drain();
  const result = verdict ? evaluateCase(scenario, evidence, meter, caseId, verdict)
    : { ...row, ...meter.measure(caseId), reasonCode: meter.stopReason || failure || 'eval_review_incomplete' };
  return { ...result, creativeChecks };
}

async function saveReport(out, data, options) {
  const summary = summarizeSuperAgentRuns(data);
  await mkdir(out, { recursive: true, mode: 0o700 });
  await writeFile(path.join(out, 'super-agent-p4.md'), renderSuperAgentMarkdown(summary, options) + '\n', { mode: 0o600 });
  await writeFile(path.join(out, 'super-agent-p4.json'), JSON.stringify({ mode: options.mode,
    ...(options.codex ? { runtime: 'codex', requestUnit: options.mode === 'fixture' ? 'evaluation_step' : 'cli_invocation' } : {}),
    ...(options.stopReason ? { stopReason: options.stopReason } : {}), ...summary }, null, 2) + '\n', { mode: 0o600 });
}

export function codexMeter(request, limit) {
  let calls = null;
  let stopReason;
  return {
    get stopReason() { return stopReason; },
    async drain() {
      try {
        const stats = await request('/__eval/codex');
        if (!Number.isSafeInteger(stats.calls) || stats.calls < (calls ?? 1) || stats.calls > limit) throw new Error();
        calls = stats.calls;
        stopReason = stats.stop || undefined;
      } catch {
        // A judge may already have spent another call. Never carry the
        // pre-review reading into a subsequent scenario's allocation.
        calls = null;
        stopReason = 'eval_route_failed';
      }
    },
    measure: () => ({ requestCount: calls, usage: null, costCny: null }),
  };
}

async function creativeTransportFixture({ request }) {
  const empty = await request('/__eval/canvases/p4-creative-empty', { create: true });
  const canvasId = 'p4-creative-board';
  const route = '/__eval/canvases/' + canvasId;
  const original = await request(route, { create: true, fixture: 'storyboard-40' });
  const stream = await request('/api/assistant/chat', { canvasId, agentMode: 'super', permissionMode: 'canvas',
    message: '只改第 33 镜的图片提示词并写回原分镜表，小猫缩小到画面四分之一，其余镜头和机位、时长都不变。' });
  const end = terminalOf(stream, 'turn_end');
  const board = await request(route);
  const expected = structuredClone(original.nodes[0].metadata.storyboard.rows);
  expected[32].imageGenerationPrompt = '紫猫回头，金色皇冠反光，乘着纸飞机，小猫占画面四分之一。';
  return { pass: empty.nodes.length === 0 && board.revision > original.revision &&
    isDeepStrictEqual(board.nodes[0]?.metadata?.storyboard?.rows, expected) &&
    !end?.error && end?.reply === '仅供测试的私密答复' };
}

async function runCreativeTransport(values) {
  const config = JSON.parse(await readFile(values.config, 'utf8'));
  const { runtime, model, limit } = config.codex ?? {};
  if (!['codex', 'antigravity'].includes(runtime) || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/u.test(model ?? '') ||
      !Number.isSafeInteger(limit) || limit < 1 || limit > 24 || limit !== Number(values['max-requests']) ||
      values.runs !== '1' || values['free-local'] || values['budget-cny'] || config.openReview || config.fogReview) {
    throw new Error('eval_limits_invalid');
  }
  if (values.preflight) return;
  const out = values.out;
  const request = client(config);
  const fixture = config.fixture === true;
  const report = { scenario: 'creative-harness', mode: fixture ? 'fixture' : 'real', runtime, model, limit,
    requestUnit: fixture ? 'evaluation_step' : 'cli_invocation', requestCount: null, tools: [], stop: '', pass: false };
  await mkdir(out, { recursive: true, mode: 0o700 });
  let stopHost;
  try {
    const run = fixture ? creativeTransportFixture : (await import('./creative-harness.mjs')).runCreativeHarness;
    stopHost = await startHost(config, { baseUrl: 'https://catstv-local-model.invalid/v1', token: 'local-runtime' },
      { model, api: 'openai-completions' }, limit);
    const result = await run({ request, runtime, model, out, limit, fixture });
    report.pass = result?.pass === true;
  } catch (error) {
    report.stop = publicSuperAgentStop(error?.message);
  } finally {
    await stopHost?.();
    try {
      const stats = await request('/__eval/cli');
      if (stats.runtime !== runtime || stats.limit !== limit || !Number.isSafeInteger(stats.calls) ||
          stats.calls < 0 || stats.calls > limit || stats.tools.length !== stats.calls) throw new Error();
      report.tools = stats.tools.map(({ count, names }) => {
        if (!Array.isArray(names) || names.length !== count || names.some(name =>
          typeof name !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/u.test(name))) throw new Error();
        return { count, names };
      });
      report.requestCount = stats.calls;
      if (stats.stop) report.stop = publicSuperAgentStop(stats.stop);
    } catch {
      report.stop = 'eval_route_failed';
    }
    if (report.stop || !report.requestCount) report.pass = false;
    await writeFile(path.join(out, 'creative-harness-transport.json'), JSON.stringify(report, null, 2) + '\n', { mode: 0o600 });
    console.log(`Creative harness ${runtime} ${report.requestCount ?? '?'}/${limit} ${report.stop || (report.pass ? 'pass' : 'fail')}`);
    if (!report.pass) process.exitCode = 1;
  }
}

async function main(argv) {
  const { values } = parseArgs({ args: argv, options: {
    config: { type: 'string' }, scenario: { type: 'string', default: 'all' }, runs: { type: 'string', default: '1' },
    out: { type: 'string' }, 'budget-cny': { type: 'string' }, 'free-local': { type: 'boolean' },
    'max-requests': { type: 'string', default: '300' }, 'preflight': { type: 'boolean' },
  } });
  if (!values.out) throw new Error('eval_output_required');
  if (values.scenario === 'creative-harness') return runCreativeTransport(values);
  const scenarios = resolveSuperAgentScenarios(values.scenario);
  const requestedRuns = Number(values.runs);
  const maxRequests = Number(values['max-requests']);
  if (!Number.isSafeInteger(requestedRuns) || requestedRuns < 1 || requestedRuns > 20 ||
    !Number.isSafeInteger(maxRequests) || maxRequests < 1) throw new Error('eval_limits_invalid');
  const config = values.config ? JSON.parse(await readFile(values.config, 'utf8')) : null;
  const mode = config?.fixture === true ? 'fixture' : 'real';
  const options = { mode, freeLocal: values['free-local'] };
  const rows = [];
  const skipped = new Set();
  for (let run = 1; run <= requestedRuns; run++) for (const scenario of scenarios) skipped.add(`${run}:${scenario.id}`);
  let proxy, stopHost;
  try {
    const cli = config?.codex;
    if (!cli && values.scenario === 'fog-background') throw new Error('eval_limits_invalid');
    if (cli && (values['free-local'] || values['budget-cny'] || scenarios.length !== 1 || requestedRuns !== 1 ||
        cli.limit !== maxRequests || !cli.model)) throw new Error('model_unconfigured');
    if (cli) options.codex = true;
    const model = cli ? { model: cli.model, api: 'openai-completions' } : readSuperAgentModel({ freeLocal: options.freeLocal, budgetCny: values['budget-cny'] === undefined ?
      undefined : Number(values['budget-cny']) });
    if (model.freeGemini) options.freeGemini = true;
    if (values.preflight) return;
    if (!config) throw new Error('eval_backend_missing');
    let activeCase;
    const request = client(config);
    const meter = cli ? codexMeter(request, cli.limit) : createSuperAgentMeter({ budget: model.budget, freeLocal: model.freeLocal, freeGemini: model.freeGemini, maxRequests });
    proxy = cli ? { baseUrl: 'https://catstv-local-model.invalid/v1', token: 'local-runtime' }
      : await startSuperAgentModelProxy(model, meter, () => activeCase);
    // The independent judge runs through the proxy, outside the worker host.
    // Keep its call out of the planning balance, including after a restart.
    const reviewOpen = cli && openCases.includes(scenarios[0].id) &&
      (config.openReview || (config.fogReview && scenarios[0].id.startsWith('fog-')));
    const hostConfig = { ...config, reviewReserve: reviewOpen ? 1 : 0 };
    stopHost = await startHost(hostConfig, proxy, model, config.maxPerTurn || 24);
    const progressLog = path.join(values.out, 'super-agent-p4.md');
    for (let run = 1; run <= requestedRuns && !options.stopReason && !meter.stopReason; run++) {
      for (const scenario of scenarios) {
        if (meter.stopReason) break;
        activeCase = `${run}:${scenario.id}`;
        try {
          const evidence = await runScenario(request, scenario, `p4-${run}-${scenario.id}`, meter, cli ? async () => {
            await stopHost(true);
            stopHost = await startHost(hostConfig, proxy, model, config.maxPerTurn || 24, (await request('/__eval/codex')).calls);
          } : undefined);
          await meter.drain();
          let row = evaluateCase(scenario, evidence, meter, activeCase);
          if (openCases.includes(scenario.id)) {
            const graph = openTaskGraph(evidence.turns[0]);
            await mkdir(values.out, { recursive: true, mode: 0o700 });
            await writeFile(path.join(values.out, scenario.id + '-' + run + '.json'), JSON.stringify(graph), { mode: 0o600 });
          }
          if (reviewOpen && !meter.stopReason && row.requestCount < cli.limit &&
              row.status === 'unchecked' && !row.missing && row.creativeReview === 'unchecked') {
            row = await reviewEvaluatedCase(row, scenario, evidence, request, meter, activeCase, config.openReview);
          }
          if (mode === 'real' && reviewOpen && row.status === 'unchecked' && !row.missing) {
            options.stopReason = row.reasonCode || meter.stopReason || 'eval_review_incomplete';
          }
          rows.push(row);
          if (cli && scenario.id === 'revision-rework' && mode === 'real') {
            const diagnostic = revisionDiagnostics(scenario, evidence);
            await mkdir(values.out, { recursive: true, mode: 0o700 });
            await writeFile(path.join(values.out, 'revision-diagnostics.json'), JSON.stringify(diagnostic, null, 2), { mode: 0o600 });
          }
        } catch (error) {
          await meter.drain();
          if (openCases.includes(scenario.id) && error.message === 'eval_project_timeout' && Array.isArray(error.graph)) {
            await mkdir(values.out, { recursive: true, mode: 0o700 });
            await writeFile(path.join(values.out, scenario.id + '-' + run + '-timeout.json'), JSON.stringify(error.graph), { mode: 0o600 });
          }
          // The API can keep running after a dropped observer. Stop this host
          // before any later model request could be attributed to a new case.
          options.stopReason = publicSuperAgentStop(meter.stopReason || error.message);
          rows.push({ id: scenario.id, status: 'blocked', reasonCode: options.stopReason, ...meter.measure(activeCase) });
        }
        skipped.delete(activeCase);
        await saveReport(values.out, rows, { ...options, stopReason: options.stopReason || meter.stopReason });
        console.log(`P4 ${scenario.id} ${rows.at(-1).status}`);
        if (options.stopReason) break;
        activeCase = undefined;
      }
    }
    options.stopReason ||= meter.stopReason;
    if (mode === 'real' && (options.stopReason || rows.some(row =>
      row.status === 'blocked' || row.status === 'fail' || row.missing))) process.exitCode = 1;
    console.log(`P4 report: ${progressLog}`);
  } catch (error) {
    options.stopReason = publicSuperAgentStop(error.code || error.message);
    process.exitCode = 1;
  } finally {
    await stopHost?.();
    await proxy?.close?.();
    if (!values.preflight || options.stopReason) {
      for (const key of skipped) rows.push({ id: key.slice(key.indexOf(':') + 1), status: 'blocked', reasonCode: options.stopReason });
      await saveReport(values.out, rows, options);
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main(process.argv.slice(2)).catch(() => {
    console.error('Super Agent 评测启动失败，请检查参数和输出目录。');
    process.exitCode = 1;
  });
}
