export function channelForURL(raw) {
    try {
        const url = new URL(raw);
        if (url.protocol !== "https:") return "";
        if (url.hostname === "flow.google.com" && /^\/project\/[^/]+\/?$/.test(url.pathname)) return "google-flow";
        if (url.hostname === "labs.google" && /^\/fx\/(?:[^/]+\/)?tools\/flow\/project\/[^/]+\/?$/.test(url.pathname)) return "google-flow";
        if (url.hostname === "gemini.google.com" && /^\/app(?:\/[^/]+)?\/?$/.test(url.pathname)) return "gemini-web";
        if (url.hostname === "www.flowmusic.app" && /^(?:\/|\/session(?:\/[^/]+)?\/?)$/.test(url.pathname)) return "flow-music";
    } catch { /* Browser activation may occur outside the two supported sites. */ }
    return "";
}

export { flowPage } from './flow-page.mjs';
export { flowMusicPage } from './flow-music-page.mjs';

// Flow players can stream media without exposing a readable source element.
// Run the matched result's download action in the page world to see the Blob handed to
// the official download anchor, even if Flow revokes its URL immediately.
export async function downloadPageMedia(prompt, previous = [], existing = false, kind = 'video', provider = 'google-flow', trackPath, match = {}) {
    if (match.url && match.url !== location.href) return { outcome: 'existing_missing' };
    const clean = text => String(text || '').replace(/\s+/g, ' ').trim();
    const expected = clean(prompt);
    if (!expected) return { outcome: 'existing_missing' };
    const flowImage = provider === 'google-flow' && kind === 'image';
    if (flowImage && (!match.mediaId || previous.includes(match.mediaId))) return { outcome: 'existing_missing' };
    const imageOf = tile => {
        const images = [...tile.querySelectorAll('flow-image-tile img[data-media-id]')].filter(img =>
            !img.closest('flow-batch-info,flow-ingredient-chip') && img.getAttribute('data-media-id') === match.mediaId);
        return images.length === 1 ? images[0] : null;
    };
    const matches = provider === 'google-flow' ? [...document.querySelectorAll('flow-batch-info')].flatMap(info => {
        const promptElement = info.querySelector('flow-expandable-prompt');
        const text = promptElement?.querySelector('.prompt-text') || promptElement;
        if (clean(text?.innerText || text?.textContent) !== expected) return [];
        const tile = kind === 'image' ? 'flow-image-tile' : 'flow-video-tile';
        return [...(info.parentElement?.querySelectorAll(`flow-grid-tile-container[aria-label]:has(${tile})`) || [])];
    }).filter(tile => !previous.includes(`${kind}:${tile.getAttribute('aria-label')}`) &&
        (flowImage ? imageOf(tile) : (!match.flowTile || tile.getAttribute('aria-label') === match.flowTile) &&
            (!match.mediaId || [...tile.querySelectorAll('[data-media-id]')].some(e => e.getAttribute('data-media-id') === match.mediaId)))) : [];
    const geminiResponses = provider === 'gemini-web' ? [...document.querySelectorAll('model-response, [data-message-author-role="assistant"]')] : [];
    const queries = provider === 'gemini-web' ? [...document.querySelectorAll('user-query, [data-message-author-role="user"]')] : [];
    const queryText = query => clean(query && ([...query.querySelectorAll('.query-text-line')].map(line => line.textContent).join(' ') || query.textContent));
    const pairedQueries = Number.isInteger(match.previousQueries)
        ? [queries[match.previousQueries]].filter(query => query && queryText(query) === expected)
        : existing ? queries.filter(query => queryText(query) === expected) : queries.slice(-1).filter(query => queryText(query) === expected);
    const query = pairedQueries.length === 1 ? pairedQueries[0] : null;
    const scopedResponse = query?.closest('.conversation-container')?.querySelector('model-response');
    const response = query && (existing || geminiResponses.length > previous.length) &&
        (scopedResponse || (!existing && query === queries.at(-1) && geminiResponses.at(-1)));
    if (response) matches.push(response);
    const music = provider === 'flow-music' && kind === 'audio';
    if (music && /^\/song\/[0-9a-f-]{36}$/i.test(trackPath || '') && !previous.includes(trackPath)) {
        const parts = [...document.querySelectorAll('main .chat-history-part')];
        const user = part => part.matches('.user-part, [data-quote-role="user" i]') || part.querySelector('[data-user-bubble]');
        const turns = parts.filter(user);
        const candidates = Number.isInteger(match.previousQueries) ? [turns[match.previousQueries]].filter(Boolean) : turns;
        const prompts = candidates.filter(turn => clean((turn.querySelector('[data-user-bubble]') || turn).innerText) === expected);
        if (prompts.length !== 1) return { outcome: 'existing_missing' };
        for (const part of parts.slice(parts.indexOf(prompts[0]) + 1)) {
            if (user(part)) break;
            if (!part.matches('.producer-part, [data-quote-role="producer" i]')) continue;
            const songs = new Set([...part.querySelectorAll('a[href^="/song/"]')].map(link => link.getAttribute('href')));
            if (songs.size === 1 && songs.has(trackPath) && part.querySelectorAll('button[aria-label^="More options for " i]').length === 1) {
                matches.push(part);
            }
        }
    }
    if (matches.length !== 1) return existing ? { outcome: 'existing_missing' } : {};
    const reveal = () => {
        matches[0].scrollIntoView({ block: 'nearest', inline: 'nearest' });
        for (const type of ['pointerenter', 'mouseenter', 'mouseover']) {
            matches[0].dispatchEvent(new MouseEvent(type, { bubbles: type === 'mouseover', view: window }));
        }
    };
    const preview = flowImage && imageOf(matches[0]);
    const stillMatched = () => matches[0].isConnected && (!match.url || location.href === match.url) &&
        imageOf(matches[0]) === preview && preview.complete && preview.naturalWidth && preview.naturalHeight;
    if (flowImage) {
        reveal();
        await new Promise(resolve => setTimeout(resolve, 150));
        if (!stillMatched()) return {};
    }
    const buttons = [...matches[0].querySelectorAll('button[aria-label]')];
    const more = buttons.find(button => (music ? /^More options for /i : /^(更多选项|More options)$/i).test(button.getAttribute('aria-label') || ''));
    const direct = flowImage ? buttons.find(button => /^(下载|下载原图|Download|Download image)$/i.test(button.getAttribute('aria-label'))) :
        provider === 'gemini-web' && buttons.find(button => /下载.*(?:图片|视频)|(?:Download|Save).*(?:image|video)|下载原图/i.test(button.getAttribute('aria-label') || ''));
    const menuItems = () => [...document.querySelectorAll('[role="menuitem"]')].filter(element => element.getClientRects().length > 0);
    const label = element => {
        const copy = element.cloneNode(true);
        copy.querySelectorAll('[aria-hidden="true"], mat-icon, svg').forEach(icon => icon.remove());
        return clean(copy.getAttribute('aria-label') || copy.textContent);
    };
    const waitForItem = async pattern => {
        for (let i = 0; i < 20; i++) {
            const item = menuItems().find(element => pattern.test(label(element)));
            if (item) return item;
            await new Promise(resolve => setTimeout(resolve, 100));
        }
    };
    if (flowImage && (direct?.disabled || (!direct && (!more || more.disabled)))) return {};
    if (!direct && (!more || menuItems().length)) return { outcome: 'download_controls' };
    let download = direct;
    if (!direct) {
        if (!flowImage) reveal();
        if (music) more.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, pointerType: 'mouse', isPrimary: true }));
        else more.click();
        download = await waitForItem(/^(下载|Download)$/i);
    }
    if (!download) return { outcome: 'download_controls' };

    const limit = 30 * 1024 * 1024;
    const urls = new Map();
    const createObjectURL = URL.createObjectURL;
    const anchorClick = HTMLAnchorElement.prototype.click;
    const anchorDispatch = HTMLAnchorElement.prototype.dispatchEvent;
    let provide;
    const received = new Promise(resolve => { provide = resolve; });
    const mediaFrom = anchor => {
        const extension = { image: /\.(?:png|webp|jpe?g|avif)$/i, audio: /\.mp3$/i, video: /\.mp4$/i }[kind];
        if (!anchor.hasAttribute('download') || !extension?.test(anchor.download)) return false;
        // On Flow, a detached download anchor can belong to another tile.
        // Official image filenames end with the first group of the media UUID.
        if (flowImage && /^[a-f0-9]{8}-/i.test(match.mediaId) &&
            !anchor.download.replace(extension, "").toLowerCase().endsWith("_" + match.mediaId.slice(0, 8).toLowerCase())) return false;
        const href = anchor.href;
        const blob = urls.get(href);
        // The hook runs on the whole page. Exclude old preview URLs, other
        // tiles' download anchors and downloads after navigation.
        if (flowImage && (!stillMatched() || href === preview.currentSrc || href === preview.src ||
            (anchor.closest('flow-grid-tile-container') && !matches[0].contains(anchor)) ||
            (blob?.type && !/^(image\/|application\/octet-stream$)/i.test(blob.type)))) return false;
        if (blob) { provide(blob); return true; }
        // The page may create the Blob URL before the handler runs. Start
        // reading synchronously so a subsequent revocation cannot race it.
        if (href.startsWith(`blob:${location.origin}/`)) {
            provide(fetch(href).then(response => response.ok ? response.blob() : null).catch(() => null));
            return true;
        }
        return false;
    };
    const capture = event => {
        if (flowImage && event.isTrusted) { provide(null); return; }
        const anchor = event.target.closest?.('a[download]');
        if (anchor && mediaFrom(anchor)) { event.preventDefault(); event.stopImmediatePropagation(); }
    };
    const wrappedCreate = function (object) {
        const url = createObjectURL.call(this, object);
        if (object instanceof Blob && object.size <= limit) urls.set(url, object);
        return url;
    };
    const wrappedClick = function (...args) {
        if (!mediaFrom(this)) return anchorClick.apply(this, args);
    };
    const wrappedDispatch = function (event) {
        if (event.type === 'click' && mediaFrom(this)) return false;
        return anchorDispatch.call(this, event);
    };
    URL.createObjectURL = wrappedCreate;
    HTMLAnchorElement.prototype.click = wrappedClick;
    HTMLAnchorElement.prototype.dispatchEvent = wrappedDispatch;
    document.addEventListener('click', capture, true);
    let timer;
    try {
        if (flowImage && !stillMatched()) return { outcome: 'existing_missing' };
        download.click();
        if (!direct) {
            const format = music ? /^MP3$/i : /(?:^原图$|原始尺寸|原始大小|Original size|Original resolution|^Original$|^PNG$)/i;
            const original = await Promise.race([received.then(() => null), waitForItem(format)]);
            if (music && !original) return { outcome: 'download_controls' };
            original?.click();
        }
        const blob = await Promise.race([received, new Promise(resolve => { timer = setTimeout(resolve, flowImage ? 90000 : 18000); })]);
        if (!blob || !blob.size || blob.size > limit) return { outcome: 'media' };
        if (flowImage) {
            const image = await createImageBitmap(blob).catch(() => null);
            if (!image) return { outcome: 'media' };
            const { width, height } = image;
            image.close();
            if (!stillMatched() || width < preview.naturalWidth || height < preview.naturalHeight ||
                Math.max(width, height) <= 512 || Math.abs(width * preview.naturalHeight / (height * preview.naturalWidth) - 1) > 0.06) {
                return { outcome: 'media' };
            }
        }
        const bytes = new Uint8Array(await blob.arrayBuffer());
        if (bytes.length < 12 || (kind === 'video' && String.fromCharCode(...bytes.subarray(4, 8)) !== 'ftyp')) return { outcome: 'media' };
        const chunks = [];
        for (let i = 0; i < bytes.length; i += 8192) chunks.push(String.fromCharCode(...bytes.subarray(i, i + 8192)));
        return { encoded: btoa(chunks.join('')) };
    } finally {
        clearTimeout(timer);
        document.removeEventListener('click', capture, true);
        if (URL.createObjectURL === wrappedCreate) URL.createObjectURL = createObjectURL;
        if (HTMLAnchorElement.prototype.click === wrappedClick) HTMLAnchorElement.prototype.click = anchorClick;
        if (HTMLAnchorElement.prototype.dispatchEvent === wrappedDispatch) delete HTMLAnchorElement.prototype.dispatchEvent;
    }
}

