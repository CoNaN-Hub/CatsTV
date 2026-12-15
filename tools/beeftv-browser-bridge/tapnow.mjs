// Runs only in the active tab after the user chooses the import action.
// Read the displayed article, excluding the rest of the account and app UI.
export function readTapNowArticle() {
    if (location.origin !== 'https://app.tapnow.ai') return;
    const title = [...document.querySelectorAll('[role="dialog"] h1,dialog h1')]
        .find(h => h.getClientRects().length);
    const root = title?.parentElement;
    if (!root) return;
    const seed = title.innerText.trim() === 'Seedance 2.5 Prompt Copilot';
    if (seed && (!root.innerText.includes('Reference Router') || !root.innerText.includes('Quality Bar'))) return;
    const dialog = title.closest('[role="dialog"],dialog');
    const id = dialog.querySelector('h2')?.innerText.trim();
    const metadata = [...dialog.querySelectorAll('p')].filter(p => !root.contains(p));
    const byline = metadata.findIndex(p => p.innerText.trim() === 'TapNow');
    if (!seed && (byline < 0 || !id)) return;
    function visible(element) {
        let text = element.innerText.trim();
        for (const link of element.querySelectorAll('[title^="Blocked URL: "]')) {
            const path = link.title.slice(13);
            if (/^(references|templates|agents)\/[\w./-]+\.md$/.test(path) && link.innerText && !text.includes(path))
                text = text.replace(link.innerText, link.innerText + ' (' + path + ')');
        }
        return text;
    }
    const markdown = [...root.querySelectorAll('h1,h2,h3,p,li,table,pre')]
        .filter(e => e.getClientRects().length && !e.parentElement.closest('li,table,pre'))
        .map(e => {
            const text = visible(e);
            if (e.tagName === 'TABLE') {
                return [...e.querySelectorAll('tr')].flatMap((tr, i) => {
                    const cells = [...tr.querySelectorAll('th,td')].map(v => visible(v).replace(/\|/g, '\\|'));
                    const row = '| ' + cells.join(' | ') + ' |';
                    return i ? [row] : [row, '| ' + cells.map(() => '---').join(' | ') + ' |'];
                }).join('\n');
            }
            if (e.tagName === 'PRE') return '```\n' + text + '\n```';
            if (/^H\d$/.test(e.tagName)) return '#'.repeat(Number(e.tagName[1])) + ' ' + text;
            if (e.tagName !== 'LI') return text;
            const prefix = e.parentElement.tagName === 'OL' ? ([...e.parentElement.children].indexOf(e) + 1) + '. ' : '- ';
            return prefix + text;
        }).join('\n\n');
    if (seed) return markdown;
    const desc = metadata[byline + 1]?.innerText.trim() || title.innerText.trim();
    return 'CATSTV-TAPNOW/1\n' + JSON.stringify([{ id, author: 'TapNow', desc, body: markdown }]);
}

export function deliverTapNowArticle({ origin, markdown }) {
    if (location.origin !== origin) return false;
    const field = document.querySelector('textarea[data-tapnow-import]');
    if (!field || field.disabled) return false;
    if (field.value.trim()) {
        if (!markdown.startsWith('CATSTV-SKILL/1\n')) return false;
        const provider = JSON.parse(markdown.slice(markdown.indexOf('\n') + 1)).provider;
        if (!(provider === 'Lovart' ? /^https:\/\/(?:www\.)?lovart\.ai\//i : /^https:\/\/jimeng\.jianying\.com\//i).test(field.value.trim())) return false;
    }
    return !field.dispatchEvent(new CustomEvent('cats-tv-tapnow-preview', { detail: markdown, cancelable: true, bubbles: true }));
}

export async function readActiveTapNow() {
    const [source] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!source?.url || new URL(source.url).origin !== 'https://app.tapnow.ai') throw new Error('请在 TapNow 技能详情页操作。');
    const [{ result }] = await chrome.scripting.executeScript({ target: { tabId: source.id }, func: readTapNowArticle });
    if (!result) throw new Error('请先打开 TapNow 管理技能中的官方技能正文。');
    return result;
}

export async function sendSkillPreview(origin, result) {
    if (typeof result !== 'string' || !result || result.length > 2000000) throw new Error('技能内容为空或超过导入上限。');
    const target = new URL('/tools?tab=inspiration&import=web', origin);
    if (target.protocol !== 'http:' || !['localhost', '127.0.0.1'].includes(target.hostname)) throw new Error('请重新配对本机 Cat’s TV。');
    const deliver = async id => {
        const [delivery] = await chrome.scripting.executeScript({
            target: { tabId: id }, func: deliverTapNowArticle, args: [{ origin, markdown: result }],
        }).catch(() => []);
        return delivery?.result === true;
    };
    const focus = async id => {
        const tab = await chrome.tabs.update(id, { active: true });
        await chrome.windows.update(tab.windowId, { focused: true });
    };
    // Only use the paired origin. Localhost and 127.0.0.1 have separate app storage.
    const tabs = await chrome.tabs.query({ url: 'http://' + target.hostname + '/tools*' });
    for (const tab of tabs) {
        if (!tab.url || new URL(tab.url).origin !== origin || new URL(tab.url).searchParams.get('tab') !== 'inspiration') continue;
        if (await deliver(tab.id)) return focus(tab.id);
    }
    // Preserve other drafts. Never put the document or any user data in the URL.
    const tab = await chrome.tabs.create({ url: target.href, active: false });
    const deadline = Date.now() + 20000;
    while (Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 250));
        const current = await chrome.tabs.get(tab.id).catch(() => null);
        if (!current) throw new Error('预览窗口已关闭，请再次导入。');
        if (current.url && current.url !== 'about:blank' && current.url !== target.href) break;
        if (current.url === target.href && await deliver(tab.id)) return focus(tab.id);
    }
    throw new Error('已提取技能，但 ' + origin + ' 未能接收。请检查 Cat’s TV 服务是否运行并刷新灵感库后重试。');
}
