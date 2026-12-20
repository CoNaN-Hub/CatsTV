// Runs in the isolated world of the selected Flow project. It uses the same
// visible composer, settings, and result elements that a person uses.
export async function flowPage(action, request, previous = []) {
    if (request.expectedURL && request.expectedURL !== location.href) return { outcome: 'controls' };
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
    const resultKeys = (row, beforeSubmit = false) => [
        ...mediaOf(row).map(keyOf),
        ...[...row.querySelectorAll('flow-grid-tile-container[aria-label]')].flatMap(tile => {
            const kind = tile.querySelector('flow-video-tile') ? 'video' : tile.querySelector('flow-image-tile') ? 'image' : '';
            // Two finished pictures may share the same auto-generated title.
            // Their distinct media IDs are already included above.
            if (beforeSubmit && kind === 'image' && tile.querySelector('flow-image-tile img[data-media-id]:not([data-media-id=""])')) return [];
            return kind ? [`${kind}:${tile.getAttribute('aria-label')}`] : [];
        }),
    ].filter(Boolean);
    const baseline = () => [...new Set(rows().flatMap(({ row }) => resultKeys(row, true)))];
    const nextPaint = () => new Promise(resolve => setTimeout(resolve, 120));
    const compact = (text) => String(text || "").replace(/\s+/g, " ").trim();
    // Flow's editor and result preview may put each line in its own <p>.
    // textContent alone joins adjacent paragraphs without their separators.
    const expectedPrompt = compact(request.prompt);
    const samePrompt = element => Boolean(element && expectedPrompt) &&
        compact(element.innerText || element.textContent) === expectedPrompt;
    const matchedRows = () => rows().filter(({ info, row }) => {
        if (request.flowTile && !resultKeys(row).includes(request.kind + ':' + request.flowTile)) return false;
        if (request.mediaId && !resultKeys(row).includes(request.mediaId) &&
            ![...row.querySelectorAll('[data-media-id]')].some(e => e.getAttribute('data-media-id') === request.mediaId)) return false;
        const prompt = info.querySelector("flow-expandable-prompt");
        return samePrompt(prompt?.querySelector(".prompt-text") || prompt);
    });
    const cleanLabel = (element) => {
        const copy = element.cloneNode(true);
        copy.querySelectorAll('[aria-hidden="true"], mat-icon, svg').forEach(icon => icon.replaceWith(" "));
        return compact(copy.textContent);
    };
    // Only inspect the active composer. The project gallery also contains
    // ingredient thumbnails, including the just-uploaded reference itself.
    const composer = () => editor()?.closest("flow-base-prompt-box, .base-prompt-box, form");
    // A display:contents chip has no rect of its own, even when its image,
    // other ingredient or upload indicator is visible in the prompt.
    const ingredients = () => [...(composer()?.querySelectorAll("flow-ingredient-chip") ?? [])].filter(chip =>
        visible(chip) || [...chip.querySelectorAll("*")].some(visible));
    const hasDraft = () => !editor() || !!compact(editor().textContent) || ingredients().length > 0;
    const attachedImage = () => {
        const chips = ingredients();
        if (chips.length !== 1 || chips[0].querySelector('mat-progress-spinner,[role="progressbar"],[aria-busy="true"]')) return;
        const img = chips[0].querySelector("flow-image-ingredient-chip img");
        if (visible(img) && img.complete && img.naturalWidth > 0) return img.currentSrc || img.src;
    };
    const agentSwitch = () => byLabel(/^Flow\s*(?:智能体|Agent)$/i);
    const closeAgent = () => buttons("button").find(b =>
        /^(关闭|Close)$/i.test(label(b)) && b.querySelector("mat-icon")?.textContent.trim() === "right_panel_close");
    const canSwitch = () => agentSwitch()?.getAttribute("aria-pressed") === "true" ||
        (byLabel(/^(智能体设置|Agent settings)$/i) && closeAgent());
    async function prepareComposer() {
        if (hasDraft()) return false;
        if (!trigger() && canSwitch()) {
            if (!agentSwitch()) {
                closeAgent()?.click();
                await nextPaint();
            }
            if (hasDraft() || agentSwitch()?.getAttribute("aria-pressed") !== "true") return false;
            agentSwitch().click();
            await nextPaint();
        }
        return !!trigger() && !!submit() && !hasDraft();
    }

    // The website owns the upload. Submit only after seeing one loaded
    // ingredient in the prompt box, never on the basis of a gallery thumbnail.
    async function attachReference(reference) {
        const box = composer();
        if (!box || hasDraft() || request.kind !== "image" || !reference?.data ||
            !/^image\/(png|jpeg|webp)$/.test(reference.mime)) return;
        const file = new File([Uint8Array.from(atob(reference.data), ch => ch.charCodeAt(0))],
            reference.name, { type: reference.mime });
        const transfer = new DataTransfer();
        transfer.items.add(file);
        const inputs = [...box.querySelectorAll('input[type="file"]')].filter(input =>
            !input.disabled && input.accept.split(",").some(value => ["image/*", reference.mime].includes(value.trim())));
        if (inputs.length > 1) return;
        if (inputs.length === 1) {
            inputs[0].files = transfer.files;
            inputs[0].dispatchEvent(new Event("change", { bubbles: true, composed: true }));
        } else {
            // The current Flow composer offers a paste target. This event
            // carries only the reference file and never reads the clipboard.
            const input = editor();
            input.focus();
            const accepted = !input.dispatchEvent(new ClipboardEvent("paste",
                { clipboardData: transfer, bubbles: true, composed: true, cancelable: true }));
            // A site can start the upload asynchronously without cancelling paste.
            if (!accepted) {
                for (let i = 0; i < 12 && !ingredients().length; i++) await nextPaint();
                if (!ingredients().length) return;
            }
        }
        // Large layer references may spend tens of seconds in Flow's upload queue.
        // Wait for this single upload only. Never paste again on a slow connection.
        const deadline = Date.now() + 60000;
        while (Date.now() < deadline) {
            if (composer() !== box || compact(editor().textContent) || ingredients().length > 1 ||
                (request.expectedURL && request.expectedURL !== location.href)) return;
            const source = attachedImage();
            if (source) return source;
            await nextPaint();
        }
    }
    const thinkingLabels = { low: /^(低|Low)$/i, medium: /^(中|Medium)$/i, high: /^(高|High)$/i };
    const modelMenu = () => byLabel(/^(选择模型系列|(?:Choose|Select) model family)$/i);
    const modelItems = () => buttons('[role="menuitem"], [role="menuitemradio"], [role="option"]');
    const radios = () => buttons('button[role="radio"]');
    const radioLabel = (element) => {
        const named = element.getAttribute("aria-label") || element.querySelector(".toggle-text")?.textContent;
        return named ? compact(named) : cleanLabel(element);
    };
    const modelModes = { image: /^(图片|Image)$/i, video: /^(视频|Video)$/i };
    const findMode = kind => radios().find(element => modelModes[kind]?.test(radioLabel(element)));
    if (action === "catalog") {
        if (request.prepare && !trigger() && !await prepareComposer()) return {};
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
                    if (hasDraft()) continue;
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
            if (originalMode && originalMode.getAttribute("aria-checked") !== "true" && !hasDraft()) originalMode.click();
            if (anchor.isConnected && modelMenu()) anchor.click();
        }
        return catalog;
    }


    if (action === 'identity') {
        // A Flow image slot changes its title and acquires a media id as the
        // render finishes. Never commit a receipt for the placeholder.
        const image = request.kind === 'image';
        let loading = false;
        const options = matchedRows().flatMap(({ row }) => {
            const tileKind = request.kind === 'video' ? 'flow-video-tile' : 'flow-image-tile';
            const tiles = [...row.querySelectorAll('flow-grid-tile-container[aria-label]')].filter(tile => tile.querySelector(tileKind));
            const candidates = tiles.length ? tiles : mediaOf(row).filter(e => !e.closest('flow-batch-info,flow-ingredient-chip') &&
                e.tagName === (request.kind === 'video' ? 'VIDEO' : 'IMG'));
            return candidates.flatMap(element => {
                const flowTile = element.getAttribute('aria-label') || '';
                const media = image
                    ? (element.matches('img[data-media-id]') ? element : element.querySelector('flow-image-tile img[data-media-id]'))
                    : (element.matches('[data-media-id]') ? element : element.querySelector('[data-media-id]'));
                const mediaId = media?.getAttribute('data-media-id') || '';
                if ((!flowTile && !mediaId) || (flowTile && previous.includes(request.kind + ':' + flowTile)) ||
                    (mediaId && previous.includes(mediaId)) || (request.flowTile && request.flowTile !== flowTile) ||
                    (request.mediaId && request.mediaId !== mediaId)) return [];
                if (image && (!mediaId.trim() || !media.complete || !media.naturalWidth || !media.naturalHeight ||
                    media.closest('flow-batch-info,flow-ingredient-chip'))) {
                    loading = true;
                    return [];
                }
                return [{ flowTile, mediaId }];
            });
        });
        const digest = async item => {
            const data = new TextEncoder().encode(JSON.stringify(item));
            const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
            return Array.from(hash, b => b.toString(16).padStart(2, '0')).join('');
        };
        const identified = await Promise.all(options.map(async item => {
            const stable = image ? { flowTile: '', mediaId: item.mediaId } : item;
            let resultId = await digest(stable);
            // Older receipts included the title. Only accept their exact pair.
            if (image && request.expectedFlow && resultId !== request.expectedFlow) resultId = await digest(item);
            return { ...stable, resultId };
        }));
        const targets = identified.filter(item => !request.expectedFlow || item.resultId === request.expectedFlow);
        if (loading && (!request.expectedFlow || !targets.length)) return { loading: true };
        return targets.length === 1 ? { matched: true, ...targets[0] } : {};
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

    if (action === "health") {
        if (request.project && buttons('[role="alert"],[role="dialog"]').some(e =>
            /project (?:not found|was deleted|does not exist)|找不到(?:此|该)项目|项目已删除/i.test(e.innerText))) return 'expired';
        return Boolean(editor() && submit() && (trigger() || canSwitch()));
    }
    if (!editor() || !submit()) return { outcome: "sign_in" };
    // An older unfinished result for the same prompt can gain both its
    // title and ID after the baseline was captured. Do not claim it.
    if (request.kind === "image" && (action === "prepare" || action === "submit") &&
        matchedRows().some(({ row }) => !mediaOf(row).some(media => media.tagName === 'IMG' &&
            media.getAttribute('data-media-id')?.trim() && !media.closest('flow-batch-info,flow-ingredient-chip')))) {
        return { outcome: "controls" };
    }
    if (action === "prepare") {
        if (!await prepareComposer()) return { outcome: "controls" };
        return { previous: baseline() };
    }
    if (action === "submit") {
        // Protect existing work: don't replace a draft typed on the bound tab.
        if (request.existingVideo || request.existingMedia || hasDraft() || !trigger() || !["video", "image"].includes(request.kind)) return { outcome: "controls" };
        if ((request.referenceResourceId && !request.reference) || (request.reference && request.kind !== "image")) {
            return { outcome: "reference_upload" };
        }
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
                    const option = buttons('[role="radio"], [role="menuitem"], [role="menuitemradio"], [role="option"]').find(item => cleanLabel(item).match(/^\d{1,2}:\d{1,2}/)?.[0] === request.ratio);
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
        const reference = request.reference ? await attachReference(request.reference) : undefined;
        if (request.reference && !reference) return { outcome: "reference_upload" };
        const input = editor();
        if (!input || compact(input.textContent) || !reference && ingredients().length) return { outcome: "controls" };
        input.focus();
        // insertText goes through the page editor's normal input events.
        if (!document.execCommand("insertText", false, request.prompt)) return { outcome: "controls" };
        await nextPaint();
        if (reference ? attachedImage() !== reference : ingredients().length) return { outcome: "reference_upload" };
        const button = submit();
        if (!button || button.disabled || !samePrompt(input)) return { outcome: "controls" };
        const imageBatchCount = request.kind === "image" ? matchedRows().length : 0;
        if (request.expectedURL && request.expectedURL !== location.href) return { outcome: 'controls' };
        // The reference-enabled ProseMirror composer requires confirmation
        // on the site. Never pair an uncertain scripted send with a second click.
        if (reference && input.classList.contains("ProseMirror")) {
            const notice = document.createElement("div");
            notice.setAttribute("role", "status");
            notice.textContent = "Cat’s TV 已填好参考图和提示词，请核对后在 Flow 点一次「开始生成」。";
            notice.style.cssText = "position:fixed;top:68px;left:50%;transform:translateX(-50%);z-index:2147483646;background:#222;color:white;padding:10px 16px;border-radius:10px;font:14px/1.5 sans-serif;pointer-events:none";
            document.body.append(notice);
            try {
                const until = Date.now() + 75000;
                while (Date.now() < until && (!request.expectedURL || location.href === request.expectedURL)) {
                    if (matchedRows().length > imageBatchCount || (editor() && !compact(editor().textContent))) return { submitted: true };
                    if (!samePrompt(editor()) || attachedImage() !== reference) break;
                    await nextPaint();
                }
                return { outcome: "flow_image_unacknowledged" };
            } finally { notice.remove(); }
        }
        button.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, view: window }));
        button.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, view: window }));
        button.click();
        if (request.kind === "image") {
            const deadline = Date.now() + 3000;
            while (Date.now() < deadline && samePrompt(editor())) {
                if (matchedRows().length > imageBatchCount) return { submitted: true };
                await nextPaint();
            }
            if (samePrompt(editor()) && matchedRows().length <= imageBatchCount) return { outcome: "flow_image_unacknowledged" };
        }
        return { submitted: true };
    }
    const tag = request.kind === "image" ? "IMG" : "VIDEO";
    for (const { row } of matchedRows()) {
        for (const media of mediaOf(row)) {
            const identity = keyOf(media);
            if (media.closest("flow-ingredient-chip,flow-batch-info") || media.tagName !== tag || !identity || previous.includes(identity)) continue;
            if (request.mediaId && identity !== request.mediaId) continue;
            if (request.flowTile && media.closest('flow-grid-tile-container')?.getAttribute('aria-label') !== request.flowTile) continue;
            const source = media.currentSrc || media.src || media.querySelector("source")?.src;
            if (source) return { source };
        }
    }
    return {};
}
