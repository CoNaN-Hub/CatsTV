import { isRecoveryTask, permanentSession, sessionURL } from './creation-tabs.mjs';

const keyPattern = /^[a-f0-9]{64}$/;
const routeKey = (channel, task) => task.sessionScope ? `project:${channel}:${task.sessionScope}` : `probe:${channel}`;
const receiptKey = task => `job:${task.jobKey}`;

// Keep draft tabs in session storage only. A blank composer has no resumable
// identity until the service assigns it a conversation URL.
export async function saveRoute(storage, channel, task, binding) {
    if (sessionURL(channel, binding.url) !== binding.url) return;
    const key = routeKey(channel, task);
    if (isRecoveryTask(task)) {
        // A lookup can refresh a closed tab id but never change the project's
        // conversation, even if the old receipt points to a valid address.
        const current = (await storage.local.get(key))[key];
        if (current?.url === binding.url && current.tabId !== binding.tabId) {
            await storage.local.set({ [key]: binding });
        }
        return;
    }
    const durable = !task.sessionScope || permanentSession(channel, binding.url);
    await (durable ? storage.local : storage.session).set({ [key]: binding });
    await (durable ? storage.session : storage.local).remove(key);
}

export async function loadRoute(storage, channel, task) {
    if (task.action !== 'check' || task.sessionScope) {
        if (!keyPattern.test(task.sessionScope)) return { outcome: 'controls' };
    }
    if (task.action !== 'check') {
        if (!keyPattern.test(task.jobKey)) return { outcome: 'controls' };
        const key = receiptKey(task);
        const saved = (await storage.local.get(key))[key];
        if (isRecoveryTask(task)) {
            if (!saved || saved.scope !== task.sessionScope || saved.channel !== channel ||
                saved.kind !== task.request.kind || !permanentSession(channel, saved.binding?.url) ||
                !saved.confirmed) return { outcome: 'existing_missing' };
            const projectKey = routeKey(channel, task);
            const current = (await storage.local.get(projectKey))[projectKey];
            return { route: current?.url === saved.binding.url ? current : saved.binding, receipt: saved };
        }
        // A previous worker may already have clicked the button.
        if (saved) return { outcome: 'existing_missing' };
    }
    const key = routeKey(channel, task);
    const route = (await storage.local.get(key))[key] || (await storage.session.get(key))[key];
    return { route };
}

// No prompts, media URLs or file contents go to persistent extension storage.
export async function recordIntent(storage, active) {
    const { task, channel, binding, previousQueries, previous } = active;
    const receipt = { channel, kind: task.request.kind, scope: task.sessionScope, binding,
        previousQueries, confirmed: false,
        previous: channel === 'flow-music' ? previous.filter(path => /^\/song\/[0-9a-f-]{36}$/i.test(path)) : [] };
    await storage.local.set({ [receiptKey(task)]: receipt });
    return receipt;
}

export async function recordTurn(storage, active, identity) {
    const { task, channel, binding, receipt } = active;
    if (isRecoveryTask(task) || !permanentSession(channel, binding.url)) return receipt;
    const next = { ...receipt, binding, confirmed: true, ...identity };
    await storage.local.set({ [receiptKey(task)]: next, [routeKey(channel, task)]: binding });
    await storage.session.remove(routeKey(channel, task));
    return next;
}
