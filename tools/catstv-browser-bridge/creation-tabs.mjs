import { channelForURL } from './pages.mjs';

const homes = {
    'google-flow': 'https://flow.google.com/',
    'gemini-web': 'https://gemini.google.com/app',
    'flow-music': 'https://www.flowmusic.app/',
};

export const flowMusicAccess = { origins: ['https://www.flowmusic.app/*'] };

export function isRecoveryTask(task) {
    return Boolean(task.action === 'settings' || task.request.existingVideo || task.request.existingMedia);
}

// Standalone page script. The Flow dashboard is the only place the bridge may
// create a project. A successful click creates a blank project, never a generation.
export function createFlowProject() {
    if (location.origin !== 'https://flow.google.com' || location.pathname !== '/') return 'unsupported';
    const matches = [...document.querySelectorAll('button, [role="button"]')].filter(button => {
        if (!button.getClientRects().length || button.disabled || button.getAttribute('aria-disabled') === 'true') return false;
        const copy = button.cloneNode(true);
        copy.querySelectorAll('svg, mat-icon, [aria-hidden="true"]').forEach(icon => icon.remove());
        const name = (button.getAttribute('aria-label') || copy.textContent || '').trim().replace(/\s+/g, ' ');
        return /^(?:(?:add|添加) )?(?:新建项目|创建项目|New project|Create project)$/i.test(name);
    });
    if (!matches.length) {
        const projectTabs = [...document.querySelectorAll('[role="tab"]')].filter(tab =>
            tab.getClientRects().length && /^(项目|Projects)$/i.test(tab.innerText.trim()) &&
            tab.getAttribute("aria-selected") !== "true" && !tab.disabled);
        if (projectTabs.length === 1) projectTabs[0].click();
    }
    if (matches.length !== 1) return 'waiting';
    matches[0].click();
    return 'created';
}

const sideChat = 'https://www.flowmusic.app/session?side=1';

// Only replay a known provider route. Never retain arbitrary query strings,
// fragments, signed asset URLs, account selectors or a global conversation.
export function sessionURL(channel, raw) {
    if (channelForURL(raw) !== channel) return;
    const url = new URL(raw);
    if (url.username || url.password || url.port || !/^[-\w/]+$/.test(url.pathname)) return;
    if (channel === 'flow-music' && url.search === '?side=1') return url.origin + url.pathname + url.search;
    if (url.search || url.hash) return;
    return url.href;
}

export function permanentSession(channel, raw) {
    if (!raw || sessionURL(channel, raw) !== raw) return false;
    if (channel === 'google-flow') return true;
    return /^\/(?:app|session)\/[\w-]+\/?$/.test(new URL(raw).pathname);
}

// Non-project probes and scoped work each have their own caller-selected route.
// A manual navigation never transfers ownership, even within the same service.
export async function openCreationTab(tabs, { channel, task, route, ready, createProject, legacyMusic,
    pause = () => new Promise(resolve => setTimeout(resolve, 400)), limit = 42_000 }) {
    const recovering = isRecoveryTask(task);
    const probe = task.action === 'check' && !task.sessionScope;
    const music = channel === 'flow-music';
    const start = music && !probe && !legacyMusic ? sideChat : homes[channel];
    if (recovering && !permanentSession(channel, route?.url)) return { outcome: 'existing_missing' };
    const target = sessionURL(channel, route?.url) || start;
    if (!target) return { outcome: 'controls' };
    const prior = route?.tabId != null ? await tabs.get(route.tabId).catch(() => null) : null;
    const current = prior?.url === target && (!prior.pendingUrl || prior.pendingUrl === target)
        ? prior : await tabs.create({ url: target, active: false });
    // Browser menus and composers can defer mounting in a background tab.
    // Only bring forward a bridge-owned page when the user requests work.
    if (!recovering && (!music || probe) && !current.active) {
        await tabs.update?.(current.id, { active: true });
    }
    const deadline = Date.now() + limit;
    const existing = permanentSession(channel, target);
    let createdFrom;
    while (Date.now() < deadline) {
        const tab = await tabs.get(current.id).catch(() => null);
        if (!tab) return { outcome: recovering ? 'existing_missing' : 'controls' };
        if (tab.url?.startsWith('https://accounts.google.com/')) return { outcome: 'sign_in' };
        const url = sessionURL(channel, tab.url);
        if (existing && tab.url !== target && tab.status === 'complete' && !tab.pendingUrl) {
            // A deleted conversation may return to the dashboard. Never accept
            // a redirect as the replacement, and never create during retrieval.
            if (!recovering && (tab.url === homes[channel] || (music && url))) {
                return openCreationTab(tabs, { channel, task, ready, createProject, legacyMusic, pause, limit: deadline - Date.now() });
            }
            return { outcome: recovering ? 'existing_missing' : 'controls' };
        }
        if (!existing && !createdFrom && (tab.url === homes['google-flow'] && channel === 'google-flow' ||
            music && legacyMusic && url && !probe)) {
            if (await createProject(tab.id, tab.url) === 'created') createdFrom = tab.url;
        } else if (url && (url === target || (createdFrom && url !== createdFrom && permanentSession(channel, url)) ||
            (probe && music && !existing))) {
            const binding = { tabId: tab.id, url };
            const state = await ready(binding, channel, { side: music && !probe && !legacyMusic, project: !probe,
                opening: true, catalog: task.action === 'check', model: task.request.model, kind: task.request.kind });
            if (state === 'expired') {
                if (recovering || !existing) return { outcome: 'existing_missing' };
                return openCreationTab(tabs, { channel, task, ready, createProject, legacyMusic, pause, limit: deadline - Date.now() });
            }
            if (state && (await tabs.get(tab.id).catch(() => null))?.url === url) return { binding };
        }
        await pause();
    }
    return { outcome: recovering ? 'existing_missing' : 'controls' };
}
