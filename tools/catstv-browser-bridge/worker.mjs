import { readVisibleSkill } from './skill-page.mjs';
import { channelForURL, downloadPageMedia, flowMusicPage, flowPage, geminiPage, readPageMedia } from './pages.mjs';
import { createFlowProject, flowMusicAccess, isRecoveryTask, openCreationTab, permanentSession } from './creation-tabs.mjs';

import { loadRoute, recordIntent, recordTurn, saveRoute } from './project-sessions.mjs';

const workerPath = '/api/assistant/local-creation/browser/worker/';
const alarm = 'catstv-google-bridge';
const pages = { 'google-flow': flowPage, 'gemini-web': geminiPage, 'flow-music': flowMusicPage };
const providers = Object.keys(pages);
const delay = 2400;
const waitLimit = 9 * 60_000;
let ticking;
let timer;
async function workerRequest(origin, path, secret, body, mime = 'application/json', settings) {
    const response = await fetch(`${origin}${workerPath}${path}`, {
        method: 'POST', redirect: 'error', credentials: 'omit', cache: 'no-store',
        headers: { 'Content-Type': mime, ...(secret ? { Authorization: `Bearer ${secret}` } : {}),
            ...(settings ? { 'X-Catstv-Creation-Settings': encodeURIComponent(JSON.stringify(settings)) } : {}) }, body,
    });
    if (!response.ok) throw Object.assign(new Error(`Cat’s TV ${response.status}`), { status: response.status });
    return (await response.json()).data;
}

async function onTab(tabId, url, func, args, { world = 'ISOLATED' } = {}) {
    const tab = await chrome.tabs.get(tabId);
    if (tab.url !== url || (tab.pendingUrl && tab.pendingUrl !== url)) throw new Error('The selected Google tab has changed');
    const [entry] = await chrome.scripting.executeScript({ target: { tabId }, func, args, world });
    return entry?.result;
}

async function statusOf(binding, provider, options = {}) {
    if (!binding || channelForURL(binding.url) !== provider) return false;
    return onTab(binding.tabId, binding.url, pages[provider], ['health', { ...options, expectedURL: binding.url }]).catch(() => false);
}

async function finish(connection, task, outcome, body = '', mime = 'text/plain', settings) {
    await workerRequest(connection.origin, `result/${task.id}/${outcome}`, connection.secret, body, mime, settings).catch(error => {
        if (error.status !== 404) throw error;
    });
    await chrome.storage.session.remove('active');
}

async function updateActive(state) {
    await chrome.storage.session.set({ active: state });
}

const probe = { action: 'check', request: {} };

async function resolvePage(channel, task, legacyMusic = false) {
    const saved = await loadRoute(chrome.storage, channel, task);
    if (saved.outcome) return saved;
    if (saved.receipt && channel === 'flow-music') legacyMusic = !saved.route.url.endsWith('?side=1');
    if (channel === 'flow-music' && task.sessionScope && !saved.receipt && saved.route &&
        legacyMusic === saved.route.url.endsWith('?side=1')) saved.route = undefined;
    const opened = await openCreationTab(chrome.tabs, {
        channel, task, route: saved.route, legacyMusic, ready: statusOf,
        createProject: (id, url) => (legacyMusic ? onTab(id, url, flowMusicPage, ['create', {}]) :
            onTab(id, url, createFlowProject, [])).catch(() => 'waiting'),
    });
    if (opened.binding) await saveRoute(chrome.storage, channel, task, opened.binding);
    return { ...opened, receipt: saved.receipt };
}

async function refreshCatalog(channel, binding, modelCatalog) {
    const result = await onTab(binding.tabId, binding.url, pages[channel],
        ['catalog', { prepare: true, expectedURL: binding.url }]).catch(() => null);
    if (!['models', 'imageModels', 'videoModels', 'audioModels'].some(key => result?.[key]?.length)) return false;
    await chrome.storage.local.set({ modelCatalog: { ...modelCatalog, [channel]: result } });
    return true;
}