export async function geminiPage(action, request, previous = []) {
    const matches = [...document.querySelectorAll('.ql-editor[contenteditable="true"], [role="textbox"][contenteditable="true"]')];
    const editor = matches.find(element => element.getClientRects().length > 0);
    const responses = () => [...new Set([...document.querySelectorAll('model-response .markdown, [data-message-author-role="assistant"] .markdown')])];
    const clean = text => String(text || "").replace(/\s+/g, " ").trim();
    const userQueries = () => [...document.querySelectorAll('user-query, [data-message-author-role="user"]')];
    const queryText = query => [...query.querySelectorAll('.query-text-line')].map(line => line.innerText || line.textContent).join("\n") || query.innerText || query.textContent;
    const tokens = text => String(text || "").normalize("NFKC").replace(/[^\p{L}\p{N}]/gu, "").toLowerCase();
    const turns = () => [...document.querySelectorAll('model-response, [data-message-author-role="assistant"]')];
    const mediaMode = request.kind === 'image' || request.kind === 'video';
    const flowTemplate = request.kind === 'image' && request.model === 'gemini-flow-shot-explorer';
    const editing = request.kind === 'image' && ['layers', 'motion'].includes(request.imageEdit);
    const layerMode = editing && request.imageEdit === 'layers';
    const reference = request.reference;
    const templatePrompt = `Use the official Shot Explorer template on the attached reference. Return one still image and its Google Flow project link. Use the template only. ${request.prompt}`;
    const submittedPrompt = flowTemplate ? `Google Flow ${templatePrompt}` : request.prompt;
    const visible = selector => [...document.querySelectorAll(selector)].filter(item => item.getClientRects().length > 0);
    const tools = () => visible('button[aria-haspopup="menu"]').find(button =>
        /^(上传和工具|Uploads? and tools|Add files and tools|Tools)$/i.test(button.getAttribute('aria-label') || ''));
    const mediaTools = {
        image: /制作图片|创建图片|生成图片|Create (?:an? )?images?/i,
        video: /制作视频|创建视频|生成视频|Create (?:a )?videos?/i,
    };
    // These are the names Google documents for the two desktop media tools.
    // The logged-in account must expose the tool before it is listed.
    const mediaModels = { image: "Nano Banana 3", video: "Gemini Omni 1.2 Flash" };
    const availableTool = kind => visible('[role="menuitemcheckbox"], [role="menuitem"]').find(item =>
        !item.disabled && item.getAttribute("aria-disabled") !== "true" && mediaTools[kind].test(item.getAttribute("aria-label") || item.innerText));
    const modelPicker = () => visible('button[aria-label]').find(button =>
        /打开模式选择器|Open (?:the )?(?:mode|model) (?:selector|picker)|(?:Select|Choose|Change) (?:the )?model/i.test(button.getAttribute("aria-label")));
    const textOptions = () => visible('[role="menuitemradio"]').flatMap(item => {
        if (item.disabled || item.getAttribute("aria-disabled") === "true") return [];
        const lines = item.innerText.split("\n").map(line => line.trim()).filter(Boolean);
        const mode = item.querySelector(".label")?.textContent.trim() || lines[0];
        if (!mode) return [];
        const model = lines.slice(1).find(line => /^(?:Gemini\s+)?(?:\d+\s+(?:Hydrogen|Neon|Carbon)|\d(?:\.\d+)?\s+(?:Flash|Pro)|Fast|Thinking)$/i.test(line));
        const label = model || mode;
        const slug = /^(自动|Auto)$/i.test(mode) ? "auto" : label.toLowerCase().replace(/[^a-z0-9.]+/g, "-").replace(/^-|-$/g, "");
        return slug ? [{ item, mode, label, id: "gemini-web-" + slug }] : [];
    });
    const closeMenu = button => button?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    const paint = () => new Promise(resolve => setTimeout(resolve, 180));
    const waitForMenu = async read => {
        for (let i = 0; i < 16; i++) {
            await paint();
            if (read()) return true;
        }
        return false;
    };
    const attachmentImages = () => visible('img.gem-attachment-style-img').filter(image =>
        !image.closest('user-query, model-response, .conversation-container, [data-message-author-role]'));
    const attached = () => {
        const images = attachmentImages();
        return images.length === 1 && images[0].complete && images[0].naturalWidth > 0;
    };

    async function attachReference() {
        const trigger = tools();
        if (!trigger) return false;
        if (trigger.getAttribute("aria-expanded") !== "true") trigger.click();
        await paint();
        const uploads = [...document.querySelectorAll('input[type="file"]')]
            .filter(input => input.accept.split(',').some(type => type.trim() === "image/*"));
        if (uploads.length !== 1) return false;
        const file = new File([Uint8Array.from(atob(reference.data), char => char.charCodeAt(0))], reference.name, { type: reference.mime });
        const transfer = new DataTransfer();
        transfer.items.add(file);
        uploads[0].files = transfer.files;
        uploads[0].dispatchEvent(new Event("change", { bubbles: true, composed: true }));
        const deadline = Date.now() + 20_000;
        while (!attached() && Date.now() < deadline) await paint();
        if (trigger.getAttribute("aria-expanded") === "true") closeMenu(trigger);
        return attached();
    }

    if (request.expectedURL && location.href !== request.expectedURL) return { outcome: 'controls' };
    if (action === "health") {
        if (request.opening) {
            const needsPicker = request.catalog || (request.kind === "text" && request.model && request.model !== "web-default");
            if (document.readyState !== "complete" || (needsPicker && !modelPicker()) ||
                ((request.catalog || mediaMode) && !tools())) return false;
        }
        if (!request.project) return Boolean(editor);
        if (visible('[role="alert"], .error-message, .mat-mdc-snack-bar-label')
            .some(e => /(?:conversation|chat) (?:not found|was deleted|does not exist)|找不到此对话|此对话已删除/i.test(e.innerText))) return 'expired';
        if (!editor) return false;
        // A saved Gemini URL briefly displays a blank composer during hydration.
        return location.pathname === '/app' ? userQueries().length === 0 : userQueries().length > 0;
    }
    // A submitted Gemini turn can replace the composer while the conversation loads.
    if (!editor && action !== "observe") return { outcome: "sign_in" };
    if (action === "catalog") {
        if (tools()?.getAttribute("aria-expanded") === "true" ||
            modelPicker()?.getAttribute("aria-expanded") === "true") return {};
        const result = {};
        const toolMenu = tools();
        if (toolMenu) {
            toolMenu.click();
            await waitForMenu(() => availableTool("image") || availableTool("video"));
            result.imageModels = availableTool("image") ? [mediaModels.image] : [];
            result.videoModels = availableTool("video") ? [mediaModels.video] : [];
            closeMenu(toolMenu);
            await paint();
            if (toolMenu.getAttribute("aria-expanded") === "true") {
                toolMenu.click();
                await paint();
            }
        }
        const picker = modelPicker();
        if (picker) {
            picker.click();
            await waitForMenu(() => textOptions().length);
            const rows = textOptions();
            result.models = rows.map(row => row.id);
            result.modelNames = Object.fromEntries(rows.map(row => [row.id, row.label]));
            closeMenu(picker);
            await paint();
            if (picker.getAttribute("aria-expanded") === "true") picker.click();
        }
        return result;
    }
    if (action === "prepare") return editor.textContent.trim() || attachmentImages().length ||
        visible("button[aria-label]").some(b => /^(停止(?:生成|回答)?|Stop (generating|response))$/i.test(b.getAttribute('aria-label'))) ? { outcome: "controls" } : { previous: (mediaMode ? turns() : responses()).map(() => ''), previousQueries: userQueries().length };
    if (action === "submit") {
        if (request.existingMedia || editor.textContent.trim() || (!mediaMode && request.kind !== "text")) return { outcome: "controls" };
        if (flowTemplate || editing) {
            if (!reference?.data || !reference.name || attachmentImages().length ||
                !/^image\/(?:jpeg|png|webp)$/.test(reference.mime || "")) return { outcome: "controls" };
        }
        if (mediaMode && !flowTemplate) {
            if (request.model && request.model !== mediaModels[request.kind]) return { outcome: "controls" };
            const trigger = tools();
            if (trigger?.getAttribute("aria-expanded") !== "true") trigger?.click();
            await waitForMenu(() => availableTool(request.kind));
            const control = availableTool(request.kind);
            if (!control) return { outcome: 'controls' };
            if (control.getAttribute('aria-checked') !== 'true') control.click();
            else closeMenu(trigger);
            await paint();
        } else if (!flowTemplate) {
            const activeTool = visible('button[aria-label]').find(button =>
                /^(取消选择[“"']?(?:图片|视频|音乐)|Deselect\s+(?:Images?|Videos?|Music))/i.test(button.getAttribute("aria-label")));
            activeTool?.click();
            const alreadyAuto = request.model === "gemini-web-auto" &&
                /(?:当前模式为[“"]?自动|current (?:mode|model)(?: is|:)? [“"]?auto\b)/i.test(modelPicker()?.getAttribute('aria-label') || '');
            if (request.model && request.model !== "web-default" && !alreadyAuto) {
                const picker = modelPicker();
                if (!picker) return { outcome: "controls" };
                if (picker.getAttribute("aria-expanded") !== "true") picker.click();
                await waitForMenu(() => textOptions().length);
                const selected = textOptions().find(row => row.id === request.model);
                if (!selected) { closeMenu(picker); return { outcome: "controls" }; }
                if (selected.item.getAttribute("aria-checked") !== "true") selected.item.click();
                else closeMenu(picker);
                await paint();
                const appliedPicker = modelPicker();
                if (!appliedPicker) return { outcome: "controls" };
                if (appliedPicker.getAttribute("aria-expanded") !== "true") appliedPicker.click();
                await waitForMenu(() => textOptions().length);
                const verified = textOptions().find(row => row.id === request.model)?.item.getAttribute("aria-checked") === "true";
                closeMenu(appliedPicker);
                await paint();
                if (!verified) return { outcome: "controls" };
            }
        }
        const currentEditor = () => visible('.ql-editor[contenteditable="true"], [role="textbox"][contenteditable="true"]').at(0);
        let liveEditor = currentEditor();
        if (!liveEditor || liveEditor.textContent.trim()) return { outcome: 'controls' };
        liveEditor.focus();
        const flowChip = () => liveEditor?.querySelector('[data-at-mention-chip="true"][data-mention-tool-name="flow_mcp"]');
        if (flowTemplate) {
            if (!document.execCommand("insertText", false, "@")) return { outcome: "controls" };
            const flowOption = () => visible('[role="menuitem"]').find(item =>
                /^(?:@)?Google Flow(?:[\s,，]|$)/.test(clean(item.getAttribute("aria-label") || item.innerText)));
            for (let attempt = 0; !flowOption() && attempt < 12; attempt++) await paint();
            if (!flowOption()) return { outcome: "controls" };
            flowOption().click();
            await paint();
            liveEditor = currentEditor();
            if (!flowChip()) return { outcome: "controls" };
            liveEditor.focus();
            const paragraph = flowChip().closest('p') || liveEditor;
            window.getSelection().collapse(paragraph, paragraph.childNodes.length);
        }
        if (!document.execCommand("insertText", false, flowTemplate ? ` ${templatePrompt}` : submittedPrompt)) return { outcome: "controls" };
        await new Promise(resolve => setTimeout(resolve, 160));
        const sendButton = () => visible('button[aria-label]').find(e => /^(发送(消息|提示词)?|Send (message|prompt)|Send)$/i.test(e.getAttribute("aria-label") || ""));
        if (flowTemplate || editing) {
            if (tokens(liveEditor.innerText) !== tokens(submittedPrompt)) return { outcome: "controls" };
            if (!await attachReference()) return { outcome: "reference_upload" };
            const deadline = Date.now() + 20_000;
            while ((!sendButton() || sendButton().disabled) && Date.now() < deadline) await paint();
            liveEditor = currentEditor();
            if (!attached()) return { outcome: "reference_upload" };
        }
        if (!sendButton() || sendButton().disabled) await waitForMenu(() => sendButton() && !sendButton().disabled);
        const button = sendButton();
        if (!button || button.disabled || (flowTemplate
            ? !flowChip() || tokens(liveEditor.innerText) !== tokens(submittedPrompt)
            : clean(liveEditor.innerText) !== clean(submittedPrompt))) return { outcome: "controls" };
        const sentQueryCount = userQueries().length;
        if ((request.expectedURL && location.href !== request.expectedURL) ||
            (Number.isInteger(request.previousQueries) && sentQueryCount !== request.previousQueries)) return { outcome: "controls" };
        button.click();
        if (request.kind === "text" && request.bridgeTaskId) {
            for (let attempt = 0; attempt < 9; attempt++) {
                await paint();
                const currentQueries = userQueries();
                if (currentQueries.length > sentQueryCount + 1) break;
                if (currentQueries.length === sentQueryCount + 1 && !clean(liveEditor.innerText)) {
                    // Tag this DOM node after a verified send; no prompt data goes into the marker.
                    currentQueries.at(-1).setAttribute("data-catstv-text-task", request.bridgeTaskId);
                    break;
                }
            }
        }
        return { submitted: true };
    }
    const busy = [...document.querySelectorAll('button[aria-label]')].some(e => /^(停止(?:生成|回答)?|Stop (generating|response))$/i.test(e.getAttribute("aria-label") || "") && e.getClientRects().length > 0);
    const queries = userQueries();
    const matchesPrompt = query => {
        if (!request.existingMedia && request.kind === "text" && request.bridgeTaskId &&
            query.getAttribute("data-catstv-text-task") === request.bridgeTaskId) return true;
        const candidate = queryText(query);
        if (clean(candidate) === clean(submittedPrompt)) return true;
        const expected = tokens(submittedPrompt);
        const displayed = tokens(candidate);
        if (expected && (displayed === expected || (flowTemplate && displayed === tokens(templatePrompt)))) return true;
        // Gemini can collapse structured inputs in the visible message bubble. Only relax
        // matching for the one new text message after the bridge's confirmed send.
        if (request.existingMedia || request.kind !== "text" || !Number.isInteger(request.previousQueries) ||
            queries.length !== request.previousQueries + 1 || expected.length < 144) return false;
        const third = Math.floor(expected.length / 3);
        return displayed.includes(expected.slice(0, 28)) &&
            displayed.includes(expected.slice(third, third + 24)) &&
            displayed.includes(expected.slice(-28));
    };
    const indexed = Number.isInteger(request.previousQueries);
    const candidates = indexed ? [queries[request.previousQueries]].filter(Boolean) : request.existingMedia ? queries : queries.slice(-1);
    const matched = candidates.filter(matchesPrompt);
    const marker = query => query?.closest('.conversation-container')?.getAttribute('id') || '';
    if (action === 'identity') {
        const turnId = marker(matched[0]);
        return { matched: indexed && matched.length === 1 && queries.length === request.previousQueries + 1,
            turnId: /^[a-zA-Z0-9_-]{6,128}$/.test(turnId) ? turnId : undefined };
    }
    if (request.turnId && marker(matched[0]) !== request.turnId) return { outcome: 'existing_missing' };
    if (indexed && !request.existingMedia && queries.length !== request.previousQueries + 1) return {};
    if (matched.length !== 1) return request.existingMedia ? { outcome: 'existing_missing' } : {};
    const query = matched[0];
    const scopedResponse = query.closest('.conversation-container')?.querySelector('model-response');
    if (mediaMode) {
        const candidates = turns();
        if (!request.existingMedia && (busy || candidates.length <= previous.length)) return {};
        const output = scopedResponse || (!request.existingMedia && query === queries.at(-1) ? candidates.at(-1) : null);
        if (!output) return request.existingMedia ? { outcome: 'existing_missing' } : {};
        const flowProjectURL = flowTemplate ? [...output.querySelectorAll('a[href]')].map(link => link.href)
            .find(url => /^https:\/\/(?:flow\.google\.com\/project|labs\.google\/fx\/(?:[^/]+\/)?tools\/flow\/project)\/[a-z\d_-]+\/?(?:[?#].*)?$/i.test(url)) : undefined;
        if (flowTemplate && !flowProjectURL) return {};
        const selector = request.kind === 'video' ? 'video' : 'generated-image img, single-image img, .generated-image img, img[alt*="生成"], img[alt*="Generated" i]';
        const gallery = flowTemplate || layerMode ? [...output.querySelectorAll(selector)] : [];
        if ((flowTemplate || layerMode) && (busy || !gallery.length || gallery.some(image => !image.complete || !image.naturalWidth))) return {};
        const sources = [...new Set(gallery.map(image => image.currentSrc || image.src).filter(Boolean))];
        const media = gallery[0] || output.querySelector(selector);
        const source = media?.currentSrc || media?.src || media?.querySelector('source')?.src;
        const hasDownload = [...output.querySelectorAll('button[aria-label]')].some(button => !button.disabled &&
            /下载.*(?:图片|视频)|(?:Download|Save).*(?:image|video)|下载原图/i.test(button.getAttribute('aria-label') || ''));
        return source || hasDownload ? { source, download: hasDownload, ...(flowProjectURL || layerMode ? { flowProjectURL, submittedPrompt, sources } : {}) } : {};
    }
    const replies = responses();
    const next = request.existingMedia
        ? scopedResponse?.querySelector('.markdown')?.innerText.trim()
        : query === queries.at(-1) ? (scopedResponse?.querySelector('.markdown') ||
            (replies.length > previous.length ? replies.at(-1) : undefined))?.innerText.trim() : '';
    return next && !busy ? { text: next } : {};
}

// Retrieve the asset already exposed by the result element in this tab.
// Keep signed media addresses and file bytes out of persistent storage.
export async function readPageMedia(source) {
    const url = new URL(source, location.href);
    if (!["https:", "blob:"].includes(url.protocol)) throw new Error("unsupported media");
    const googleMedia = ['googleusercontent.com', 'googleapis.com', 'gstatic.com'].some(host => url.hostname === host || url.hostname.endsWith(`.${host}`));
    const sameSite = url.origin === location.origin;
    // Gemini renders these attachments with crossorigin="use-credentials".
    // Use the same credentialed CORS request for the exact attachment origin and path.
    const geminiVideo = location.origin === 'https://gemini.google.com' &&
        url.origin === 'https://contribution.usercontent.google.com' && url.pathname === '/download' && !url.username && !url.password;
    if (!sameSite && (url.protocol !== "https:" || (!googleMedia && !geminiVideo))) throw new Error("unsupported media origin");
    const response = await fetch(url, { credentials: geminiVideo ? "include" : sameSite ? "same-origin" : "omit",
        ...(geminiVideo ? { redirect: 'error' } : {}) });
    if (!response.ok || !response.body) throw new Error("media unavailable");
    const chunks = [];
    const reader = response.body.getReader();
    let count = 0;
    try {
        for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            count += value.length;
            if (count > 30 * 1024 * 1024) throw new Error("media too large");
            for (let i = 0; i < value.length; i += 8192) chunks.push(String.fromCharCode(...value.subarray(i, i + 8192)));
        }
    } finally {
        await reader.cancel().catch(() => {});
        reader.releaseLock();
    }
    return btoa(chunks.join(""));
}
