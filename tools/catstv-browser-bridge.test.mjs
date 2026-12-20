import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { createFlowProject } from './catstv-browser-bridge/creation-tabs.mjs';
import { downloadPageMedia, flowMusicPage, flowPage, geminiPage, readPageMedia } from './catstv-browser-bridge/pages.mjs';

const key = n => n.toString(16).padStart(64, '0');
const scope = { A1: key(1), A2: key(1), B: key(2) };
const gemini = 'https://gemini.google.com/app';
const music = 'https://www.flowmusic.app/session';
const privateTabs = {
    'gemini-web': { tabId: 1, url: gemini + '/private' },
    'google-flow': { tabId: 2, url: 'https://flow.google.com/project/private' },
    'flow-music': { tabId: 3, url: music + '/private?side=1' },
};

function storage(values = {}) {
    return {
        async get(keys) {
            return structuredClone(Object.fromEntries([keys].flat().map(k => [k, values[k]])));
        },
        async set(items) { Object.assign(values, structuredClone(items)); },
        async remove(keys) { for (const key of [keys].flat()) delete values[key]; },
    };
}

// Only the browser, provider pages and loopback API are doubled. The service
// worker, alarm handler, route selection and receipts all run unchanged.
async function bridge(t) {
    const local = storage({ connection: { origin: 'http://127.0.0.1:12345' }, managedTabs: privateTabs, bindings: privateTabs });
    const tabs = new Map(Object.values(privateTabs).map(({ tabId: id, url }) => [id, { id, url }]));
    const histories = new Map();
    const sent = [];
    const results = [];
    const polls = [];
    const configured = [];
    let alarm, pending, activeTaskId, failure, cancel = false, nextId = 4, revision = 0;
    const unused = { addListener() {} };
    const chrome = {
        storage: { local, session: storage() },
        runtime: { getManifest: () => ({ version: '0.1.42' }), onStartup: unused, onInstalled: unused, onMessage: unused, onMessageExternal: unused },
        permissions: { contains: async () => true },
        alarms: { onAlarm: { addListener(listener) { alarm = listener; } } },
        tabs: {
            onUpdated: unused, onRemoved: unused,
            async get(id) {
                if (!tabs.has(id)) throw new Error('Closed tab');
                return { ...tabs.get(id) };
            },
            async create({ url }) {
                if (url === 'https://www.flowmusic.app/') url = music + '/main';
                const id = nextId++;
                tabs.set(id, { id, url, status: 'complete' });
                return this.get(id);
            },
            async update(id) { return this.get(id); },
        },
        scripting: {
            async executeScript({ target, func, args }) {
                try { return [{ result: page(tabs.get(target.tabId), func, args) }]; }
                catch (error) { failure = error; throw error; }
            },
        },
    };
    function page(tab, func, args) {
        assert.ok(tab.id > 3 && !tab.url.includes('/private'), 'must leave global or manually opened tabs untouched');
        if (func === createFlowProject) {
            assert.equal(tab.url, 'https://flow.google.com/');
            tab.url += 'project/' + tab.id;
            return 'created';
        }
        const history = histories.get(tab.url) || [];
        const [action, request, previous = []] = args;
        if (func === downloadPageMedia) {
            const [, , , , channel, path, match] = args;
            if (channel === 'google-flow') {
                assert.equal(args[3], 'image');
                assert.equal(match.url, tab.url);
                const matches = history.filter(item => item.mediaId === match.mediaId && item.prompt === args[0] && !args[1].includes(item.mediaId));
                assert.equal(matches.length, 1);
                return { encoded: btoa(matches[0].id) };
            }
            assert.equal(channel, 'flow-music');
            const song = history[match.previousQueries];
            assert.equal(song.trackPath, path);
            return { encoded: btoa(song.id) };
        }
        if (func === readPageMedia) {
            assert.ok(!tab.url.startsWith('https://flow.google.com/'), 'Flow thumbnails must not be returned as originals');
            return btoa(history.find(item => item.source === action).id);
        }
        assert.equal(request.expectedURL, tab.url);
        if (action === 'health') return !request.side || tab.url.endsWith('?side=1');
        if (action === 'catalog') {
            if (func === flowMusicPage) {
                assert.equal(tab.url, music + '/main');
                return { audioModels: ['Lyria 4', 'Lyria 3.5'] };
            }
            return func === flowPage ? { imageModels: ['Flow test'] } : { models: ['Gemini test'] };
        }
        if (action === 'configure') {
            assert.equal(tab.url, music + '/main');
            configured.push(request.model);
            return { configured: true };
        }
        if (action === 'prepare') {
            const previous = history.map(item => func === flowPage ? item.mediaId : item.trackPath || '');
            return { previous, previousQueries: func === flowPage ? undefined : history.length };
        }
        if (action === 'submit') {
            const id = request.bridgeTaskId;
            assert.equal(activeTaskId, id);
            if (func === geminiPage && tab.url === gemini) tab.url += '/' + tab.id;
            if (func === flowMusicPage) {
                assert.ok(tab.url.endsWith('?side=1'));
                if (tab.url === music + '?side=1') tab.url = music + '/' + tab.id + '?side=1';
            }
            const n = sent.length + 1;
            const entry = {
                id, url: tab.url, tabId: tab.id, prompt: request.prompt, context: history.map(item => item.id),
                mediaId: 'media-' + n, resultId: key(100 + n), source: 'https://flow.google.com/mock/' + n,
                trackPath: '/song/00000000-0000-0000-0000-' + String(n).padStart(12, '0'),
            };
            sent.push(entry);
            history.push(entry);
            histories.set(tab.url, history);
            return { submitted: true };
        }
        if (action === 'settings') return {};
        if (action === 'identity' && func === flowPage) {
            const options = history.filter(item => item.prompt === request.prompt && !previous.includes(item.mediaId) &&
                (!request.expectedFlow || item.resultId === request.expectedFlow));
            if (options.length !== 1) return {};
            return { matched: true, resultId: options[0].resultId, mediaId: options[0].mediaId };
        }
        const item = func === flowPage ? history.find(turn => turn.mediaId === request.mediaId) : history[request.previousQueries];
        if (!item || item.prompt !== request.prompt) return { outcome: 'existing_missing' };
        if (action === 'identity') return { matched: item === history.at(-1), turnId: func === geminiPage ? item.id : undefined };
        assert.equal(action, 'observe');
        if (func === flowMusicPage) {
            if (request.existingMedia) {
                assert.equal(request.expectedTrack, item.trackPath);
                assert.deepEqual(previous, history.slice(0, request.previousQueries).map(turn => turn.trackPath));
            }
            return { trackPath: item.trackPath };
        }
        if (func === flowPage) return { source: item.source };
        return { text: item.id };
    }

    const oldChrome = globalThis.chrome;
    globalThis.chrome = chrome;
    t.after(() => { if (oldChrome) globalThis.chrome = oldChrome; else delete globalThis.chrome; });
    // Advance short page-load waits and drive each scheduled poll via onAlarm.
    t.mock.method(globalThis, 'setTimeout', (fn, ms) => { if (ms < 1000) queueMicrotask(fn); });
    t.mock.method(globalThis, 'fetch', async (url, { body }) => {
        let data = {};
        if (url.endsWith('/poll')) {
            const input = JSON.parse(body);
            if (input.verifyOnly) {
                if (cancel) activeTaskId = undefined;
            } else {
                polls.push(input);
                if (pending) {
                    activeTaskId = pending.id;
                    data.task = pending;
                    pending = undefined;
                }
            }
            data.activeTaskId = activeTaskId;
        } else {
            const [, id, outcome] = url.match(/\/result\/([^/]+)\/([^/]+)$/);
            results.push({ id, outcome, body: Buffer.from(body).toString() });
            activeTaskId = undefined;
        }
        return { ok: true, json: async () => ({ data }) };
    });

    const restart = () => import('./catstv-browser-bridge/worker.mjs?run=' + encodeURIComponent(t.name) + '-' + ++revision);
    await restart();
    async function tick() {
        // Simultaneous wakeups must not race the same composer.
        const count = polls.length;
        alarm({ name: 'catstv-google-bridge' });
        alarm({ name: 'catstv-google-bridge' });
        await nextTurn();
        if (failure) throw failure;
        assert.equal(polls.length, count + 1);
    }
    async function run(task) {
        const count = results.length;
        pending = task;
        for (let i = 0; results.length === count && i < 5; i++) await tick();
        assert.equal(results.length, count + 1);
        const result = results.at(-1);
        assert.equal(result.id, task.id);
        return result;
    }
    return { polls, sent, configured, results, run, tabs, restart, tick,
        async begin(task, abort = false) { pending = task; cancel = abort; await tick(); cancel = false; },
        async closeBrowser() { tabs.clear(); chrome.storage.session = storage(); await restart(); },
    };
}