async function openTask(active, modelCatalog) {
    const { task, channel } = active;
    const recovering = isRecoveryTask(task);
    const check = task.action === 'check';
    let legacyMusic = false;
    if (channel === 'flow-music' && !recovering) {
        // Producer settings are exposed only on the main chat. Never use its
        // editor for creation, and do not make it the project's conversation.
        const main = await resolvePage(channel, probe);
        if (!main.binding) return main;
        const { tabId, url } = main.binding;
        if (check && !await refreshCatalog(channel, main.binding, modelCatalog)) return { outcome: 'controls' };
        if (!task.sessionScope && check) return main;
        const configured = await onTab(tabId, url, flowMusicPage, ['configure', {
            model: task.request.model, expectedURL: url,
        }]);
        if (!configured?.configured) return { outcome: configured?.outcome || 'controls' };
        legacyMusic = configured.legacy === true;
    }
    const opened = await resolvePage(channel, task, legacyMusic);
    if (check && opened.binding && channel !== 'flow-music' &&
        !await refreshCatalog(channel, opened.binding, modelCatalog)) return { outcome: 'controls' };
    return opened;
}

async function tick() {
    const { connection, modelCatalog = {} } = await chrome.storage.local.get(['connection', 'modelCatalog']);
    if (!connection) return;
    let { active } = await chrome.storage.session.get('active');
    const accessible = await Promise.all(providers.map(provider => {
        const url = provider === 'flow-music' ? flowMusicAccess.origins[0] :
            provider === 'google-flow' ? 'https://flow.google.com/*' : 'https://gemini.google.com/*';
        return chrome.permissions.contains({ origins: [url] });
    }));
    const launch = Object.fromEntries(providers.map((provider, index) => [provider, accessible[index]]));
    const checks = await Promise.all(providers.map(async provider => {
        const { route } = await loadRoute(chrome.storage, provider, probe);
        return launch[provider] && await statusOf(route, provider) === true;
    }));
    const catalog = Object.fromEntries(providers.filter(p => launch[p] && modelCatalog[p]).map(p => [p, modelCatalog[p]]));
    if (catalog['gemini-web']) {
        const gemini = catalog['gemini-web'];
        catalog['gemini-web'] = { ...gemini, imageModels: [...new Set([...(gemini.imageModels || []), 'gemini-flow-shot-explorer'])] };
    }
    const poll = verifyOnly => workerRequest(connection.origin, 'poll', connection.secret, JSON.stringify(verifyOnly ? { verifyOnly: true } : {
        projectSessions: true, extensionVersion: chrome.runtime.getManifest().version,
        flow: checks[0], gemini: checks[1], flowAudio: checks[2], flowRecovery: true, mediaRecovery: true,
        audioRecovery: true, geminiImageEdit: true, flowImageEdit: true, geminiVideoRecovery: true, flowSettings: true, modelCatalog: catalog, launch,
    }));
    const { task, activeTaskId } = await poll();
    if (active && !task && active.task.id !== activeTaskId) return chrome.storage.session.remove('active');
    if (task && active?.task.id !== task.id) {
        const channel = task.provider === 'google-flow' && task.request.kind === 'audio' ? 'flow-music' : task.provider;
        active = { task, channel, phase: 'opening', started: Date.now() };
        await updateActive(active);
    }
    // Full browser restarts clear storage.session. Release a stranded claim
    // without retrying submission. Its durable receipt remains available.
    if (!active && activeTaskId) return finish(connection, { id: activeTaskId }, 'timeout');
    if (!active) return;
    const current = active.task;
    const channel = active.channel;
    if (!launch[channel] || (current.action !== 'check' && (!current.sessionScope || !current.jobKey))) {
        return finish(connection, current, 'controls');
    }
    if (Date.now() - active.started > waitLimit) return finish(connection, current, 'timeout');
    if (active.phase === 'opening') {
        const opened = await openTask(active, modelCatalog).catch(() => ({ outcome: 'controls' }));
        if (!opened.binding) return finish(connection, current, opened.outcome);
        if (current.action === 'check') {
            if (current.sessionScope) await chrome.tabs.update(opened.binding.tabId, { active: true });
            return finish(connection, current, 'completed');
        }
        const { binding, receipt } = opened;
        active = { ...active, binding, receipt, previous: receipt?.previous, previousQueries: receipt?.previousQueries,
            phase: receipt ? 'retrieving' : 'new' };
        await updateActive(active);
    }
    const retrieving = active.phase === 'retrieving';
    const tab = await chrome.tabs.get(active.binding.tabId).catch(() => null);
    if (active.phase !== 'new' && (!tab || tab.url !== active.binding.url)) {
        // Only a just-submitted, previously blank tab can acquire a new URL.
        // Confirm the exact turn in it before persisting that transition.
        if (tab && !retrieving && !permanentSession(channel, active.binding.url) && permanentSession(channel, tab.url)) {
            if (channel === 'flow-music' && active.binding.url.endsWith('?side=1') && !tab.url.endsWith('?side=1')) {
                return finish(connection, current, 'existing_missing');
            }
            const identity = await onTab(tab.id, tab.url, pages[channel], ['identity', {
                ...current.request, previousQueries: active.previousQueries, bridgeTaskId: current.id, expectedURL: tab.url,
            }]).catch(() => null);
            if (!identity?.matched) return;
            active = { ...active, binding: { tabId: tab.id, url: tab.url } };
            active.receipt = await recordTurn(chrome.storage, active, { turnId: identity.turnId });
        } else {
            const reopened = await openCreationTab(chrome.tabs, {
                channel, task: { ...current, request: { ...current.request, existingMedia: true } },
                route: active.binding, ready: statusOf, legacyMusic: channel === 'flow-music' && !active.binding.url.endsWith('?side=1'),
            });
            if (!reopened.binding) return finish(connection, current, reopened.outcome);
            active = { ...active, binding: reopened.binding };
        }
        await updateActive(active);
    }
    const call = (action, ...extra) => onTab(active.binding.tabId, active.binding.url, pages[channel], [action, {
        ...current.request, ...(action === 'submit' && current.reference ? { reference: current.reference } : {}),
        previousQueries: active.previousQueries, bridgeTaskId: current.id, expectedURL: active.binding.url,
        turnId: active.receipt?.turnId, expectedTrack: active.receipt?.trackPath,
        expectedFlow: active.receipt?.resultId, ...active.flowMatch,
    }, ...extra]);
    if (active.phase === 'new') {
        await chrome.tabs.update(active.binding.tabId, { active: true });
        if (active.receipt) return finish(connection, current, 'existing_missing');
        const prepared = await call('prepare').catch(() => ({ outcome: 'controls' }));
        if (!prepared?.previous) return finish(connection, current, prepared?.outcome || 'controls');
        // Opening a tab can take seconds. A cancelled job must not reach the composer.
        const verified = await poll(true);
        if (verified.activeTaskId !== current.id) return chrome.storage.session.remove('active');
        // Write the intent before the click. A restart may only observe it.
        const { reference: _reference, ...task } = current;
        active = { ...active, task, phase: 'observing', previous: prepared.previous, previousQueries: prepared.previousQueries };
        active.receipt = await recordIntent(chrome.storage, active);
        await updateActive(active);
        const submitted = await call('submit').catch(() => null);
        if (submitted?.outcome) return finish(connection, current, submitted.outcome);
        return;
    }
    if (channel === 'google-flow' || !active.receipt?.confirmed) {
        const identity = await call('identity', active.previous || []).catch(() => null);
        if (channel === 'google-flow' && current.request.kind === 'image' && identity?.loading) return;
        if (!identity?.matched) return retrieving ? finish(connection, current, 'existing_missing') : undefined;
        if (channel === 'google-flow') active.flowMatch = { flowTile: identity.flowTile, mediaId: identity.mediaId };
        if (!active.receipt.confirmed) {
            if (!permanentSession(channel, active.binding.url)) return;
            active.receipt = await recordTurn(chrome.storage, active, { turnId: identity.turnId, resultId: identity.resultId });
            await updateActive(active);
        }
    }
    const flowSettings = async () => (await call('settings', active.previous || []).catch(() => null))?.settings;
    if (current.action === 'settings' && channel === 'google-flow') {
        const settings = await flowSettings();
        return finish(connection, current, settings ? 'completed' : 'existing_missing', '', 'text/plain', settings);
    }
    const saveMedia = async (encoded, flowProjectURL) => finish(connection, current, 'completed', Uint8Array.from(atob(encoded), c => c.charCodeAt(0)),
        'application/octet-stream', channel === 'google-flow' ? await flowSettings() : flowProjectURL ? { flowProjectUrl: flowProjectURL } : undefined);
    const originalMedia = (trackPath, submittedPrompt) => onTab(active.binding.tabId, active.binding.url, downloadPageMedia,
        [submittedPrompt || current.request.prompt, active.previous || [], active.phase === 'retrieving', current.request.kind, channel, trackPath ?? null,
            { url: active.binding.url, previousQueries: active.previousQueries, ...active.flowMatch }], { world: 'MAIN' }).catch(() => ({ outcome: 'media' }));
    // Flow exposes a thumbnail in the gallery. Only its download control
    // provides the original picture, including on recovery.
    if (channel === 'google-flow' && ['video', 'image'].includes(current.request.kind)) {
        const original = await originalMedia();
        if (original?.encoded) return saveMedia(original.encoded);
        if (original?.outcome) return finish(connection, current, original.outcome);
        return;
    }
    const result = await call('observe', active.previous || []).catch(() => null);
    if (result?.outcome) return finish(connection, current, result.outcome);
    if (result?.trackPath && !retrieving && !active.receipt.trackPath) {
        active.receipt = await recordTurn(chrome.storage, active, { trackPath: result.trackPath });
        await updateActive(active);
    }
    if (result?.text) {
        // The completion control can disappear before the final markdown update.
        if (result.text !== active.lastText) return updateActive({ ...active, lastText: result.text });
        return finish(connection, current, 'completed', result.text);
    }
    if ((result?.flowProjectURL || current.request.imageEdit === 'layers') && result?.sources?.length) {
        if (result.sources.length > 32) return finish(connection, current, 'media');
        const signature = JSON.stringify(result.sources);
        if (active.gallery !== signature) return updateActive({ ...active, gallery: signature });
        const images = [];
        let total = 0;
        for (const source of result.sources) {
            const data = await onTab(active.binding.tabId, active.binding.url, readPageMedia, [source]).catch(() => null);
            if (!data) return finish(connection, current, 'media');
            const bytes = Uint8Array.from(atob(data), c => c.charCodeAt(0));
            total += bytes.length;
            if (total > 80 * 1024 * 1024) return finish(connection, current, 'media');
            images.push(bytes);
        }
        return finish(connection, current, 'completed', new Blob(images), 'application/octet-stream',
            { flowProjectUrl: result.flowProjectURL, imageSizes: images.map(image => image.length) });
    }
    if (result?.source) {
        const encoded = await onTab(active.binding.tabId, active.binding.url, readPageMedia, [result.source]).catch(() => null);
        if (encoded) return saveMedia(encoded, result.flowProjectURL);
    }
    if ((channel === 'google-flow' && (result?.source || active.phase === 'retrieving')) ||
        (channel === 'gemini-web' && result?.download) || (channel === 'flow-music' && result?.trackPath)) {
        const original = await originalMedia(result?.trackPath, result?.submittedPrompt);
        if (original?.encoded) return saveMedia(original.encoded, result?.flowProjectURL);
        if (original?.outcome) return finish(connection, current, original.outcome);
    }
    if (result?.source) return finish(connection, current, 'media');
}

