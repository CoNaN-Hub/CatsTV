import { chooseLovartSkill, readVisibleSkill } from './skill-page.mjs';
import { readActiveTapNow } from "./tapnow.mjs";
const tapNow = document.querySelector('#tapnow');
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
async function deliver(payload) {
    const reply = await chrome.runtime.sendMessage({ type: 'skill-preview', payload });
    if (!reply?.ok) throw new Error(reply?.error || '预览未送达，请重新导入。');
    detail.textContent = '已送到 Cat’s TV 核对。';
}
async function refresh() {
    const [current, musicAllowed] = await Promise.all([send('status'), chrome.permissions.contains(flowMusicAccess)]);
    status.textContent = current.pending ? `等待确认 ${current.pending}` : current.origin ? `已连接 ${current.origin}` : '请在 Cat’s TV 的画布功能中发起连接。';
    confirm.hidden = !current.pending;
    bind.hidden = !current.provider;
    bind.disabled = confirm.disabled = current.active;
    if (current.provider) bind.textContent = `绑定当前 ${names[current.provider]} 标签`;
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const site = tab?.url && new URL(tab.url).origin;
    const provider = ({ 'https://app.tapnow.ai': 'TapNow', 'https://www.lovart.ai': 'Lovart',
        'https://lovart.ai': 'Lovart', 'https://jimeng.jianying.com': '即梦' })[site];
    tapNow.hidden = !current.origin || !provider;
    if (provider) tapNow.textContent = '导入 ' + provider + ' 技能到 Cat’s TV';
    tapNow.onclick = async () => {
        tapNow.disabled = true;
        try {
            detail.textContent = '正在提取并打开 Cat’s TV 预览…';
            if (provider === 'TapNow') return await deliver(await readActiveTapNow());
            const [{ result }] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: readVisibleSkill });
            if (result?.choose) {
                await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: chooseLovartSkill });
                window.close();
                return;
            }
            if (!result || result.error) throw new Error(result?.error || '请打开技能正文后重试。');
            const payload = 'CATSTV-SKILL/1\n' + JSON.stringify(result);
            if (payload.length > 2000000) throw new Error('技能内容超过导入上限。');
            await deliver(payload);
        }
        catch (error) { detail.textContent = error.message; }
        finally { tapNow.disabled = false; }
    };
    allowMusic.hidden = !current.origin || musicAllowed;
    detail.textContent = current.origin && provider ? '点击导入会自动打开 Cat’s TV 预览，确认后才会安装。' : current.origin
        ? '提交时自动打开 Google 网页。绑定当前标签只用于取回旧项目或对话的结果。'
        : '先从 Cat’s TV 发起配对，再在这里确认。';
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