function job(kind, canvas, number) {
    return { id: 'job-' + number, jobKey: key(number + 10), sessionScope: scope[canvas],
        provider: kind === 'text' ? 'gemini-web' : 'google-flow',
        request: { kind, prompt: 'Identical test prompt', ...(kind === 'audio' ? { model: 'Lyria 4' } : {}) } };
}

for (const kind of ['text', 'image', 'audio']) {
    test('project switch, tab close and restart for ' + kind, async t => {
        const b = await bridge(t);
        const sequence = ['A1', 'A2', 'B', 'A1', 'A2'].map((name, i) => job(kind, name, i + 1));
        const { provider, request } = sequence[0];
        const probe = { action: 'check', id: 'check', provider, request: { kind: request.kind } };
        assert.equal((await b.run(probe)).outcome, 'completed');
        for (const task of sequence) {
            if (task === sequence[4]) b.tabs.delete(b.sent.at(-1).tabId);
            const result = await b.run(task);
            assert.deepEqual(result, { id: task.id, outcome: 'completed', body: task.id });
        }
        const [a1, a2, other, back, reopened] = b.sent;
        assert.equal(b.sent.length, 5);
        assert.equal(a1.url, a2.url);
        assert.notEqual(a1.url, other.url);
        assert.equal(a1.url, back.url);
        assert.equal(a1.url, reopened.url);
        assert.notEqual(back.tabId, reopened.tabId);
        assert.deepEqual(other.context, []);
        assert.deepEqual(reopened.context, [a1.id, a2.id, back.id]);
        assert.equal(b.polls.at(-1).projectSessions, true);
        if (kind === 'audio') {
            assert.deepEqual(b.polls.at(-1).modelCatalog['flow-music'].audioModels, ['Lyria 4', 'Lyria 3.5']);
            assert.deepEqual(b.configured, Array(5).fill('Lyria 4'));
        }
        await b.closeBrowser();
        const continued = job(kind, 'A1', 6);
        assert.equal((await b.run(continued)).body, continued.id);
        assert.equal(b.sent.at(-1).url, a1.url);
        assert.deepEqual(b.sent.at(-1).context, [a1.id, a2.id, back.id, reopened.id]);
        const original = sequence[1];
        const retry = { ...original, id: 'recover', request: { ...original.request, existingMedia: true } };
        // The receipt references the old tab, but this same project URL was
        // already reopened. A lookup must use that tab without another copy.
        const beforeLookup = [...b.tabs.keys()];
        assert.deepEqual(await b.run(retry), { id: 'recover', outcome: 'completed', body: original.id });
        assert.deepEqual([...b.tabs.keys()], beforeLookup);
        await b.closeBrowser();
        assert.deepEqual(await b.run(retry), { id: 'recover', outcome: 'completed', body: original.id });
        const restored = [...b.tabs.keys()];
        assert.equal((await b.run(retry)).body, original.id);
        assert.deepEqual([...b.tabs.keys()], restored);
        for (const mutation of [{ sessionScope: scope.B }, { jobKey: key(999) }, { request: { ...retry.request, prompt: 'Wrong' } }]) {
            assert.equal((await b.run({ ...retry, ...mutation })).outcome, 'existing_missing');
        }
        assert.equal((await b.run({ ...original, id: 'duplicate' })).outcome, 'existing_missing');
        assert.equal(b.sent.length, 6);
    });
}

