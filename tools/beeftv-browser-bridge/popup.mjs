import { flowMusicAccess } from "./creation-tabs.mjs";

const status = document.querySelector('#connection');
const detail = document.querySelector('#detail');
const confirm = document.querySelector('#confirm');
const bind = document.querySelector('#bind');
const allowMusic = document.querySelector('#allow-music');
const names = { 'google-flow': 'Google Flow', 'gemini-web': 'Gemini 网页', 'flow-music': 'Google Flow Music' };
async function send(type) {
    const result = await chrome.runtime.sendMessage({ type });
    if (!result?.ok) throw new Error(result?.error || '扩展暂时无法连接');
    return result.data;
}
async function refresh() {
    const [current, musicAllowed] = await Promise.all([send('status'), chrome.permissions.contains(flowMusicAccess)]);
    status.textContent = current.pending ? `等待确认 ${current.pending}` : current.origin ? `已连接 ${current.origin}` : '请在 Cat‘s TV 的画布功能中发起连接。';
    confirm.hidden = !current.pending;
    bind.hidden = !current.provider;
    bind.disabled = confirm.disabled = current.active;
    if (current.provider) bind.textContent = `绑定当前 ${names[current.provider]} 标签`;
    allowMusic.hidden = !current.origin || musicAllowed;
    detail.textContent = current.origin
        ? '提交时自动打开 Google 网页。绑定当前标签只用于取回旧项目或对话的结果。'
        : '先从 Cat‘s TV 发起配对，再在这里确认。';
}
for (const [button, type] of [[confirm, 'confirm'], [bind, 'bind']]) {
    button.addEventListener('click', () => { button.disabled = true; void send(type).then(refresh).catch(error => { detail.textContent = error.message; button.disabled = false; }); });
}
allowMusic.addEventListener('click', async () => {
    try {
        if (await chrome.permissions.request(flowMusicAccess)) await send('music-access');
        await refresh();
    } catch (error) {
        detail.textContent = error.message;
    }
});
void refresh().catch(error => { detail.textContent = error.message; });
