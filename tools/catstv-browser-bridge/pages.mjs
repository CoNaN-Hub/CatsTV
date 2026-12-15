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

// Runs in the isolated world of the selected Flow project. It uses the same
// visible composer, settings, and result elements that a person uses.
export async function flowPage(action, request, previous = []) {
    const visible = (element) => element && element.getClientRects().length > 0;
    const buttons = (selector = "button") => [...document.querySelectorAll(selector)].filter(visible);
    const label = (element) => element.getAttribute("aria-label") || element.textContent?.trim() || "";
    const byLabel = (expression, selector) => buttons(selector).find(element => expression.test(label(element)));
    const editor = () => [...document.querySelectorAll('[role="textbox"][contenteditable="true"]')].find(visible);
    const trigger = () => byLabel(/^(设置触发器|Settings trigger|Open settings)$/i);
    const submit = () => byLabel(/^(开始生成|Generate|Start generation)$/i);
    const rows = () => [...document.querySelectorAll("flow-batch-info")].map(info => ({ info, row: info.parentElement })).filter(({ row }) => row);
    const mediaOf = (row) => [...row.querySelectorAll("[data-media-id], video, audio")].filter(element => element.matches("img[data-media-id], video, audio"));
    const keyOf = (element) => element.getAttribute("data-media-id") || element.closest("[data-media-id]")?.getAttribute("data-media-id") || element.currentSrc || element.src;
    const resultKeys = row => [
        ...mediaOf(row).map(keyOf),
        ...[...row.querySelectorAll('flow-grid-tile-container[aria-label]')].flatMap(tile => {
            const kind = tile.querySelector('flow-video-tile') ? 'video' : tile.querySelector('flow-image-tile') ? 'image' : '';
            return kind ? [`${kind}:${tile.getAttribute('aria-label')}`] : [];
        }),
    ].filter(Boolean);
    const baseline = () => [...new Set(rows().flatMap(({ row }) => resultKeys(row)))];
    const nextPaint = () => new Promise(resolve => setTimeout(resolve, 120));
    const compact = (text) => String(text || "").replace(/\s+/g, " ").trim();
    const matchedRows = () => rows().filter(({ info }) => {
        const prompt = info.querySelector("flow-expandable-prompt");
        return Boolean(compact(request.prompt)) && compact((prompt?.querySelector(".prompt-text") || prompt)?.textContent) === compact(request.prompt);
    });
    const cleanLabel = (element) => {
        const copy = element.cloneNode(true);
        copy.querySelectorAll('[aria-hidden="true"], mat-icon, svg').forEach(icon => icon.replaceWith(" "));
        return compact(copy.textContent);
    };
    const thinkingLabels = { low: /^(低|Low)$/i, medium: /^(中|Medium)$/i, high: /^(高|High)$/i };
    const modelMenu = () => byLabel(/^(选择模型系列|(?:Choose|Select) model family)$/i);
    const modelItems = () => buttons('[role="menuitem"], [role="option"]');
    const radios = () => buttons('button[role="radio"]');
    const radioLabel = (element) => {
        const named = element.getAttribute("aria-label") || element.querySelector(".toggle-text")?.textContent;
        return named ? compact(named) : cleanLabel(element);
    };
    const modelModes = { image: /^(图片|Image)$/i, video: /^(视频|Video)$/i };
    const findMode = kind => radios().find(element => modelModes[kind]?.test(radioLabel(element)));
    if (action === "catalog") {
        if (!editor() || !trigger() || !submit() || modelMenu()) return {};
        const anchor = trigger();
        anchor.click();
        await nextPaint();
        const original = Object.keys(modelModes).find(kind => findMode(kind)?.getAttribute("aria-checked") === "true");
        const catalog = {};
        try {
            if (!original) return catalog;
            for (const [kind, key] of [["image", "imageModels"], ["video", "videoModels"]]) {
                const radio = findMode(kind);
                if (!radio || radio.disabled) continue;
                if (radio.getAttribute("aria-checked") !== "true") {
                    // Catalog reads can use the current mode with a draft, but
                    // changing modes must not affect the user's existing input.
                    if (compact(editor()?.textContent)) continue;
                    radio.click();
                    await nextPaint();
                }
                const menu = modelMenu();
                if (findMode(kind)?.getAttribute("aria-checked") !== "true" || !menu || menu.disabled) continue;
                menu.click();
                await nextPaint();
                catalog[key] = [...new Set(modelItems().filter(item => !item.disabled && item.getAttribute("aria-disabled") !== "true")
                    .map(cleanLabel).filter(name => name && name.length <= 100))];
                if (menu.getAttribute("aria-expanded") === "true") {
                    menu.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true, cancelable: true }));
                    await nextPaint();
                }
                if (modelMenu()?.getAttribute("aria-expanded") === "true") {
                    modelMenu().click();
                    await nextPaint();
                }
                if (modelMenu()?.getAttribute("aria-expanded") === "true") {
                    anchor.click();
                    await nextPaint();
                    if (!modelMenu()) { anchor.click(); await nextPaint(); }
                }
            }
        } finally {
            const originalMode = original && findMode(original);
            if (originalMode && originalMode.getAttribute("aria-checked") !== "true" && !compact(editor()?.textContent)) originalMode.click();
            if (anchor.isConnected && modelMenu()) anchor.click();
        }
        return catalog;
    }


    if (action === "settings") {
        const matches = matchedRows().filter(({ row }) => !previous.length || resultKeys(row).some(key => !previous.includes(key)));
        if (matches.length !== 1) return {};
        const metadata = matches[0].info.querySelector(".metadata-row:last-child");
        if (!metadata) return {};
        const [model, ...details] = [...metadata.querySelectorAll(':scope > span:not([aria-hidden="true"])')]
            .map(element => compact(element.textContent)).filter(Boolean);
        if (!model || !details.length || model.length > 100) return {};
        const description = details.join(" ");
        const ratio = description.match(/\b\d{1,2}:\d{1,2}\b/)?.[0];
        const resolution = description.match(/\b(?:\d{3,4}p|[1-9]\d?(?:\.\d)?k)(?=\s|$|\d{1,2}:)/i)?.[0];
        const duration = description.match(/\b(\d{1,2})\s*(?:秒|s\b|seconds?\b)/i)?.[1];
        const level = description.match(/(?:思考等级|Thinking level)\s*(低|中|高|Low|Medium|High)/i)?.[1];
        const thinking = Object.keys(thinkingLabels).find(key => thinkingLabels[key].test(level || ""));
        return { settings: { model, ratio, resolution: resolution?.toLowerCase(), durationSeconds: duration ? Number(duration) : undefined, thinking } };
    }

    if (action === "health") return Boolean(editor() && trigger() && submit());
    if (!editor() || !submit()) return { outcome: "sign_in" };
    if (action === "prepare") {
        if (compact(editor().textContent)) return { outcome: "controls" };
        return { previous: baseline() };
    }
    if (action === "submit") {
        // Protect existing work: don't replace a draft typed on the bound tab.
        if (request.existingVideo || request.existingMedia || compact(editor().textContent) || !trigger() || !["video", "image"].includes(request.kind)) return { outcome: "controls" };
        const wanted = modelModes[request.kind];
        const radioMatch = (pattern) => radios().find(element => pattern.test(radioLabel(element)));
        if (!radioMatch(wanted)) {
            trigger().click();
            await nextPaint();
        }
        const choose = async (element) => {
            if (!element || element.disabled) return false;
            if (element.getAttribute("aria-checked") !== "true") element.click();
            await nextPaint();
            return radios().some(radio => radio.getAttribute("aria-checked") === "true" && radioLabel(radio) === radioLabel(element));
        };
        if (!await choose(radioMatch(wanted))) return { outcome: "controls" };
        if (request.model) {
            const modelButton = modelMenu();
            if (!modelButton) return { outcome: "controls" };
            if (cleanLabel(modelButton) !== request.model) {
                modelButton.click();
                await nextPaint();
                const option = modelItems().find(item => cleanLabel(item) === request.model);
                if (!option || option.disabled || option.getAttribute("aria-disabled") === "true") return { outcome: "controls" };
                option.click();
                await nextPaint();
                if (!modelMenu() || cleanLabel(modelMenu()) !== request.model) return { outcome: "controls" };
            }
        }
        if (request.ratio) {
            const ratio = radios().find(radio => radioLabel(radio) === request.ratio);
            if (ratio) {
                if (!await choose(ratio)) return { outcome: "controls" };
            } else {
                const aspectButton = () => byLabel(/^(宽高比|Aspect ratio)\s*[:：]/i);
                const aspect = aspectButton();
                if (!aspect) return { outcome: "controls" };
                if (cleanLabel(aspect) !== request.ratio) {
                    aspect.click();
                    await nextPaint();
                    const option = buttons('[role="radio"], [role="menuitem"], [role="menuitemradio"], [role="option"]').find(item => cleanLabel(item) === request.ratio);
                    if (!option || option.disabled) return { outcome: "controls" };
                    option.click();
                    await nextPaint();
                    if (!aspectButton() || cleanLabel(aspectButton()) !== request.ratio) return { outcome: "controls" };
                }
            }
        }
        if (request.resolution) {
            const resolution = request.resolution.toLowerCase();
            const resolutionRadios = radios().filter(radio => /^(?:\d{3,4}p|\d+(?:\.\d+)?k)\b/i.test(radioLabel(radio)));
            const control = resolutionRadios.find(radio => cleanLabel(radio).toLowerCase() === resolution ||
                radioLabel(radio).split(/\s+/)[0].toLowerCase() === resolution);
            const selectedModel = modelMenu();
            // Flow reports 1K for Nano Banana 2 Lite even though its image composer has no resolution selector.
            const fixedSize = request.kind === "image" && resolution === "1k" &&
                selectedModel && cleanLabel(selectedModel) === "🍌 Nano Banana 2 Lite";
            if (control ? !await choose(control) : resolutionRadios.length || !fixedSize) return { outcome: "controls" };
        }
        if (request.thinking && !await choose(radioMatch(thinkingLabels[request.thinking] || /$^/))) return { outcome: "controls" };
        if (request.durationSeconds) {
            const slider = [...document.querySelectorAll('input[type="range"]')].find(input => visible(input) && /^(时长|Duration)$/i.test(label(input)));
            if (!slider || slider.disabled) return { outcome: "controls" };
            const displayedSeconds = () => Number(compact(slider.parentElement?.parentElement?.textContent).match(/(\d{1,2})\s*(?:秒|s\b|seconds?\b)/i)?.[1]);
            if (displayedSeconds() !== request.durationSeconds) {
                const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
                const max = Number(slider.max);
                for (let value = Number(slider.min); value <= max && value <= 60; value++) {
                    setValue.call(slider, value);
                    slider.dispatchEvent(new Event("input", { bubbles: true }));
                    slider.dispatchEvent(new Event("change", { bubbles: true }));
                    await nextPaint();
                    if (displayedSeconds() === request.durationSeconds) break;
                }
                if (displayedSeconds() !== request.durationSeconds) return { outcome: "controls" };
            }
        }
        if (!await choose(radioMatch(/^x1$/i))) return { outcome: "controls" };
        trigger()?.click();
        await nextPaint();
        const input = editor();
        if (!input || compact(input.textContent)) return { outcome: "controls" };
        input.focus();
        // insertText goes through the page editor's normal input events.
        if (!document.execCommand("insertText", false, request.prompt)) return { outcome: "controls" };
        await nextPaint();
        const button = submit();
        if (!button || button.disabled || compact(input.textContent) !== compact(request.prompt)) return { outcome: "controls" };
        const imageBatchCount = request.kind === "image" ? matchedRows().length : 0;
        button.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, view: window }));
        button.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, view: window }));
        button.click();
        if (request.kind === "image") {
            // Flow can ignore a scripted click on its image composer. Wait for an
            // acknowledgement without clicking a second time or overwriting the draft.
            const deadline = Date.now() + 3000;
            while (Date.now() < deadline && compact(editor()?.textContent) === compact(request.prompt)) {
                if (matchedRows().length > imageBatchCount) return { submitted: true };
                await nextPaint();
            }
            if (compact(editor()?.textContent) === compact(request.prompt) && matchedRows().length <= imageBatchCount) {
                return { outcome: "flow_image_unacknowledged" };
            }
        }
        return { submitted: true };
    }
    const tag = request.kind === "image" ? "IMG" : "VIDEO";
    for (const { row } of matchedRows()) {
        for (const media of mediaOf(row)) {
            const identity = keyOf(media);
            if (media.tagName !== tag || !identity || previous.includes(identity)) continue;
            const source = media.currentSrc || media.src || media.querySelector("source")?.src;
            if (source) return { source };
        }
    }
    return {};
}

