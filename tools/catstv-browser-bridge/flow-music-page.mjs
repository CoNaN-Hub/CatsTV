// Injected with chrome.scripting.executeScript. This function must be self-contained.
export async function flowMusicPage(action, request = {}, previous = []) {
    const url = location.href;
    if (request.expectedURL && url !== request.expectedURL) return action === 'health' ? false : { outcome: 'controls' };
    const clean = text => String(text || '').replace(/\s+/g, ' ').trim();
    const visible = (selector, root = document) => [...root.querySelectorAll(selector)].filter(element => element.getClientRects().length);
    const enabled = element => element && !element.disabled && element.getAttribute('aria-disabled') !== 'true' && !element.hasAttribute('data-disabled');
    const label = button => clean(button.getAttribute('aria-label') || button.textContent);
    const findButton = (pattern, root) => visible('button, a, [role="button"]', root).find(button => pattern.test(label(button)));
    const editor = () => {
        const matches = visible('textarea[aria-label="Chat message"]');
        return matches.length === 1 ? matches[0] : null;
    };
    const producer = findButton(/^Producer settings$/i);
    const newSession = findButton(/^New session$/i);
    const legacy = Boolean(newSession && !producer);
    const side = !producer && /^\/session(?:\/[\w-]+)?\/?$/.test(location.pathname) && location.search === '?side=1';
    const blank = side && /^\/session\/?$/.test(location.pathname);
    const parts = () => [...document.querySelectorAll('main .chat-history-part')];
    const input = element => element.matches('.user-part, [data-quote-role="user" i]') || element.querySelector('[data-user-bubble]');
    const queries = () => parts().filter(input);
    const ready = () => !side || (blank ? !queries().length : queries().length > 0);
    const signedOut = Boolean(findButton(/^(Log in|Sign in)$/i));
    const loggedIn = Boolean(editor() && (producer || legacy || side) && !signedOut);
    // The producer shell is visible before the initial / → /session/<id>
    // redirect finishes. Do not save or operate on that transient URL.
    if (action === 'health') return loggedIn && (!request.side || side) && ready() &&
        !(request.opening && producer && !/^\/session\/[\w-]+\/?$/.test(location.pathname));
    if (action === 'create') {
        if (location.origin !== 'https://www.flowmusic.app' || request.existingMedia || !legacy) return 'unsupported';
        if (!enabled(newSession)) return 'waiting';
        newSession.click();
        return 'created';
    }
    // The composer can temporarily disappear while a song is being prepared.
    const readingTurn = side && !signedOut && (action === 'identity' || action === 'observe');
    if (!loggedIn && !readingTurn) return { outcome: 'sign_in' };
    const wait = async (read, timeout = 1600) => {
        const deadline = Date.now() + timeout;
        for (;;) {
            const value = read();
            if (value || Date.now() >= deadline) return value;
            await new Promise(resolve => setTimeout(resolve, 80));
        }
    };
    const key = (target, key) => target?.dispatchEvent(new KeyboardEvent('keydown', { key, code: key, bubbles: true, cancelable: true }));
    const pointer = (target, type = 'pointerdown') => target.dispatchEvent(new PointerEvent(type, {
        bubbles: true, cancelable: true, button: 0, pointerType: 'mouse', isPrimary: true,
    }));
    const openMenu = async (trigger, opened) => {
        pointer(trigger);
        await new Promise(resolve => setTimeout(resolve, 160));
        if (!opened() && trigger.getAttribute('aria-expanded') !== 'true') trigger.click();
        return wait(opened);
    };
    const modelNames = items => items.filter(enabled).flatMap(item => {
        const name = clean((item.getAttribute('aria-label') || item.innerText).split('\n')[0]);
        return /^Lyria\s/i.test(name) ? [{ item, name }] : [];
    });
    const catalog = (options, current) => {
        const audioModels = options.map(option => option.name);
        if (current && !audioModels.includes(current)) audioModels.unshift(current);
        return { audioModels };
    };

    async function producerModel(model) {
        // Radix mounts the listbox in a portal. Its id can contain colons, and
        // the old list can remain in the document during the exit animation.
        const active = node => node.getAttribute('data-state') !== 'closed' && !node.hidden;
        const dialogs = () => visible('dialog[open], [role="dialog"]').filter(active);
        const combo = () => {
            const fields = visible('[role="combobox"][aria-label^="Music model" i]');
            return fields.length === 1 ? fields[0] : null;
        };
        if (dialogs().length || combo() || !enabled(producer)) return {};
        producer.click();
        const field = await wait(combo, 2800);
        const dialog = field?.closest('dialog, [role="dialog"]') ||
            dialogs().find(item => /^Producer settings$/i.test(item.getAttribute('aria-label') || ''));
        if (!field) {
            if (dialog) findButton(/^Close$/i, dialog)?.click();
            return {};
        }
        const current = () => {
            const control = combo() || field;
            const name = clean(control.getAttribute('aria-label')?.replace(/^Music model\s*,?\s*/i, '') || control.innerText);
            return /^Lyria\s+\d[\w. -]*$/i.test(name) ? name : '';
        };
        const list = () => {
            const id = (combo() || field).getAttribute('aria-controls');
            const linked = id && document.getElementById(id);
            if (linked && linked.matches('[role="listbox"]') && active(linked)) return linked;
            return visible('[role="listbox"]').filter(active).find(element => {
                const title = element.getAttribute('aria-label') || document.getElementById(element.getAttribute('aria-labelledby'))?.textContent;
                return /^Music model$/i.test(clean(title));
            });
        };
        const expanded = () => list() || (combo() || field).getAttribute('aria-expanded') === 'true';
        const choices = () => {
            const menu = list();
            if (!menu) return;
            const options = modelNames(visible('[role="option"]', menu));
            return options.length ? options : undefined;
        };
        const original = current();
        let selected = false;
        try {
            if (model && original === model) selected = true;
            else {
                if (enabled(field)) {
                    field.focus();
                    key(field, 'ArrowDown');
                    if (!await wait(expanded, 300)) key(field, 'Enter');
                    if (!await wait(expanded, 300)) pointer(field);
                    if (!await wait(expanded, 250)) field.click();
                }
                const options = await wait(choices, 2200);
                if (!model) return catalog(options || [], original || current());
                const choice = options?.find(option => option.name === model);
                if (!choice) return {};
                choice.item.focus();
                key(choice.item, 'Enter');
                if (!await wait(() => !expanded() || current() === model, 300) && choice.item.isConnected) {
                    choice.item.click();
                    if (list() && current() !== model && choice.item.isConnected) pointer(choice.item, 'pointerup');
                }
                selected = Boolean(await wait(() => current() === model));
            }
        } finally {
            if (expanded()) {
                key(list() || field, 'Escape');
                await wait(() => !expanded());
            }
            if (dialog && active(dialog)) {
                const close = findButton(selected ? /^Done$/i : /^Close$/i, dialog) || findButton(/^(Close|Done)$/i, dialog);
                if (close) close.click();
                else key(dialog, 'Escape');
            } else if (!dialog) key(field, 'Escape');
            await wait(() => !dialogs().length && !combo());
        }
        return { selected: selected && !dialogs().length && !combo() };
    }

    async function legacyModel(model) {
        const trigger = findButton(/^Chat settings$/i);
        if (!enabled(trigger) || trigger.getAttribute('aria-expanded') === 'true') return {};
        const instrument = () => visible('[role="menuitem"]').find(item => /^Instrument(?:\s|$)/i.test(item.innerText));
        const current = () => instrument()?.innerText.split('\n').map(clean).find(line => /^Lyria\s/i.test(line));
        const choices = () => modelNames(visible('[role="menuitem"]'));
        const item = await openMenu(trigger, instrument);
        try {
            if (!item) return {};
            if (model && current() === model) return { selected: true };
            if (item.getAttribute('aria-expanded') !== 'true') item.click();
            if (!choices().length) {
                item.focus();
                key(item, 'ArrowRight');
            }
            await wait(() => choices().length);
            if (!model) return catalog(choices(), current());
            const choice = choices().find(option => option.name === model);
            if (!choice) return {};
            choice.item.click();
            await new Promise(resolve => setTimeout(resolve, 160));
            if (!instrument()) await openMenu(trigger, instrument);
            return { selected: current() === model };
        } finally {
            key(instrument() || item, 'Escape');
            key(trigger, 'Escape');
        }
    }

    if (action === 'catalog') return producer ? producerModel() : legacy ? legacyModel() : {};
    const controls = { outcome: 'controls' };
    // Current Flow Music exposes model settings only in the account's main
    // chat. The bridge configures it there but only sends in a side chat.
    if (action === 'configure') {
        if (legacy) return { configured: true, legacy: true };
        if (!producer || request.existingMedia) return controls;
        if (request.model && !(await producerModel(request.model)).selected) return controls;
        return location.href === url ? { configured: true } : controls;
    }
    if (!side && !legacy) return controls;

    const trackPaths = root => [...root.querySelectorAll('a[href^="/song/"]')].map(link => link.getAttribute('href'))
        .filter(path => /^\/song\/[0-9a-f-]{36}$/i.test(path));
    const media = element => {
        if (element.tagName === 'A' && !/\.(?:mp3|wav|m4a|ogg|flac)$/i.test(element.download)) return '';
        return element.currentSrc || element.src || element.querySelector('source')?.src || element.href;
    };
    const outputs = root => [...root.querySelectorAll('audio, a[download]')].map(media).filter(Boolean);
    const identity = source => source.split(/[?#]/)[0];
    const empty = () => {
        const field = editor();
        return enabled(field) && !field.value.trim() && !field.readOnly && location.href === url &&
            ready() && (!side || Boolean(findButton(/^Send message$/i)));
    };
    if (action === 'prepare') {
        if (!empty()) return controls;
        const prior = legacy ? outputs(document).map(identity) : [];
        return { previous: [...new Set([...prior, ...parts().flatMap(trackPaths)])], previousQueries: queries().length };
    }
    const expected = clean(request.prompt);
    if (!expected || request.kind !== 'audio') return controls;
    if (action === 'submit') {
        if (request.existingMedia || !empty()) return controls;
        if (legacy && request.model && !(await legacyModel(request.model)).selected) return controls;
        const unchanged = () => ready() && (!Number.isInteger(request.previousQueries) || queries().length === request.previousQueries);
        if (!empty() || !unchanged()) return controls;
        const field = editor();
        field.focus();
        const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
        setValue?.call(field, request.prompt);
        field.dispatchEvent(new InputEvent('input', { bubbles: true, data: request.prompt, inputType: 'insertText' }));
        const send = await wait(() => {
            const button = findButton(/^Send message$/i);
            return enabled(button) && button;
        });
        if (!send || editor() !== field || clean(field.value) !== expected || location.href !== url || !unchanged()) return controls;
        send.click();
        return { submitted: true };
    }
    const unavailable = request.existingMedia ? { outcome: 'existing_missing' } : {};
    const history = parts();
    const users = history.filter(input);
    const matches = part => clean((part.querySelector('[data-user-bubble]') || part).innerText) === expected;
    const scoped = Number.isInteger(request.previousQueries) ? [users[request.previousQueries]].filter(Boolean).filter(matches) : users.filter(matches);
    if (scoped.length !== 1) {
        // Original flat composer: only accept a newly inserted player immediately
        // following the exact prompt. Never search global players or the library.
        if (legacy && !history.length && !request.existingMedia) {
            const prompts = [...document.querySelectorAll('main > p')].filter(node => clean(node.innerText) === expected);
            const next = prompts.length === 1 && prompts[0].nextElementSibling;
            const source = next && next.matches('audio, a[download]') && media(next);
            if (source && !previous.includes(identity(source))) return action === 'identity' ? { matched: true } : { source };
        }
        return action === 'identity' ? { matched: false } : unavailable;
    }
    if (action === 'identity') return { matched: Number.isInteger(request.previousQueries) && users.length === request.previousQueries + 1 };
    const tracks = new Set();
    const sources = new Set();
    for (const part of history.slice(history.indexOf(scoped[0]) + 1)) {
        if (input(part)) break;
        if (!part.matches('.producer-part, [data-quote-role="producer" i]')) continue;
        for (const path of trackPaths(part)) if (!previous.includes(path)) tracks.add(path);
        if (legacy) for (const source of outputs(part)) if (!previous.includes(identity(source))) sources.add(source);
    }
    if (request.expectedTrack) return tracks.has(request.expectedTrack) ? { trackPath: request.expectedTrack } : unavailable;
    if (tracks.size === 1) return { trackPath: [...tracks][0] };
    if (!tracks.size && sources.size === 1) return { source: [...sources][0] };
    return unavailable;
}
