import { chooseLovartSkill, readVisibleSkill } from './skill-page.mjs';

const importSkill = document.querySelector('#import-skill');
import { flowMusicAccess } from "./creation-tabs.mjs";

const theme = document.querySelector('#theme');
function setTheme(light) {
    document.documentElement.dataset.theme = light ? 'light' : 'dark';
    theme.title = light ? '切换深色模式' : '切换浅色模式';
    theme.setAttribute('aria-label', theme.title);
}
setTheme(localStorage.getItem('theme') === 'light');
theme.onclick = () => {
    setTheme(document.documentElement.dataset.theme !== 'light');
    localStorage.setItem('theme', document.documentElement.dataset.theme);
};

const retry = document.querySelector('#retry');
const heading = document.querySelector('#heading');
const description = document.querySelector('#description');
const address = document.querySelector('#origin');
const status = document.querySelector('#connection');
const detail = document.querySelector('#detail');
const confirm = document.querySelector('#confirm');
const buttons = [...document.querySelectorAll('.bind')];

const names = { 'google-flow': 'Google Flow', 'gemini-web': 'Gemini 网页', 'flow-music': 'Google Flow Music' };
const platforms = [
    ['Flova', 'https://flova.tv', 'https://www.flova.tv', 'https://flova.ai', 'https://www.flova.ai'],
    ['Lovart', 'https://www.lovart.ai', 'https://lovart.ai'],
    ['即梦', 'https://jimeng.jianying.com'],
];
for (const [name] of platforms) {
    const label = document.createElement('span');
    label.textContent = name;
    document.querySelector('#platforms').append(label);
}
const tabs = [...document.querySelectorAll('[role=tab]')];
let selected;
function selectTab(index) {
    selected = index;
    tabs.forEach((tab, i) => {
        tab.setAttribute('aria-selected', String(i === index));
        tab.tabIndex = i === index ? 0 : -1;
        document.getElementById(tab.getAttribute('aria-controls')).hidden = i !== index;
    });
}
tabs.forEach((tab, i) => {
    tab.onclick = () => selectTab(i);
    tab.onkeydown = event => {
        const next = { ArrowLeft: 1-i, ArrowRight: 1-i, Home: 0, End: 1 }[event.key];
        if (next === undefined) return;
        event.preventDefault();
        selectTab(next);
        tabs[next].focus();
    };
});
async function send(type, provider) {
    const result = await chrome.runtime.sendMessage({ type, provider });
    if (!result?.ok) throw new Error(result?.error || '扩展暂时无法连接');
    return result.data;
}
async function deliver(payload) {
    const result = await chrome.runtime.sendMessage({ type: 'skill-preview', payload });
    if (!result?.ok) throw new Error(result?.error || '发送失败，请检查客户端连接。');
    detail.textContent = '已发送到客户端灵感库，请核对内容。';
}
async function refresh() {
    const [current, musicAllowed] = await Promise.all([send('status'), chrome.permissions.contains(flowMusicAccess)]);
    const paired = Boolean(current.origin && !current.pending);
    document.body.dataset.state = current.pending ? 'pending' : paired ? 'paired' : 'idle';
    status.textContent = current.pending ? '待确认' : paired ? '已绑定' : '未连接';
    heading.textContent = current.pending ? '允许连接这台电脑？' : paired ? '浏览器已绑定' : '连接 Cat’s TV';
    address.hidden = !current.pending;
    address.textContent = current.pending || '';
    retry.hidden = paired || Boolean(current.pending);
    confirm.hidden = !current.pending;
    confirm.disabled = current.active;
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const site = tab?.url && new URL(tab.url).origin;
    const provider = platforms.find(([, ...urls]) => urls.includes(site))?.[0];
    document.querySelector('#pairing').hidden = paired;
    document.querySelector('#workspace').hidden = !paired;
    const flova = provider === 'Flova' ? new URL(tab.url) : null;
    const id = flova?.searchParams.get('id');
    const validFlova = flova && /\/skill\/?$/.test(flova.pathname) && /^[a-f0-9]{32}$/i.test(id || '');
    if (paired) {
        selectTab(selected ?? (provider ? 1 : 0));
        document.querySelector('#site').textContent = provider || '未识别到支持的平台';
        document.querySelector('#hint').textContent = flova
            ? validFlova ? '将公开技能链接发送到本地灵感库预览。' : '请先打开 Flova 的公开技能详情页，再点扩展图标。'
            : provider
            ? '请先打开技能详情。提取后可在灵感库预览，确认后再安装。'
            : '请在支持的平台打开技能详情，再点扩展图标。';
        document.querySelector('#guide').textContent = '浏览器只需绑定一次。登录各网站后，Cat’s TV 会按项目自动打开和恢复会话。';
        for (const button of buttons) {
            const permission = button.id === 'flow-music' && !musicAllowed;
            button.dataset.permission = String(permission);
            button.dataset.bound = String(!permission);
            button.disabled = Boolean(current.active) || !permission;
            button.textContent = permission ? '授权' : '自动管理';
            button.setAttribute('aria-label', button.textContent + ' ' + names[button.id]);
        }
    }
    importSkill.hidden = !paired || !provider || Boolean(flova && !validFlova);
    importSkill.onclick = async () => {
        importSkill.disabled = true;
        try {
            detail.textContent = '正在读取技能资料…';
            if (validFlova) return await deliver('https://flova.tv/en/skill/?id=' + id);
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
        finally { importSkill.disabled = false; }
    };

    description.textContent = current.pending
        ? '确认后，客户端可通过此浏览器使用 Gemini 和 Google Flow。仅确认你刚发起的请求。'
        : '在客户端打开「设置 → CLI 接入 → Gemini 网页」，点击「一键绑定」，再回到这里确认。';
    detail.textContent = current.active ? '任务进行中，完成后可切换绑定。' : '';
}
async function inspect() {
    retry.disabled = true;
    try {
        await refresh();
    } catch (error) {
        status.textContent = '检测失败';
        heading.textContent = '暂时无法检查连接';
        detail.textContent = error.message;
        retry.hidden = false;
    } finally { retry.disabled = false; }
}
retry.addEventListener('click', inspect);
chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'session' && changes.pending) void inspect();
});
confirm.onclick = async () => {
    confirm.disabled = true;
    try { await send('confirm'); await refresh(); }
    catch (error) { detail.textContent = error.message; confirm.disabled = false; }
};
for (const button of buttons) {
    button.onclick = async () => {

        buttons.forEach(item => { item.disabled = true; });
        detail.textContent = '正在请求网站访问权限…';
        try {
            if (button.dataset.permission === 'true') {
                if (!await chrome.permissions.request(flowMusicAccess)) {
                    await refresh();
                    detail.textContent = '未授权 Flow Music。';
                    return;
                }
                await send('music-access');
                await refresh();
                detail.textContent = 'Flow Music 已授权，将按项目自动建立侧聊。';
                return;
            }

        } catch (error) {
            button.disabled = false;
            detail.textContent = error.message;
        }
    };
}
void inspect();