function wake() {
    if (ticking) return ticking;
    clearTimeout(timer);
    ticking = tick().catch(async error => {
        if (error.status === 401) {
            await chrome.storage.local.remove('connection');
            await chrome.storage.session.remove('active');
        }
    }).finally(() => {
        ticking = undefined;
        timer = setTimeout(() => void wake(), delay);
    });
    return ticking;
}

function ensureAlarm() {
    return chrome.alarms.create(alarm, { periodInMinutes: 0.5 });
}
chrome.runtime.onStartup.addListener(() => { void ensureAlarm().then(wake); });
chrome.runtime.onInstalled.addListener(() => { void ensureAlarm().then(wake); });
chrome.alarms.onAlarm.addListener(event => { if (event.name === alarm) void wake(); });
chrome.tabs.onRemoved.addListener(() => void wake());
chrome.tabs.onUpdated.addListener((_id, info) => { if (info.status === 'complete') void wake(); });

chrome.runtime.onMessageExternal.addListener((message, sender, respond) => {
    if (message?.type !== 'catstv-browser-bridge-pair' || !/^[a-f0-9]{64}$/.test(message.code || '')) return;
    let page;
    try { page = new URL(sender.url); } catch { return; }
    if (!['127.0.0.1', 'localhost'].includes(page.hostname) || page.protocol !== 'http:' || sender.origin !== page.origin) return;
    chrome.storage.session.set({ pending: { origin: page.origin, code: message.code, expires: Date.now() + 5 * 60_000 } })
        .then(() => respond({ ok: true }), () => respond({ ok: false }));
    return true;
});