test('worker restart after submission only observes, cancellation before submission never sends', async t => {
    const b = await bridge(t);
    await b.begin(job('audio', 'A1', 1));
    await b.restart();
    await b.tick();
    assert.equal(b.sent.length, 1);
    assert.deepEqual(b.results, [{ id: 'job-1', outcome: 'completed', body: 'job-1' }]);
    await b.begin(job('audio', 'B', 2), true);
    assert.equal(b.sent.length, 1);
    assert.equal(b.results.length, 1);
});

test('each service retains its own route even if a managed tab is manually navigated', async t => {
    const b = await bridge(t);
    const kinds = ['text', 'image', 'audio'];
    for (const [index, kind] of kinds.entries()) {
        const task = job(kind, 'A1', index + 1);
        assert.equal((await b.run(task)).body, task.id);
        const last = b.sent.at(-1);
        const service = kind === 'audio' ? 'flow-music' : task.provider;
        b.tabs.get(last.tabId).url = privateTabs[service].url;
    }
    assert.equal(new Set(b.sent.map(item => item.url)).size, 3);
    for (const [index, kind] of kinds.entries()) {
        const task = job(kind, 'A2', index + 4);
        assert.equal((await b.run(task)).body, task.id);
        const first = b.sent[index];
        assert.equal(b.sent.at(-1).url, first.url);
        assert.notEqual(b.sent.at(-1).tabId, first.tabId);
    }
    const song = job('audio', 'A1', 3);
    const wrongService = { ...song, id: 'invalid', provider: 'gemini-web', request: { ...song.request, existingMedia: true } };
    assert.equal((await b.run(wrongService)).outcome, 'existing_missing');
    assert.equal(b.sent.length, 6);
});