// Flow players can stream media without exposing a readable source element.
// Run the matched result's download action in the page world to see the Blob handed to
// the official download anchor, even if Flow revokes its URL immediately.
export async function downloadPageMedia(prompt, previous = [], existing = false, kind = 'video', provider = 'google-flow', trackPath) {
    const clean = text => String(text || '').replace(/\s+/g, ' ').trim();
    const expected = clean(prompt);
    if (!expected) return { outcome: 'existing_missing' };
    const matches = provider === 'google-flow' ? [...document.querySelectorAll('flow-batch-info')].flatMap(info => {
        const promptElement = info.querySelector('flow-expandable-prompt');
        if (clean((promptElement?.querySelector('.prompt-text') || promptElement)?.textContent) !== expected) return [];
        const tile = kind === 'image' ? 'flow-image-tile' : 'flow-video-tile';
        return [...(info.parentElement?.querySelectorAll(`flow-grid-tile-container[aria-label]:has(${tile})`) || [])];
    }).filter(tile => !previous.includes(`${kind}:${tile.getAttribute('aria-label')}`)) : [];
    const geminiResponses = provider === 'gemini-web' ? [...document.querySelectorAll('model-response, [data-message-author-role="assistant"]')] : [];
    const queries = provider === 'gemini-web' ? [...document.querySelectorAll('user-query, [data-message-author-role="user"]')] : [];
    const queryText = query => clean(query && ([...query.querySelectorAll('.query-text-line')].map(line => line.textContent).join(' ') || query.textContent));
    const pairedQueries = existing ? queries.filter(query => queryText(query) === expected) : queries.slice(-1).filter(query => queryText(query) === expected);
    const query = pairedQueries.length === 1 ? pairedQueries[0] : null;
    const scopedResponse = query?.closest('.conversation-container')?.querySelector('model-response');
    const response = query && geminiResponses.length > previous.length && (scopedResponse || (query === queries.at(-1) && geminiResponses.at(-1)));
    if (response) matches.push(response);
    const music = provider === 'flow-music' && kind === 'audio';
    if (music && /^\/song\/[0-9a-f-]{36}$/i.test(trackPath || '')) {
        const track = [...document.querySelectorAll('main a[href^="/song/"]')].find(link => link.getAttribute('href') === trackPath);
        const card = track?.closest('[role="button"][aria-label^="Open details for "]');
        if (card) matches.push(card);
    }
    if (matches.length !== 1) return existing ? { outcome: 'existing_missing' } : {};
    const buttons = [...matches[0].querySelectorAll('button[aria-label]')];
    const more = buttons.find(button => (music ? /^More options for /i : /^(更多选项|More options)$/i).test(button.getAttribute('aria-label') || ''));
    const direct = provider === 'gemini-web' && buttons.find(button => /下载.*(?:图片|视频)|(?:Download|Save).*(?:image|video)|下载原图/i.test(button.getAttribute('aria-label') || ''));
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
    if (!direct && (!more || menuItems().length)) return { outcome: 'download_controls' };
    let download = direct;
    if (!direct) {
        matches[0].scrollIntoView({ block: 'nearest', inline: 'nearest' });
        for (const type of ['pointerenter', 'mouseenter', 'mouseover']) {
            matches[0].dispatchEvent(new MouseEvent(type, { bubbles: type === 'mouseover', view: window }));
        }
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
        const href = anchor.href;
        const blob = urls.get(href);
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
        download.click();
        if (!direct) {
            const format = music ? /^MP3$/i : /(?:原始尺寸|原始大小|Original size|Original resolution|^Original$|^PNG$)/i;
            const original = await Promise.race([received.then(() => null), waitForItem(format)]);
            if (music && !original) return { outcome: 'download_controls' };
            original?.click();
        }
        const blob = await Promise.race([received, new Promise(resolve => { timer = setTimeout(resolve, 18000); })]);
        if (!blob || !blob.size || blob.size > limit) return { outcome: 'media' };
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
    const attachmentImages = () => visible('img.gem-attachment-style-img');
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

    if (action === "health") return Boolean(editor);
    // A submitted Gemini turn can replace the composer while the conversation loads.
    if (!editor && action !== "observe") return { outcome: "sign_in" };
    if (action === "catalog") {
        if (tools()?.getAttribute("aria-expanded") === "true" ||
            modelPicker()?.getAttribute("aria-expanded") === "true") return {};
        const result = {};
        const toolMenu = tools();
        if (toolMenu) {
            toolMenu.click();
            await paint();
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
            await paint();
            const rows = textOptions();
            result.models = rows.map(row => row.id);
            result.modelNames = Object.fromEntries(rows.map(row => [row.id, row.label]));
            closeMenu(picker);
            await paint();
            if (picker.getAttribute("aria-expanded") === "true") picker.click();
        }
        return result;
    }
    if (action === "prepare") return editor.textContent.trim() ? { outcome: "controls" } : { previous: (mediaMode ? turns() : responses()).map(() => ''), previousQueries: userQueries().length };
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
            await paint();
            const control = availableTool(request.kind);
            if (!control) return { outcome: 'controls' };
            if (control.getAttribute('aria-checked') !== 'true') control.click();
            else closeMenu(trigger);
            await paint();
        } else if (!flowTemplate) {
            const activeTool = visible('button[aria-label]').find(button =>
                /^(取消选择[“"']?(?:图片|视频|音乐)|Deselect\s+(?:Images?|Videos?|Music))/i.test(button.getAttribute("aria-label")));
            activeTool?.click();
            if (request.model && request.model !== "web-default") {
                const picker = modelPicker();
                if (!picker) return { outcome: "controls" };
                if (picker.getAttribute("aria-expanded") !== "true") picker.click();
                await paint();
                const selected = textOptions().find(row => row.id === request.model);
                if (!selected) { closeMenu(picker); return { outcome: "controls" }; }
                if (selected.item.getAttribute("aria-checked") !== "true") selected.item.click();
                else closeMenu(picker);
                await paint();
                const appliedPicker = modelPicker();
                if (!appliedPicker) return { outcome: "controls" };
                if (appliedPicker.getAttribute("aria-expanded") !== "true") appliedPicker.click();
                await paint();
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
        const button = sendButton();
        if (!button || button.disabled || (flowTemplate
            ? !flowChip() || tokens(liveEditor.innerText) !== tokens(submittedPrompt)
            : clean(liveEditor.innerText) !== clean(submittedPrompt))) return { outcome: "controls" };
        const sentQueryCount = userQueries().length;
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
    const matched = (request.existingMedia ? queries : queries.slice(-1)).filter(matchesPrompt);
    if (matched.length !== 1) return request.existingMedia ? { outcome: 'existing_missing' } : {};
    const query = matched[0];
    const scopedResponse = query.closest('.conversation-container')?.querySelector('model-response');
    if (mediaMode) {
        const candidates = turns();
        if ((!request.existingMedia && busy) || candidates.length <= previous.length) return {};
        const output = scopedResponse || (query === queries.at(-1) ? candidates.at(-1) : null);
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
    const next = request.existingMedia && scopedResponse
        ? scopedResponse.querySelector('.markdown')?.innerText.trim()
        : query === queries.at(-1) ? (scopedResponse?.querySelector('.markdown') ||
            (replies.length > previous.length ? replies.at(-1) : undefined))?.innerText.trim() : '';
    return next && !busy ? { text: next } : {};
}

export async function flowMusicPage(action, request, previous = []) {
    const clean = text => String(text || '').replace(/\s+/g, ' ').trim();
    const controls = selector => [...document.querySelectorAll(selector)].filter(element => element.getClientRects().length);
    const editor = controls('textarea[aria-label="Chat message"]').at(0);
    const findButton = pattern => controls('button, a').find(button => pattern.test(button.getAttribute('aria-label') || clean(button.textContent)));
    const loggedIn = Boolean(editor && findButton(/^New session$/i) && !findButton(/^Log in$/i));
    const musicModelMenu = () => findButton(/^Chat settings$/i);
    const musicOptions = () => controls('[role="menuitem"]').flatMap(item => {
        if (item.getAttribute("aria-disabled") === "true" || item.hasAttribute("data-disabled")) return [];
        const name = item.innerText.split("\n")[0].trim();
        return /^Lyria\s/i.test(name) ? [{ item, name }] : [];
    });
    const close = element => element?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    const paint = () => new Promise(resolve => setTimeout(resolve, 160));
    const openInstrument = async () => {
        const trigger = musicModelMenu();
        if (!trigger) return {};
        if (trigger.getAttribute("aria-expanded") !== "true") {
            trigger.dispatchEvent(new PointerEvent("pointerdown", {
                bubbles: true, cancelable: true, button: 0, pointerType: "mouse", isPrimary: true,
            }));
            await paint();
            if (trigger.getAttribute("aria-expanded") !== "true") trigger.click();
        }
        await paint();
        const instrument = controls('[role="menuitem"]').find(item => /^Instrument(?:\s|$)/i.test(item.innerText));
        if (!instrument) return { trigger };
        if (instrument.getAttribute("aria-expanded") !== "true") instrument.click();
        await paint();
        if (!musicOptions().length) {
            instrument.focus();
            instrument.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", code: "ArrowRight", bubbles: true, cancelable: true }));
            await paint();
        }
        return { trigger, instrument };
    };

    const outputs = () => [...document.querySelectorAll('main audio, main a[download]')].flatMap(media => {
        const src = media.currentSrc || media.src || media.querySelector('source')?.src || media.href;
        if (!src || (media.tagName === 'A' && !/\.(?:mp3|wav|m4a|ogg|flac)$/i.test(media.download || ''))) return [];
        return [src];
    });
    if (action === 'health') return loggedIn;
    if (!loggedIn) return { outcome: 'sign_in' };
    if (action === "catalog") {
        if (musicModelMenu()?.getAttribute("aria-expanded") === "true") return {};
        const { trigger, instrument } = await openInstrument();
        const audioModels = musicOptions().map(option => option.name);
        const current = instrument?.innerText.split("\n").map(line => line.trim()).find(line => /^Lyria\s/i.test(line));
        if (current && !audioModels.includes(current)) audioModels.unshift(current);
        close(instrument);
        close(trigger);
        return { audioModels };
    }
    const trackPaths = root => [...new Set([...root.querySelectorAll('a[href^="/song/"]')].flatMap(link => {
        const href = link.getAttribute('href');
        return /^\/song\/[0-9a-f-]{36}$/i.test(href) ? [href] : [];
    }))];
    if (action === 'prepare') return editor.value.trim() ? { outcome: 'controls' } : { previous: [...outputs(), ...trackPaths(document)] };
    if (action === 'submit') {
        if (request.existingMedia || request.kind !== 'audio' || editor.value.trim()) return { outcome: 'controls' };
        if (request.model) {
            const { instrument, trigger } = await openInstrument();
            const option = musicOptions().find(item => item.name === request.model);
            if (!option) { close(instrument); close(trigger); return { outcome: 'controls' }; }
            option.item.click();
            await paint();
            // Verify the selected instrument before sending the prompt.
            if (trigger?.getAttribute("aria-expanded") !== "true") trigger?.click();
            await paint();
            const current = controls('[role="menuitem"]').find(item => /^Instrument(?:\s|$)/i.test(item.innerText));
            const applied = current?.innerText.split("\n").some(line => line.trim() === request.model);
            close(current);
            close(trigger);
            if (!applied) return { outcome: 'controls' };
        }
        editor.focus();
        const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
        setValue?.call(editor, request.prompt);
        editor.dispatchEvent(new InputEvent('input', { bubbles: true, data: request.prompt, inputType: 'insertText' }));
        await new Promise(resolve => setTimeout(resolve, 250));
        const send = findButton(/^Send message$/i);
        if (!send || send.disabled || clean(editor.value) !== clean(request.prompt)) return { outcome: 'controls' };
        send.click();
        return { submitted: true };
    }
    const main = document.querySelector('main');
    if (!main || !clean(main.innerText).includes(clean(request.prompt))) return {};
    const parts = [...main.querySelectorAll('[data-mono-thread] > .chat-history-part')];
    const input = parts.filter(part => clean(part.querySelector('[data-user-bubble]')?.textContent) === clean(request.prompt));
    if (request.existingMedia && input.length !== 1) return { outcome: 'existing_missing' };
    const matchedPart = input.at(-1);
    if (matchedPart) {
        const possible = new Set();
        for (let part = matchedPart.nextElementSibling; part && !part.classList.contains('user-part'); part = part.nextElementSibling) {
            if (part.classList.contains('producer-part')) {
                for (const path of trackPaths(part)) if (!previous.includes(path)) possible.add(path);
            }
        }
        if (possible.size === 1) return { trackPath: [...possible][0] };
        if (request.existingMedia && possible.size > 1) return { outcome: 'existing_missing' };
    }
    const source = outputs().find(src => !previous.includes(src));
    return source ? { source } : {};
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
