import { readVisibleSkill } from './skill-page.mjs';
import { sendSkillPreview } from './tapnow.mjs';
import { channelForURL, downloadPageMedia, flowMusicPage, flowPage, geminiPage, readPageMedia } from './pages.mjs';
import { createFlowProject, flowMusicAccess, isRecoveryTask, openCreationTab } from './creation-tabs.mjs';

const workerPath = '/api/assistant/local-creation/browser/worker/';
const alarm = 'catstv-google-bridge';
const pages = { 'google-flow': flowPage, 'gemini-web': geminiPage, 'flow-music': flowMusicPage };
const providers = Object.keys(pages);
const delay = 2400;
const waitLimit = 9 * 60_000;
let ticking;
let timer;
const catalogs = new Map();
const flowRetrySources = new Map();
const catalogRefresh = 120_000;

function boundCatalog(provider, binding) {
    const cached = catalogs.get(provider);
    return cached?.key === binding?.tabId + ":" + binding?.url ? cached : undefined;
}

async function discoverCatalog(provider, binding) {
    if (!binding || channelForURL(binding.url) !== provider) return;
    const prior = boundCatalog(provider, binding);
    if (prior && Date.now() < prior.next) return;
    const key = binding.tabId + ":" + binding.url;
    const result = await onTab(binding.tabId, binding.url, pages[provider], ["catalog", {}],
        { followChannel: provider === "google-flow" ? undefined : provider }).catch(() => null);
    const available = result && ["models", "imageModels", "videoModels", "audioModels"]
        .some(field => Array.isArray(result[field]) && result[field].length > 0);
    catalogs.set(provider, { key, next: Date.now() + (available ? catalogRefresh : 15_000),
        value: available ? { ...prior?.value, ...result } : prior?.value });
    if (available) return result;
}

async function workerRequest(origin, path, secret, body, mime = 'application/json', settings) {
    const response = await fetch(`${origin}${workerPath}${path}`, {
        method: 'POST', redirect: 'error', credentials: 'omit', cache: 'no-store',
        headers: { 'Content-Type': mime, ...(secret ? { Authorization: `Bearer ${secret}` } : {}),
            ...(settings ? { 'X-Catstv-Creation-Settings': encodeURIComponent(JSON.stringify(settings)) } : {}) }, body,
    });
    if (!response.ok) throw Object.assign(new Error(`Cat’s TV ${response.status}`), { status: response.status });
    return (await response.json()).data;
}

async function onTab(tabId, url, func, args, { followChannel, world = 'ISOLATED' } = {}) {
    const tab = await chrome.tabs.get(tabId);
    if (tab.url !== url && (!followChannel || channelForURL(tab.url) !== followChannel)) throw new Error('The selected Google tab has changed');
    const [entry] = await chrome.scripting.executeScript({ target: { tabId }, func, args, world });
    return entry?.result;
}

async function statusOf(binding, provider) {
    if (!binding || channelForURL(binding.url) !== provider) return false;
    try {
        return Boolean(await onTab(binding.tabId, binding.url, pages[provider], ['health', {}], { followChannel: provider === 'google-flow' ? undefined : provider }));
    } catch {
        return false;
    }
}

