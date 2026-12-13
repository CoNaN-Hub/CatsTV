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
    if (matches.length !== 1) return 'waiting';
    matches[0].click();
    return 'created';
}

export async function openCreationTab(tabs, { channel, task, saved, managed, original, ready, createProject,
    pause = () => new Promise(resolve => setTimeout(resolve, 400)), limit = 45_000 }) {
    const recovering = isRecoveryTask(task);
    const freshGeminiMedia = channel === 'gemini-web' && ['image', 'video'].includes(task.request.kind);
    // Starting Gemini media from an old chat can send the prompt into a new
    // conversation while the old chat is still loading in the worker tab.
    const route = recovering ? original || saved || managed :
        freshGeminiMedia ? (managed?.url === homes[channel] ? managed : undefined) :
            managed || (channel === 'google-flow' ? undefined : saved);
    if (recovering && !route) return { outcome: 'existing_missing' };
    let url = channelForURL(route?.url) === channel ? route.url : homes[channel];
    if (!url) return { outcome: 'controls' };

    const old = route?.tabId != null ? await tabs.get(route.tabId).catch(() => null) : null;
    if (recovering && task.request.model === 'gemini-flow-shot-explorer' && url === homes['gemini-web'] &&
        /^https:\/\/gemini\.google\.com\/app\/[a-z\d]+(?:[?#].*)?$/i.test(old?.url || '')) url = old.url;
    const current = old?.url === url ? old :
        await tabs.create({ url, active: false });
    let created = false;
    const deadline = Date.now() + limit;
    while (Date.now() < deadline) {
        const tab = await tabs.get(current.id).catch(() => null);
        if (!tab) return { outcome: 'controls' };
        if (channelForURL(tab.url) === channel && (!recovering || tab.url === url)) {
            const binding = { tabId: tab.id, url: tab.url };
            if (await ready(binding, channel)) return { binding };
        } else if (tab.url?.startsWith('https://accounts.google.com/')) {
            return { outcome: 'sign_in' };
        } else if (!created && !recovering && channel === 'google-flow' && tab.url === homes[channel]) {
            created = await createProject(tab.id, tab.url) === 'created';
        }
        await pause();
    }
    return { outcome: recovering ? 'existing_missing' : 'sign_in' };
}
