// Injected only on an explicit active-tab click. Do not read app state or credentials.
export async function readVisibleSkill() {
    const provider = ({
        'https://www.lovart.ai': 'Lovart', 'https://lovart.ai': 'Lovart',
        'https://jimeng.jianying.com': '即梦',
    })[location.origin];
    if (!provider) return;
    const visible = e => e.getClientRects().length && e.checkVisibility({ checkVisibilityCSS: true }) && !e.closest('[aria-hidden="true"],[hidden]');
    const all = (root, selector) => [...root.querySelectorAll(selector)].filter(visible);
    const jimeng = provider === '即梦';
    // Explore keeps the same URL when opening a card and again when opening its full detail.
    if (jimeng) {
        const card = all(document, '[role="dialog"] .lv-modal-content').at(-1);
        const more = card && all(card, 'button[aria-label="详情"]')[0];
        if (more && card.querySelector('button[aria-label="添加技能"],button[aria-label="去使用"]')) {
            const title = card.querySelector('h2')?.innerText.trim();
            more.click();
            for (let i = 0; i < 60; i++) {
                await new Promise(resolve => setTimeout(resolve, 100));
                const next = all(document, '[role="dialog"] .lv-modal-content').at(-1);
                if (title && next?.querySelector('h2')?.innerText.trim() === title &&
                    next.innerText.includes('技能描述') && !next.contains(more)) break;
                if (i === 59) return { error: '即梦详情尚未打开，请在「技能内容」加载后重试。' };
            }
        }
    }
    const panes = all(document, '.skill-files-pane');
    const dialogs = all(document, '[role="dialog"],dialog');
    // The public showcase is a modal without a dialog role. Its URL resets to /skills.
    // Only use the selected listing and field labels, never typed values or uploads.
    const showcase = provider === 'Lovart' && all(document, '.bg-lo-special-modal-backdrop h2')
        .find(h => h.closest('.bg-lo-special-modal-backdrop').querySelector('h3'));
    const detail = jimeng && (dialogs.at(-1) || all(document, '[data-skill-detail], .skill-detail, .skill-content').at(-1));
    const scope = detail || (showcase && showcase.closest('.bg-lo-special-modal-backdrop')) || panes[0]?.closest('.my-skill-detail__body') || dialogs.at(-1) || document.querySelector('main') || document;
    if (provider === 'Lovart' && !showcase && !panes.length && !dialogs.length &&
        /\/skills\/?$/.test(location.pathname) && !scope.querySelector('[data-skill-body], [data-file-path], .skill-detail .markdown-body')) {
        return { choose: true, error: '请先打开一个技能的详情弹窗，再提取正文。' };
    }
    const name = (all(scope, '.my-skill-detail__name,[data-skill-title]')[0] || all(scope, 'h1,h2')[0])?.innerText.trim();
    const description = all(scope, '.my-skill-detail__desc')[0]?.innerText.trim();
    const files = [];
    const meta = {};
    if (provider === 'Lovart') {
        // Only inspect the selected work. Exclude the uploader, profile and surrounding gallery.
        const label = all(scope, 'h2,h3,h4,strong,span,div').find(e =>
            /^(效果示例|示例作品|examples?|results?|showcase)$/i.test(e.innerText?.trim()));
        const mediaURL = value => {
            if (!value || !URL.canParse(value, location.href)) return;
            const u = new URL(value, location.href);
            if (u.protocol === 'https:' && !u.port && !u.username && !u.password &&
                /(^|\.)lovart\.ai$/i.test(u.hostname)) return u.href;
        };
        const candidates = [];
        for (const el of all(scope, 'img,video,[style*="background"],[data-skill-cover]')) {
            if (el.closest('form,[class*="upload" i],[class*="avatar" i],[data-avatar]') ||
                /avatar|头像/i.test(el.alt || '')) continue;
            const afterLabel = label && (label.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING);
            const named = el.alt && (el.alt.startsWith(name || showcase?.innerText.trim() || '示例') || /示例|封面|example|cover/i.test(el.alt));
            const {width,height} = el.getBoundingClientRect();
            const explicit = named || el.closest('[data-skill-cover],.skill-cover,[class*="example" i]');
            if (!explicit && !afterLabel && (width < 120 || height < 80)) continue;
            if (label && !afterLabel && !explicit) continue;
            if (!explicit && width > 0 && height > 0 && Math.max(width,height) <= 64) continue;
            const bg = getComputedStyle(el).backgroundImage.match(/^url\(["']?([^"')]+)["']?\)$/)?.[1];
            const video = el.tagName === 'VIDEO';
            const poster = [el.poster, video ? null : el.currentSrc, video ? null : el.getAttribute('src'),
                el.dataset.src, el.dataset.original, bg].map(mediaURL).find(Boolean);
            const src = video && [el.currentSrc, el.getAttribute('src'), el.querySelector('source')?.src].map(mediaURL).find(Boolean);
            if (poster || src) candidates.push({ poster, video: src || undefined, area: width * height });
        }
        candidates.sort((a,b) => b.area-a.area);
        meta.poster = candidates.find(x => x.poster)?.poster;
        meta.video = candidates.find(x => x.video)?.video;
    }
    if (jimeng && detail && scope.querySelector('.lv-modal-content')) {
        const section = label => all(scope, '[class*="section-label-"]').find(e => e.innerText.trim() === label)?.nextElementSibling;
        const descriptionSection = section('技能描述');
        // Official Explore cards can have just a hero, intro and “去使用”, without a detail action.
        const official = !descriptionSection && all(scope, '[class*="meta-content-"]')
            .some(el => el.innerText.trim() === '即梦官方') && !all(scope, 'button[aria-label="详情"]').length;
        const intro = descriptionSection || (official && all(scope, '[class*="intro-scroll-"] p[class*="description-"]')[0]);
        if (intro && name) {
            const show = all(scope, official ? '[class*="hero-region-"]' : 'main [class*="showcase-"]')[0];
            const video = show && all(show, 'video')[0];
            const img = show && all(show, 'img')[0];
            const info = { provider, name, description: intro.innerText.trim(),
                author: official ? '即梦官方' : all(scope, '[class*="author-name-"]')[0]?.innerText.trim(),
                poster: video?.poster || img?.currentSrc || img?.src, video: video?.currentSrc || video?.src };
            const content = section('技能内容');
            if (!content) return { ...info, files: [] };
            const editor = all(content, '.tiptap[contenteditable="false"]')[0];
            if (!editor?.innerText.trim()) return { error: '技能内容尚未加载完成，请稍后重试。' };
            // The read-only view contains structured HTML, not raw Markdown.
            const format = node => {
                if (node.nodeType === 3) return node.textContent;
                if (node.nodeType !== 1 || !visible(node)) return '';
                const tag = node.tagName;
                if (tag === 'BR') return '\n';
                if (tag === 'PRE') return '\n\n```\n' + node.innerText + '\n```\n\n';
                if (tag === 'TABLE') {
                    const rows = [...node.rows].map(row => [...row.cells].map(cell =>
                        format(cell).trim().replace(/\n+/g, '<br>').replace(/\|/g, '\\|')));
                    if (!rows.length) return '';
                    rows.splice(1, 0, rows[0].map(() => '---'));
                    return '\n\n' + rows.map(cells => '| ' + cells.join(' | ') + ' |').join('\n') + '\n\n';
                }
                const value = [...node.childNodes].map(format).join('');
                if (/^H[1-6]$/.test(tag)) return '\n\n' + '#'.repeat(Number(tag[1])) + ' ' + value + '\n\n';
                if (tag === 'P') return value + '\n\n';
                if (tag === 'LI') {
                    const list = node.parentElement;
                    const prefix = list.tagName === 'OL' ? (list.start + [...list.children].indexOf(node)) + '. ' : '- ';
                    return prefix + value.trim().replace(/\n+/g, '\n' + ' '.repeat(prefix.length)) + '\n';
                }
                if (tag === 'UL' || tag === 'OL') return '\n' + value + '\n';
                if (tag === 'STRONG') return '**' + value + '**';
                if (tag === 'CODE') return '`' + value + '`';
                if (tag === 'A' && node.protocol === 'https:') return '[' + value + '](' + node.getAttribute('href') + ')';
                return value;
            };
            const body = format(editor).trim().replace(/\n{3,}/g, '\n\n');
            return { ...info, rendered: true, files: [{ path: 'SKILL.md', body }] };
        }
    }
    if (jimeng) {
        const explicit = all(scope, '[data-skill-body], textarea[aria-label="技能指令"], [data-file-path], [data-filename], .skill-files-pane').length;
        if (!explicit && (!detail || !/技能|skill|技能指令/i.test(scope.innerText) && !scope.matches('[data-skill-detail], .skill-detail, .skill-content'))) {
            return { choose: true, error: '请先打开一个即梦技能的详情，再提取。' };
        }
        if (detail) {
            meta.description = all(scope, '[data-skill-description], .skill-description')[0]?.innerText.trim()
                || all(scope, 'p').find(e => !e.closest('[role="tabpanel"],.markdown-body,[data-skill-body],pre'))?.innerText.trim();
            meta.author = all(scope, '[data-skill-author], .skill-author, [rel="author"]')[0]?.innerText.trim().replace(/^@/, '');
            const video = all(scope, 'video')[0];
            meta.video = video?.currentSrc || video?.src || video?.querySelector('source')?.src;
            const img = all(scope, '[data-skill-cover] img,img[data-skill-cover],.skill-cover img,img[alt*="示例"],img[alt*="封面"]')[0];
            meta.poster = video?.poster || img?.currentSrc || img?.src;
        }
    }
    let rendered = false;
    const fail = '未读到完整技能正文。请打开显示 SKILL.md 或技能指令的详情页。若是公开作品，请等待作品详情加载完成。';
    // Only switch visible file tabs inside this detail. Never click links or action buttons.
    const pathOf = el => (el.dataset.filePath || el.dataset.filename || el.innerText).trim().replace(/^\.\//, '');
    const tabs = detail && all(scope, '[role="tab"],button[data-file-path],button[data-filename]').filter(el =>
        !el.closest('a,form') && /^[^\n]+\.(md|markdown|txt|json|ya?ml|csv)$/i.test(pathOf(el)));
    if (tabs && tabs.some(el => /^skill\.md$/i.test(pathOf(el))) && !panes.length) {
        const original = tabs.find(el => el.matches('[aria-selected="true"],[data-state="active"],.active'));
        if (tabs.length > 48) return { error: '文件数量超过 48 份。' };
        const read = () => {
            const panels = all(scope, '[role="tabpanel"]');
            if (panels.length > 1) return;
            const panel = panels[0] || scope;
            if (panel.matches('[aria-busy="true"]') || panel.querySelector('.cm-gap')) return;
            const text = all(panel, '[data-skill-body],.markdown-body,.cm-content,textarea[readonly],pre')[0] || panels[0];
            if (!text) return;
            const body = (text.tagName === 'TEXTAREA' ? text.value : text.innerText).trim();
            if (!body || /^(加载中|loading|暂无内容|无权查看)[. …。]*$/i.test(body)) return;
            return { body, rendered: !text.matches('pre,textarea,.cm-content,[data-skill-body]') };
        };
        const start = original || tabs.find(el => /^skill\.md$/i.test(pathOf(el)));
        try {
            for (const tab of [start, ...tabs.filter(t => t !== start)]) {
                const path = pathOf(tab);
                const previous = tab === start ? undefined : read()?.body;
                if (tab !== original) tab.click();
                let content;
                for (let i = 0; i < 30; i++) {
                    await new Promise(resolve => setTimeout(resolve, 100));
                    const next = read();
                    if (!next || next.body === previous || tab.ariaSelected === 'false') continue;
                    if (content?.body === next.body) break;
                    content = next;
                }
                if (!content || read()?.body !== content.body || !scope.isConnected)
                    return { error: '未能确认文件内容，请等待加载完成后重试 · ' + path };
                files.push({ path, body: content.body });
                rendered ||= content.rendered;
            }
        } finally {
            if (original?.isConnected && tabs.length > 1) original.click();
        }
    } else if (!showcase && panes.length === 1) {
        const pane = panes[0];
        const toolbar = pane.querySelector('.skill-files-pane__file-select');
        const path = toolbar?.innerText.split('\n')[0].trim();
        const count = Number(toolbar?.innerText.match(/(\d+)\s*(?:个文件|files?)/i)?.[1] || 1);
        const toggle = label => all(pane, '.skill-files-pane__view-toggle [aria-label]').find(e => label.test(e.ariaLabel));
        const wait = () => new Promise(resolve => setTimeout(resolve, 100));
        const current = () => pane.querySelector('.skill-files-pane__file-select')?.innerText.split('\n')[0].trim();
        const select = async wanted => {
            pane.querySelector('.skill-files-pane__file-select')?.click();
            await wait();
            const options = all(document, '[role="listbox"] [role="option"],[role="menu"] [role="menuitem"],.skill-files-pane [role="option"]');
            const entry = options.find(e => wanted(e.innerText.trim()));
            if (!entry || options.length !== count) return;
            const next = entry.innerText.trim();
            entry.click();
            for (let i = 0; i < 30; i++) {
                await wait();
                if (current() === next) return next;
            }
        };
        const editor = () => pane.querySelector('.skill-files-pane__content .cm-content');
        const preview = !editor() && toggle(/^(预览|preview)$/i);
        const read = async previous => {
            if (!editor()) toggle(/^(代码|code|source)$/i)?.click();
            for (let i = 0; i < 50; i++) {
                await wait();
                const node = editor();
                if (!node || !visible(node) || !node.innerText.trim() || node.innerText === previous) continue;
                // A CodeMirror gap stands for lines not currently rendered. Never save a partial file.
                if (node.querySelector('.cm-gap')) {
                    if (count !== 1 || !preview) return;
                    preview.click();
                    await wait();
                    const article = pane.querySelector('.skill-files-pane__content .lo-native-scrollbar');
                    if (article && visible(article) && !editor()) { rendered = true; return article.innerText.trim(); }
                    return;
                }
                return [...node.children].filter(e => e.classList.contains('cm-line')).map(e => e.textContent).join('\n');
            }
        };
        if (!path || count > 48) return { error: fail };
        let previous;
        try {
            for (let i = 0; i < count; i++) {
                const selected = i ? await select(next => !files.some(f => f.path === next)) : path;
                if (!selected) return { error: '无法确认文件菜单中的全部附件，已停止导入。' };
                const body = await read(previous);
                if (!body || current() !== selected) return { error: '文件尚未完整加载，请稍后重试。' };
                files.push({ path: selected, body });
                previous = editor()?.innerText;
            }
        } finally {
            if (current() !== path) await select(next => next === path);
            if (preview && editor()) toggle(/^(预览|preview)$/i)?.click();
        }
    } else if (showcase || !panes.length) {
        const nodes = all(scope, '[data-file-path], [data-filename], [data-skill-body], .skill-content .markdown-body, .skill-detail .markdown-body, pre, textarea[aria-label="技能指令"]');
        for (const node of nodes) {
            if (nodes.some(parent => parent !== node && parent.contains(node))) continue;
            const body = (node.tagName === 'TEXTAREA' ? node.value : node.innerText).trim();
            const path = node.dataset.filePath || node.dataset.filename || 'SKILL.md';
            if (node.tagName === 'PRE' && !node.dataset.filePath && !node.dataset.filename &&
                !/^---\s*\nname:/i.test(body) && !/^skill\.md$/i.test(node.previousElementSibling?.innerText.trim() || '')) continue;
            files.push({ path, body });
        }
    }
    if (!files.length && showcase) {
        const title = showcase.innerText.trim();
        const paragraphs = all(scope, 'p').map(e => e.innerText.trim()).filter(Boolean);
        const author = all(scope, 'span').find(e => e.innerText.trim() && !e.closest('button'))?.innerText.trim();
        if (title && paragraphs.length) return { provider, name: title, description: paragraphs[0],
            fields: paragraphs.slice(1, 13), ...meta, author, files: [] };
    }
    if (!files.length && detail && name && meta.description) {
        return { provider, name, ...meta, files: [] };
    }
    if (files.filter(f => /^skill\.md$/i.test(f.path)).length !== 1) return { error: fail };
    return { provider, name, description, ...meta, files, rendered };
}

// Invoked from the popup with activeTab. Only read files after a trusted click.
export function chooseLovartSkill() {
    document.getElementById('cats-tv-skill-picker')?.remove();
    const bar = document.createElement('div');
    bar.id = 'cats-tv-skill-picker';
    bar.style.cssText = 'position:fixed;top:12px;left:50%;transform:translateX(-50%);z-index:2147483647;display:flex;align-items:center;gap:12px;background:#19191d;color:white;padding:10px 16px;border-radius:16px;box-shadow:0 4px 24px #0004;font:14px/1.5 system-ui;max-width:90vw';
    const label = document.createElement('span');
    const submit = document.createElement('button');
    const close = document.createElement('button');
    label.textContent = 'Cat’s TV · 请打开一个技能，再点击右侧提取';
    submit.textContent = '提取当前技能';
    submit.style.cssText = 'white-space:nowrap;padding:6px 12px;border-radius:20px;color:black;background:white;cursor:pointer';
    close.textContent = '×';
    close.setAttribute('aria-label', '退出选择');
    close.style.cssText = 'cursor:pointer;color:white;font-size:20px';
    close.onclick = () => bar.remove();
    submit.onclick = async event => {
        if (!event.isTrusted || submit.disabled) return;
        submit.disabled = close.disabled = true;
        label.textContent = '正在读取当前技能…';
        try {
            const reply = await chrome.runtime.sendMessage({ type: location.origin === 'https://jimeng.jianying.com' ? 'jimeng-preview' : 'lovart-preview' });
            if (reply?.ok) bar.remove();
            else label.textContent = reply?.error || '请重新打开扩展。';
        } catch { label.textContent = '请重新打开 Cat’s TV 扩展。'; }
        finally { submit.disabled = close.disabled = false; }
    };
    bar.append(label, submit, close);
    document.body.append(bar);
}