async function restoreSelectedTab(binding, provider) {
    if (!binding || channelForURL(binding.url) !== provider) return binding;
    const original = await chrome.tabs.get(binding.tabId).catch(() => null);
    if (original?.url === binding.url || (provider !== "google-flow" && channelForURL(original?.url) === provider)) return binding;
    // Only reuse the exact page that was previously approved. In particular,
    // a different Flow project or Gemini conversation needs an explicit bind.
    const tabs = await chrome.tabs.query({ url: new URL(binding.url).origin + "/*" }).catch(() => []);
    const matching = tabs.filter(tab => tab.url === binding.url);
    if (matching.length !== 1) return binding;
    const restored = { ...binding, tabId: matching[0].id };
    return await statusOf(restored, provider) ? restored : binding;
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

async function tick() {
    const { connection, bindings = {}, managedTabs = {}, modelCatalog = {} } =
        await chrome.storage.local.get(['connection', 'bindings', 'managedTabs', 'modelCatalog']);
    if (!connection) return;
    let { active } = await chrome.storage.session.get('active');
    const accessible = await Promise.all(providers.map(provider => {
        const url = provider === "flow-music" ? flowMusicAccess.origins[0] :
            provider === "google-flow" ? "https://flow.google.com/*" : "https://gemini.google.com/*";
        return chrome.permissions.contains({ origins: [url] });
    }));
    const tabs = await Promise.all(providers.map(async provider =>
        restoreSelectedTab(managedTabs[provider] ?? bindings[provider], provider)));
    const checks = await Promise.all(providers.map((provider, index) => statusOf(tabs[index], provider)));
    const launch = Object.fromEntries(providers.map((provider, index) => [provider, accessible[index]]));
    const catalog = Object.fromEntries(providers.flatMap((provider, index) => {
        const entry = checks[index] && boundCatalog(provider, tabs[index])?.value || modelCatalog[provider];
        return entry && (checks[index] || launch[provider]) ? [[provider, entry]] : [];
    }));
    if (catalog['gemini-web'] && launch['gemini-web']) {
        const gemini = catalog['gemini-web'];
        catalog['gemini-web'] = { ...gemini, imageModels: [...(gemini.imageModels || []), 'gemini-flow-shot-explorer'] };
    }
    const { task } = await workerRequest(connection.origin, 'poll', connection.secret, JSON.stringify({
        flow: checks[0], gemini: checks[1], flowAudio: checks[2], flowRecovery: true, mediaRecovery: true,
        audioRecovery: true, geminiImageEdit: true, geminiVideoRecovery: true, flowSettings: true, modelCatalog: catalog, launch,
    }));
    if (task && active?.task.id !== task.id) {
        const channel = task.provider === 'google-flow' && task.request.kind === 'audio' ? 'flow-music' : task.provider;
        let previous = flowRetrySources.get(task.id);
        if (task.request.existingMedia && task.request.model === 'gemini-flow-shot-explorer') {
            // A single managed tab cannot identify older rounds. Only accept a
            // unique conversation with the exact submitted template prompt.
            const matches = new Map();
            for (const tab of await chrome.tabs.query({ url: 'https://gemini.google.com/app/*' })) {
                const observed = await onTab(tab.id, tab.url, geminiPage, ['observe', task.request, []]).catch(() => null);
                if (observed?.flowProjectURL && observed.sources?.length) matches.set(tab.url, { tabId: tab.id, url: tab.url });
            }
            if (matches.size > 1) return finish(connection, task, 'existing_missing');
            previous = matches.values().next().value || previous;
        }
        active = { task, channel, original: previous, phase: 'opening', started: Date.now() };
        await updateActive(active);
    }
    if (!active) {
        const entries = await Promise.all(providers.map(async (provider, index) => {
            if (!checks[index]) return undefined;
            const value = await discoverCatalog(provider, tabs[index]);
            return value ? [provider, { ...modelCatalog[provider], ...value }] : undefined;
        }));
        if (entries.some(Boolean)) {
            await chrome.storage.local.set({ modelCatalog: { ...modelCatalog, ...Object.fromEntries(entries.filter(Boolean)) } });
        }
        return;
    }
    if (active.phase === 'opening') {
        const { task: command, channel } = active;
        const index = providers.indexOf(channel);
        // A legacy activeTab grant still works while that explicitly selected
        // tab is available. Reopening Flow Music requires its optional grant.
        const resolved = accessible[index] ? await openCreationTab(chrome.tabs, {
            channel, task: command, original: active.original, managed: managedTabs[channel],
            saved: channel === "google-flow" && !isRecoveryTask(command) ? undefined : tabs[index] ?? bindings[channel],
            ready: statusOf,
            createProject: (tabId, url) => onTab(tabId, url, createFlowProject, []).catch(() => "waiting"),
        }) : checks[index] ? { binding: tabs[index] } : { outcome: 'sign_in' };
        if (!resolved.binding) return finish(connection, command, resolved.outcome);
        if (!isRecoveryTask(command)) {
            await chrome.storage.local.set({ managedTabs: { ...managedTabs, [channel]: resolved.binding } });
        }
        active = { ...active, binding: resolved.binding, phase: isRecoveryTask(command) ? 'retrieving' : 'new' };
        await updateActive(active);
        if (!isRecoveryTask(command)) {
            const value = await discoverCatalog(channel, resolved.binding);
            if (value) await chrome.storage.local.set({ modelCatalog: {
                ...modelCatalog, [channel]: { ...modelCatalog[channel], ...value },
            } });
        }
    }
    const current = active.task;
    if (current.action === "check") return finish(connection, current, 'completed');
    if (Date.now() - active.started > waitLimit) return finish(connection, current, 'timeout');
    const channel = active.channel || current.provider;
    if ((current.request.model === 'gemini-flow-shot-explorer' || current.request.imageEdit) && active.phase === 'observing') {
        const tab = await chrome.tabs.get(active.binding.tabId).catch(() => null);
        if (tab?.url !== active.binding.url && /^https:\/\/gemini\.google\.com\/app\/[a-z\d]+(?:[?#].*)?$/i.test(tab?.url || '')) {
            const binding = { tabId: tab.id, url: tab.url };
            active = { ...active, binding };
            await updateActive(active);
            await chrome.storage.local.set({ managedTabs: { ...managedTabs, [channel]: binding } });
        }
    }
    if (active.phase !== 'new' && accessible[providers.indexOf(channel)] &&
        !await chrome.tabs.get(active.binding.tabId).catch(() => null)) {
        const reopened = await openCreationTab(chrome.tabs, {
            channel, task: { ...current, request: { ...current.request, existingMedia: true } },
            original: active.binding, ready: statusOf,
        });
        if (!reopened.binding) return finish(connection, current, reopened.outcome);
        active = { ...active, binding: reopened.binding };
        await updateActive(active);
    }
    const followChannel = channel === 'google-flow' ? undefined : channel;
    const call = (action, ...extra) => onTab(active.binding.tabId, active.binding.url, pages[channel], [action, {
        ...current.request, ...(action === 'submit' && current.reference ? { reference: current.reference } : {}),
        previousQueries: active.previousQueries, bridgeTaskId: current.id,
    }, ...extra], { followChannel });
    const flowSettings = async () => (await call('settings', active.previous || []).catch(() => null))?.settings;
    if (current.action === 'settings' && channel === 'google-flow') {
        const settings = await flowSettings();
        return finish(connection, current, settings ? 'completed' : 'existing_missing', '', 'text/plain', settings);
    }
    if (active.phase === 'new') {
        if (channel === 'google-flow') {
            if (flowRetrySources.size >= 40) flowRetrySources.delete(flowRetrySources.keys().next().value);
            flowRetrySources.set(current.id, active.binding);
        }
        await chrome.tabs.update(active.binding.tabId, { active: true });
        const prepared = await call('prepare').catch(() => ({ outcome: 'controls' }));
        if (!prepared?.previous) return finish(connection, current, prepared?.outcome || 'controls');
        // Persist intent before clicking. A service-worker restart can observe
        // this request, but must never click Generate a second time.
        const { reference: _reference, ...task } = active.task;
        active = { ...active, task, phase: 'observing', previous: prepared.previous, previousQueries: prepared.previousQueries };
        await updateActive(active);
        const submitted = await call('submit').catch(() => null);
        if (submitted?.outcome) return finish(connection, current, submitted.outcome);
        if (channel !== 'google-flow') {
            const tab = await chrome.tabs.get(active.binding.tabId).catch(() => null);
            if (channelForURL(tab?.url) === channel && tab.url !== active.binding.url) {
                await updateActive({ ...active, binding: { tabId: tab.id, url: tab.url } });
            }
        }
        return;
    }
    const saveMedia = async (encoded, flowProjectURL) => finish(connection, current, 'completed', Uint8Array.from(atob(encoded), c => c.charCodeAt(0)),
        'application/octet-stream', channel === 'google-flow' ? await flowSettings() : flowProjectURL ? { flowProjectUrl: flowProjectURL } : undefined);
    const originalMedia = (trackPath, submittedPrompt) => onTab(active.binding.tabId, active.binding.url, downloadPageMedia,
        [submittedPrompt || current.request.prompt, active.previous || [], active.phase === 'retrieving', current.request.kind, channel, trackPath ?? null], { world: 'MAIN', followChannel }).catch(() => ({ outcome: 'media' }));
    if (channel === 'google-flow' && current.request.kind === 'video') {
        const original = await originalMedia();
        if (original?.encoded) return saveMedia(original.encoded);
        if (original?.outcome) return finish(connection, current, original.outcome);
        return;
    }
    const result = await call('observe', active.previous || []).catch(() => null);
    if (result?.outcome) return finish(connection, current, result.outcome);
    if (result?.text) {
        // The completion control can disappear before the final markdown update.
        if (result.text !== active.lastText) return updateActive({ ...active, lastText: result.text });
        const tab = await chrome.tabs.get(active.binding.tabId);
        if (channelForURL(tab.url) === 'gemini-web') await chrome.storage.local.set({
            managedTabs: { ...managedTabs, 'gemini-web': { tabId: tab.id, url: tab.url } },
        });
        return finish(connection, current, 'completed', result.text);
    }
    if ((result?.flowProjectURL || current.request.imageEdit === 'layers') && result?.sources?.length) {
        if (result.sources.length > 32) return finish(connection, current, 'media');
        const signature = JSON.stringify(result.sources);
        if (active.gallery !== signature) return updateActive({ ...active, gallery: signature });
        const images = [];
        let total = 0;
        for (const source of result.sources) {
            const data = await onTab(active.binding.tabId, active.binding.url, readPageMedia, [source], { followChannel }).catch(() => null);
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
        const encoded = await onTab(active.binding.tabId, active.binding.url, readPageMedia, [result.source], { followChannel }).catch(() => null);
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
    if (!['catstv-browser-bridge-pair','beeftv-browser-bridge-pair'].includes(message?.type) || !/^[a-f0-9]{64}$/.test(message.code || '')) return;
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
    await sendSkillPreview(connection.origin, payload);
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
    const { active, pending } = await chrome.storage.session.get(['active', 'pending']);
    const { connection, bindings = {} } = await chrome.storage.local.get(['connection', 'bindings']);
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (message.type === 'skill-preview') {
        if (!connection?.origin) throw new Error('请先配对 Cat’s TV。');
        return sendSkillPreview(connection.origin, message.payload);
    }
    if (message.type === 'confirm') {
        if (active || !pending || Date.now() >= pending.expires) throw new Error('连接请求已过期或渠道正在生成');
        const result = await workerRequest(pending.origin, 'pair', '', JSON.stringify({ code: pending.code }));
        await chrome.storage.local.set({ connection: { origin: pending.origin, secret: result.secret } });
        await chrome.storage.session.remove('pending');
    } else if (message.type === 'bind') {
        const provider = channelForURL(tab?.url);
        if (active || !provider) throw new Error('请先打开已登录的 Flow 项目或 Gemini 对话');
        const binding = { tabId: tab.id, url: tab.url };
        if (!await statusOf(binding, provider)) throw new Error('网页还未就绪，请打开生成页面并完成登录');
        await chrome.storage.local.set({ bindings: { ...bindings, [provider]: binding } });
    } else if (message.type === 'music-access') {
        if (!await chrome.permissions.contains(flowMusicAccess)) throw new Error('请允许扩展访问 Flow Music');
    } else if (message.type === 'status') {
        return { origin: connection?.origin, pending: pending && Date.now() < pending.expires ? pending.origin : null,
            provider: channelForURL(tab?.url), active: Boolean(active), bound: providers.filter(provider => bindings[provider]) };
    } else {
        throw new Error('不支持的扩展操作');
    }
    void ensureAlarm().then(wake);
}