async function previewSelectedSkill(tabId, provider) {
    const { connection } = await chrome.storage.local.get('connection');
    if (!connection?.origin) throw new Error('请先配对 Cat’s TV。');
    const [{ result }] = await chrome.scripting.executeScript({ target: { tabId }, func: readVisibleSkill });
    if (result?.provider !== provider || result.error) throw new Error(result?.error || '请打开所选技能详情。');
    const payload = 'CATSTV-SKILL/1\n' + JSON.stringify(result);
    if (payload.length > 2000000) throw new Error('技能内容超过导入上限。');
    await deliverSkill(connection, payload);
}

async function deliverSkill(connection, payload) {
    if (!connection?.secret) throw new Error('请先在 Cat’s TV 客户端绑定扩展。');
    try {
        const result = await workerRequest(connection.origin, 'skill', connection.secret, JSON.stringify({ payload }));
        if (!result?.received) throw new Error();
    } catch (error) {
        if (error.status === 409) throw new Error('请先处理客户端中等待预览的 Skill。');
        if (error.status === 400) throw new Error('未能识别技能，请重新打开详情页。');
        throw new Error('无法送达，请打开新版 Cat’s TV 客户端并重新绑定。');
    }
}

async function discoverDesktop() {
    try {
        const response = await fetch('http://127.0.0.1:19746/pairing', {
            method: 'POST', redirect: 'error', credentials: 'omit', cache: 'no-store', signal: AbortSignal.timeout(1200),
        });
        if (!response.ok) return;
        const { origin, code } = await response.json();
        if (!/^http:\/\/127\.0\.0\.1:[0-9]{1,5}$/.test(origin) || !/^[a-f0-9]{64}$/.test(code)) return;
        await chrome.storage.session.set({ pending: { origin, code, expires: Date.now() + 300000 } });
    } catch { /* No active desktop pairing request. */ }
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
    const jimeng = message?.type === 'jimeng-preview' && sender.origin === 'https://jimeng.jianying.com';
    const lovart = message?.type === 'lovart-preview' && ['https://www.lovart.ai', 'https://lovart.ai'].includes(sender.origin);
    if ((jimeng || lovart) && sender.id === chrome.runtime.id && sender.tab?.id && sender.frameId === 0) {
        previewSelectedSkill(sender.tab.id, jimeng ? '即梦' : 'Lovart').then(() => respond({ ok: true }), error => respond({ ok: false, error: error.message }));
        return true;
    }
    if (sender.url !== chrome.runtime.getURL('popup.html')) return;
    handlePopup(message).then(data => respond({ ok: true, data }), error => respond({ ok: false, error: error.message }));
    return true;
});

async function handlePopup(message) {
    if (message.type === 'status') await discoverDesktop();
    const { active, pending } = await chrome.storage.session.get(['active', 'pending']);
    const { connection } = await chrome.storage.local.get('connection');
    if (message.type === 'skill-preview') return deliverSkill(connection, message.payload);
    if (message.type === 'confirm') {
        if (active || !pending || Date.now() >= pending.expires) throw new Error('连接请求已过期或渠道正在生成');
        const result = await workerRequest(pending.origin, 'pair', '', JSON.stringify({ code: pending.code }));
        await chrome.storage.local.set({ connection: { origin: pending.origin, secret: result.secret } });
        await chrome.storage.session.remove('pending');
    } else if (message.type === 'music-access') {
        if (!await chrome.permissions.contains(flowMusicAccess)) throw new Error('请允许扩展访问 Flow Music');
    } else if (message.type === 'status') {
        return { origin: connection?.origin, pending: pending && Date.now() < pending.expires ? pending.origin : null,
            active: Boolean(active) };
    } else {
        throw new Error('不支持的扩展操作');
    }
    void ensureAlarm().then(wake);
}
