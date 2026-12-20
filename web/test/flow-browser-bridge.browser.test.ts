import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { chromium } from "playwright";
import { createFlowProject, openCreationTab } from "../../tools/catstv-browser-bridge/creation-tabs.mjs";
import { downloadPageMedia, flowMusicPage, flowPage, geminiPage, readPageMedia } from "../../tools/catstv-browser-bridge/pages.mjs";

test("Flow bridge requests one video and ignores older and unrelated results", async () => {
    const executablePath = [process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].find((path): path is string => Boolean(path && existsSync(path)));
    const browser = await chromium.launch({ headless: true, executablePath });
    const page = await browser.newPage();
    try {
        await page.setContent(`<!doctype html>
            <div role="textbox" aria-label="您希望创作什么？" contenteditable="true" style="min-height:2em"></div>
            <button aria-label="设置触发器">图片 · x2</button><button aria-label="开始生成" disabled>开始生成</button>
            <div id="settings" hidden>
                <button role="radio" aria-checked="true"><span><span><mat-icon aria-hidden="true">image</mat-icon><span class="toggle-text">图片</span></span></span></button>
                <button role="radio" aria-checked="false"><span><span><mat-icon aria-hidden="true">videocam</mat-icon><span class="toggle-text">视频</span></span></span></button>
                <button role="radio" aria-checked="false">x1</button>
                <button role="radio" aria-checked="true">x2</button>
            </div>
            <section><video data-media-id="old" src="https://flow.google.com/old.mp4"></video><flow-batch-info><flow-expandable-prompt>Film a yellow paper boat</flow-expandable-prompt></flow-batch-info></section>
            <script>
                const editor = document.querySelector('[contenteditable]');
                const generate = document.querySelector('button[aria-label="开始生成"]');
                const settings = document.querySelector('#settings');
                const radio = name => [...settings.querySelectorAll('[role=radio]')].find(element => element.textContent.endsWith(name));
                document.querySelector('button[aria-label="设置触发器"]').onclick = () => { settings.hidden = !settings.hidden; };
                for (const item of settings.children) item.onclick = () => item.setAttribute('aria-checked', 'true');
                editor.addEventListener('input', () => { generate.disabled = !editor.textContent.trim(); });
                generate.onclick = () => { document.body.dataset.receipt = [editor.textContent.trim(), radio('视频').getAttribute('aria-checked'), radio('x1').getAttribute('aria-checked')].join('|'); };
            </script>`);
        const request = { kind: "video", prompt: "Film a yellow paper boat" };
        const prepare = await page.evaluate(({ fn, request }) => (new Function(`return (${fn})`)())("prepare", request), { fn: flowPage.toString(), request });
        expect(prepare.previous).toEqual(["old"]);
        const submission = await page.evaluate(({ fn, request }) => (new Function(`return (${fn})`)())("submit", request), { fn: flowPage.toString(), request });
        expect(submission).toEqual({ submitted: true });
        expect(await page.locator("body").getAttribute("data-receipt")).toBe("Film a yellow paper boat|true|true");
        await page.evaluate(() => document.body.insertAdjacentHTML("beforeend", '<section><video data-media-id="unrelated" src="https://flow.google.com/unrelated.mp4"></video><flow-batch-info><flow-expandable-prompt>A different prompt</flow-expandable-prompt></flow-batch-info></section>'));
        const observe = () => page.evaluate(({ fn, request, previous }) => (new Function(`return (${fn})`)())("observe", request, previous), { fn: flowPage.toString(), request, previous: prepare.previous });
        expect(await observe()).toEqual({});
        await page.evaluate(() => document.body.insertAdjacentHTML("beforeend", '<section><video data-media-id="new" src="https://flow.google.com/new.mp4"></video><flow-batch-info><flow-expandable-prompt>Film a yellow paper boat</flow-expandable-prompt></flow-batch-info></section>'));
        expect(await observe()).toEqual({ source: "https://flow.google.com/new.mp4" });
    } finally { await browser.close(); }
}, 15000);

test("Flow recovers the original MP4 from the matched tile without a preview or generation", async () => {
    const executablePath = [process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].find((path): path is string => Boolean(path && existsSync(path)));
    const browser = await chromium.launch({ headless: true, executablePath });
    try {
        const page = await browser.newPage();
        const bytes = [0, 0, 0, 24, 102, 116, 121, 112, 109, 112, 52, 50];
        await page.setContent(`<!doctype html>
            <button id="generate">开始生成</button>
            <div><flow-batch-info><flow-expandable-prompt><span class="prompt-text">Film a paper boat</span></flow-expandable-prompt></flow-batch-info>
                <flow-grid-tile-container aria-label="Paper boat clip"><flow-video-tile>
                    <button aria-label="更多选项" aria-haspopup="menu">⋮</button>
                </flow-video-tile></flow-grid-tile-container>
            </div>
            <script>
                const menu = html => document.body.insertAdjacentHTML('beforeend', html);
                document.querySelector('#generate').onclick = () => { document.body.dataset.generated = 'yes'; };
                document.querySelector('[aria-haspopup="menu"]').onclick = () => {
                    menu('<button role="menuitem" id="download"><mat-icon>download</mat-icon>下载</button>');
                    document.querySelector('#download').onclick = () => {
                        menu('<button role="menuitem" id="original">360p 原始尺寸</button>');
                        document.querySelector('#original').onclick = () => {
                            const blob = new Blob([new Uint8Array(${JSON.stringify(bytes)})], { type: 'video/mp4' });
                            const anchor = document.createElement('a');
                            anchor.href = URL.createObjectURL(blob);
                            anchor.download = 'Paper_boat.mp4';
                            anchor.click();
                            URL.revokeObjectURL(anchor.href);
                        };
                    };
                };
            </script>`);
        const retrieve = (prompt: string, previous: string[], existing: boolean) => page.evaluate(({ fn, prompt, previous, existing }) =>
            new Function(`return (${fn})`)()(prompt, previous, existing), { fn: downloadPageMedia.toString(), prompt, previous, existing });
        expect(await retrieve("A different prompt", [], true)).toEqual({ outcome: "existing_missing" });
        expect(await retrieve("Film a paper boat", ["video:Paper boat clip"], false)).toEqual({});
        expect(await retrieve("Film a paper boat", [], true)).toEqual({ encoded: Buffer.from(bytes).toString("base64") });
        expect(await page.locator("body").getAttribute("data-generated")).toBeNull();
    } finally { await browser.close(); }
}, 25000);

test("Flow reads the original batch settings and reapplies them to the revised prompt", async () => {
    const executablePath = [process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].find((path): path is string => Boolean(path && existsSync(path)));
    const browser = await chromium.launch({ headless: true, executablePath });
    try {
        const page = await browser.newPage();
        await page.setContent(`<!doctype html>
            <div role="textbox" aria-label="您希望创作什么？" contenteditable="true" style="min-height:2em"></div>
            <button aria-label="设置触发器">图片 · x1</button><button aria-label="开始生成" disabled>开始生成</button>
            <div id="settings" hidden>
                <div role="radiogroup"><button role="radio" aria-checked="false">视频</button><button role="radio" aria-checked="true">图片</button></div>
                <div role="radiogroup"><button role="radio" aria-checked="false">16:9</button><button role="radio" aria-checked="true">9:16</button></div>
                <div role="radiogroup"><button role="radio" aria-checked="false">360p</button><button role="radio" aria-checked="true">720p</button></div>
                <div role="radiogroup"><button role="radio" aria-checked="true">x1</button></div>
                <button aria-label="选择模型系列">Veo 3.1 - Lite<mat-icon>arrow_drop_down</mat-icon></button>
                <div id="models" role="menu" hidden><button role="menuitem">Omni 1.2 Flash</button></div>
                <div><span id="seconds">8 秒</span><div><input type="range" aria-label="时长" min="0" max="12" value="5"></div></div>
            </div>
            <section><video data-media-id="old"></video><flow-batch-info>
                <flow-expandable-prompt><span class="prompt-text">A blue paper boat</span></flow-expandable-prompt>
                <div class="metadata"><div class="metadata-row">创建时间：今天</div><div class="metadata-row"><span>Omni 1.2 Flash</span><span aria-hidden="true">•</span><span>360p</span><span aria-hidden="true">•</span><span>3 秒</span><mat-icon aria-hidden="true">crop_16_9</mat-icon><span>16:9</span></div></div>
            </flow-batch-info></section>
            <script>
                const editor = document.querySelector('[contenteditable]');
                const generate = document.querySelector('[aria-label="开始生成"]');
                const settings = document.querySelector('#settings');
                const model = document.querySelector('[aria-label="选择模型系列"]');
                const models = document.querySelector('#models');
                document.querySelector('[aria-label="设置触发器"]').onclick = () => { settings.hidden = !settings.hidden; };
                for (const item of settings.querySelectorAll('[role="radio"]')) item.onclick = () => {
                    for (const radio of item.parentElement.children) radio.setAttribute('aria-checked', String(radio === item));
                };
                model.onclick = () => { models.hidden = !models.hidden; };
                models.firstChild.onclick = () => { model.textContent = models.firstChild.textContent; models.hidden = true; };
                const range = document.querySelector('input[type="range"]');
                range.oninput = () => { document.querySelector('#seconds').textContent = (3 + Number(range.value)) + ' 秒'; };
                editor.oninput = () => { generate.disabled = !editor.textContent.trim(); };
                generate.onclick = () => {
                    const values = [...settings.querySelectorAll('[aria-checked="true"]')].map(e => e.textContent);
                    document.body.dataset.receipt = [editor.textContent.trim(), model.textContent, ...values, document.querySelector('#seconds').textContent].join('|');
                };
            </script>`);
        const run = (action: string, request: object) => page.evaluate(({ fn, action, request }) =>
            new Function(`return (${fn})`)()(action, request), { fn: flowPage.toString(), action, request });
        const read = await run("settings", { kind: "video", prompt: "A blue paper boat" });
        expect(read.settings).toEqual({ model: "Omni 1.2 Flash", ratio: "16:9", resolution: "360p", durationSeconds: 3 });
        expect(await page.locator("body").getAttribute("data-receipt")).toBeNull();
        expect(await run("submit", { ...read.settings, kind: "video", prompt: "A red paper boat" })).toEqual({ submitted: true });
        expect(await page.locator("body").getAttribute("data-receipt")).toBe("A red paper boat|Omni 1.2 Flash|视频|16:9|360p|x1|3 秒");
    } finally { await browser.close(); }
}, 15000);

test("Flow can reuse the fixed Nano Banana 2 Lite image resolution", async () => {
    const executablePath = [process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].find((path): path is string => Boolean(path && existsSync(path)));
    const browser = await chromium.launch({ headless: true, executablePath });
    try {
        const page = await browser.newPage();
        await page.setContent(`<!doctype html>
            <div role="textbox" contenteditable="true" style="min-height:2em"></div>
            <button aria-label="设置触发器" onclick="settings.hidden = !settings.hidden">图片</button>
            <button aria-label="开始生成" onclick="document.body.dataset.sent = 'yes'; document.querySelector('[contenteditable]').textContent = ''">开始生成</button>
            <div id="settings" hidden>
                <button role="radio" aria-checked="true">图片</button>
                <button aria-label="宽高比：16:9">16:9</button>
                <button aria-label="选择模型系列">🍌 Nano Banana 2 Lite</button>
                <button role="radio" aria-checked="true">x1</button>
            </div>`);
        const submit = (resolution: string) => page.evaluate(({ source, resolution }) =>
            new Function(`return (${source})`)()("submit", {
                kind: "image", prompt: "A mint-green ceramic teapot", model: "🍌 Nano Banana 2 Lite", ratio: "16:9", resolution,
            }), { source: flowPage.toString(), resolution });
        expect(await submit("2k")).toEqual({ outcome: "controls" });
        expect(await page.locator("body").getAttribute("data-sent")).toBeNull();
        expect(await submit("1k")).toEqual({ submitted: true });
        expect(await page.locator("body").getAttribute("data-sent")).toBe("yes");
    } finally { await browser.close(); }
}, 15000);

test("Flow reports an unaccepted image submission without clicking again or clearing the draft", async () => {
    const executablePath = [process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].find((path): path is string => Boolean(path && existsSync(path)));
    const browser = await chromium.launch({ headless: true, executablePath });
    try {
        const page = await browser.newPage();
        await page.setContent(`<!doctype html>
            <div role="textbox" contenteditable="true" style="min-height:2em"></div>
            <button aria-label="设置触发器" onclick="settings.hidden = !settings.hidden">图片</button>
            <button aria-label="开始生成">开始生成</button>
            <div id="settings" hidden>
                <button role="radio" aria-checked="true">图片</button>
                <button role="radio" aria-checked="true">x1</button>
            </div>
            <script>
                document.querySelector('[aria-label="开始生成"]').onclick = event => {
                    document.body.dataset.clicks = String(Number(document.body.dataset.clicks || 0) + 1);
                    if (event.isTrusted) document.querySelector('[contenteditable]').textContent = '';
                };
            </script>`);
        const prompt = "A studio image of a tiny origami robin";
        const result = await page.evaluate(({ source, prompt }) =>
            new Function(`return (${source})`)()("submit", { kind: "image", prompt }), { source: flowPage.toString(), prompt });
        expect(result).toEqual({ outcome: "flow_image_unacknowledged" });
        expect(await page.getByRole("textbox").innerText()).toBe(prompt);
        expect(await page.locator("body").getAttribute("data-clicks")).toBe("1");
    } finally { await browser.close(); }
}, 15000);

test("Gemini reuses one project conversation across media and text, and recovery requires its own receipt", async () => {
    const saved = { tabId: 17, url: "https://gemini.google.com/app/previous-conversation" };
    const opened: string[] = [];
    const tabs = {
        get: async (id: number) => {
            if (id === saved.tabId) throw new Error("The tab was closed");
            return { id, url: opened[id - 1] };
        },
        create: async ({ url }: { url: string }) => {
            opened.push(url);
            return { id: opened.length, url };
        },
    };
    const open = (request: object, route?: typeof saved) => openCreationTab(tabs, {
        channel: "gemini-web", task: { request }, route,
        ready: async () => true, createProject: async () => "unsupported",
    });
    expect((await open({ kind: "image" })).binding?.url).toBe("https://gemini.google.com/app");
    expect((await open({ kind: "image" }, saved)).binding?.url).toBe(saved.url);
    expect((await open({ kind: "video" }, saved)).binding?.url).toBe(saved.url);
    expect((await open({ kind: "video", existingMedia: true })).outcome).toBe("existing_missing");
    expect((await open({ kind: "video", existingMedia: true }, saved)).binding?.url).toBe(saved.url);
    expect((await open({ kind: "text" }, saved)).binding?.url).toBe(saved.url);
});

test("Gemini sends the Flow template with the selected image and verifies a Flow project result", async () => {
    const executablePath = [process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].find((path): path is string => Boolean(path && existsSync(path)));
    const browser = await chromium.launch({ headless: true, executablePath });
    try {
        const page = await browser.newPage();
        await page.route("https://lh3.googleusercontent.com/template-output*", route => route.fulfill({
            contentType: "image/gif", body: Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64"),
        }));
        await page.setContent(`<div class="ql-editor" contenteditable="true" style="min-height:2em"></div>
            <button aria-haspopup="menu" aria-label="上传和工具" aria-expanded="false">Tools</button>
            <div id="menu" hidden><input type="file" accept="image/*,video/*"></div>
            <button id="flow" role="menuitem" hidden>Google Flow, linked</button>
            <button aria-label="发送">Send</button>
            <script>
                const root = document.querySelector('body');
                const editor = document.querySelector('[contenteditable]');
                const tools = document.querySelector('[aria-haspopup]');
                const mention = document.getElementById('flow');
                tools.onclick = () => { menu.hidden = !menu.hidden; tools.setAttribute('aria-expanded', String(!menu.hidden)); };
                editor.oninput = () => { mention.hidden = editor.textContent !== '@'; };
                mention.onclick = () => {
                    editor.innerHTML = '<span contenteditable="false" data-at-mention-chip="true" data-mention-tool-name="flow_mcp">Google Flow</span> ';
                    editor.focus();
                    document.getSelection().collapse(editor, editor.childNodes.length);
                    mention.hidden = true;
                };
                document.querySelector('input').onchange = event => {
                    const name = event.target.files[0].name;
                    root.dataset.reference = name;
                    const chip = document.createElement('img');
                    chip.className = 'gem-attachment-style-img';
                    chip.src = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
                    root.append(chip);
                };
                document.querySelector('[aria-label="发送"]').onclick = () => {
                    if (!editor.querySelector('[data-mention-tool-name="flow_mcp"]')) return;
                    root.dataset.prompt = editor.textContent;
                    root.insertAdjacentHTML('beforeend', '<div class="conversation-container"><user-query><p class="query-text-line"></p></user-query><model-response><generated-image><img src="https://lh3.googleusercontent.com/template-output" alt="生成的图片"></generated-image></model-response></div>');
                    root.querySelector('.query-text-line').textContent = root.dataset.prompt;
                };
            </script>`);
        const request = { kind: "image", model: "gemini-flow-shot-explorer", prompt: "A single right-front view",
            reference: { name: "catstv-flow-reference.png", mime: "image/png", data: "AA==" } };
        const run = (action: string) => page.evaluate(({ fn, action, request }) =>
            new Function(`return (${fn})`)()(action, request), { fn: geminiPage.toString(), action, request });
        expect(await run("submit")).toEqual({ submitted: true });
        expect(await page.locator("body").getAttribute("data-reference")).toBe(request.reference.name);
        expect(await page.locator("body").getAttribute("data-prompt")).toMatch(/Google Flow\s+Use the official Shot Explorer template/);
        await page.locator(".ql-editor").evaluate(element => element.remove());
        expect(await run("observe")).toEqual({});
        await page.waitForFunction(() => Boolean(document.querySelector("model-response img")?.naturalWidth));
        await page.locator("model-response").evaluate(e => e.insertAdjacentHTML("beforeend",
            '<a href="https://flow.google.com/project/catstv-test">Open in Google Flow</a>'));
        expect(await run("observe")).toMatchObject({ source: "https://lh3.googleusercontent.com/template-output",
            flowProjectURL: "https://flow.google.com/project/catstv-test" });
        await page.locator("generated-image").evaluate(e => e.insertAdjacentHTML("beforeend",
            '<img src="https://lh3.googleusercontent.com/template-output"><img src="https://lh3.googleusercontent.com/template-output2">'));
        await page.waitForFunction(() => [...document.querySelectorAll("generated-image img")].every(i => (i as HTMLImageElement).naturalWidth));
        expect((await run("observe")).sources).toEqual(["https://lh3.googleusercontent.com/template-output", "https://lh3.googleusercontent.com/template-output2"]);
    } finally { await browser.close(); }
}, 15000);

test("Gemini matches the visible query instead of the duplicated screen-reader title", async () => {
    const executablePath = [process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].find((path): path is string => Boolean(path && existsSync(path)));
    const browser = await chromium.launch({ headless: true, executablePath });
    try {
        const page = await browser.newPage();
        await page.setContent(`<div class="ql-editor" contenteditable="true" style="min-height:2em"></div>
            <user-query><div class="query-text"><h5 style="display:none">你说 Testing the connection.</h5><p class="query-text-line">Testing the connection.</p></div></user-query>
            <model-response><div class="markdown"><p>The connection works.</p></div></model-response>`);
        const reply = await page.evaluate(fn => new Function(`return (${fn})`)()("observe", { kind: "text", prompt: "Testing the connection." }, []), geminiPage.toString());
        expect(reply).toEqual({ text: "The connection works." });
    } finally { await browser.close(); }
}, 15000);

test("Gemini recovers a video from the original conversation turn", async () => {
    const executablePath = [process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].find((path): path is string => Boolean(path && existsSync(path)));
    const browser = await chromium.launch({ headless: true, executablePath });
    try {
        const page = await browser.newPage();
        const original = "https://contribution.usercontent.google.com/download?filename=sailboat.mp4";
        await page.route("https://contribution.usercontent.google.com/**", route => route.abort());
        await page.setContent(`<div class="ql-editor" contenteditable="true" style="min-height:2em"></div>
            <div class="conversation-container"><user-query><p class="query-text-line">Film a yellow sailboat.</p></user-query>
                <model-response><generated-video><video crossorigin="use-credentials" src="${original}"></video></generated-video>
                <button aria-label="下载视频"></button></model-response></div>
            <div class="conversation-container"><user-query><p class="query-text-line">Film a different subject.</p></user-query>
                <model-response><video src="https://contribution.usercontent.google.com/download?filename=other.mp4"></video></model-response></div>`);
        const observe = (existingMedia: boolean) => page.evaluate(({ fn, existingMedia }) =>
            new Function(`return (${fn})`)()("observe", { kind: "video", prompt: "Film a yellow sailboat.", existingMedia }, []),
        { fn: geminiPage.toString(), existingMedia });
        expect(await observe(false)).toEqual({});
        expect(await observe(true)).toEqual({ source: original, download: true });
    } finally { await browser.close(); }
}, 15000);

test("Gemini video fetch uses credentials only for the official download path", async () => {
    const bytes = new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112]);
    const requests: Array<{ url: string; options: RequestInit }> = [];
    const fetchMedia = (url: URL, options: RequestInit) => {
        requests.push({ url: url.href, options });
        return Promise.resolve(new Response(bytes));
    };
    const run = (origin: string) => new Function("location", "fetch", `return (${readPageMedia.toString()})`)(new URL(origin), fetchMedia);
    const source = "https://contribution.usercontent.google.com/download?filename=sailboat.mp4";
    const fromGemini = run("https://gemini.google.com/app");
    expect(await fromGemini(source)).toBe(Buffer.from(bytes).toString("base64"));
    for (const otherPath of ["/other", "/download/", "/download/subpath"]) {
        await expect(fromGemini(new URL(otherPath, source).href)).rejects.toThrow("unsupported media origin");
    }
    await expect(run("https://flow.google.com/")(source)).rejects.toThrow("unsupported media origin");
    expect(requests).toEqual([{ url: source, options: { credentials: "include", redirect: "error" } }]);
});

test("Flow Music submits through the signed-in composer and picks only new audio", async () => {
    const executablePath = [process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].find((path): path is string => Boolean(path && existsSync(path)));
    const browser = await chromium.launch({ headless: true, executablePath });
    try {
        const page = await browser.newPage();
        await page.setContent(`<nav><button>New session</button></nav><main><textarea aria-label="Chat message"></textarea>
            <button aria-label="Send message" disabled>Send</button><audio src="https://www.flowmusic.app/older.mp3"></audio></main>
            <script>
                const input=document.querySelector('textarea'), send=document.querySelector('[aria-label="Send message"]');
                input.oninput=()=>{send.disabled=!input.value.trim();};
                send.onclick=()=>{document.querySelector('main').insertAdjacentHTML('afterbegin','<p>'+input.value+'</p><audio src="https://www.flowmusic.app/new.mp3"></audio>');input.value='';};
            </script>`);
        const run = (action: string, previous: string[] = []) => page.evaluate(({ fn, action, previous }) =>
            new Function(`return (${fn})`)()(action, { kind: "audio", prompt: "A quiet instrumental test" }, previous), { fn: flowMusicPage.toString(), action, previous });
        const { previous } = await run("prepare");
        expect(previous).toEqual(["https://www.flowmusic.app/older.mp3"]);
        expect(await run("submit")).toEqual({ submitted: true });
        expect(await run("observe", previous)).toEqual({ source: "https://www.flowmusic.app/new.mp3" });
    } finally { await browser.close(); }
}, 15000);

test("Flow Music discovers official models through the pointer-triggered settings without sending a message", async () => {
    const executablePath = [process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].find((path): path is string => Boolean(path && existsSync(path)));
    const browser = await chromium.launch({ headless: true, executablePath });
    try {
        const page = await browser.newPage();
        await page.setContent(`<button>New session</button><textarea aria-label="Chat message"></textarea>
            <button aria-label="Chat settings" aria-expanded="false">Settings</button>
            <div role="menu" hidden>
                <div role="menuitem" tabindex="0" aria-expanded="false">Instrument<br>Lyria 3.5</div>
                <div id="instrument-options" hidden>
                    <button role="menuitem">Lyria 3.5<br>Flagship</button>
                    <button role="menuitem">Lyria 3 Pro<br>Legacy</button>
                </div>
            </div>
            <script>
                const trigger = document.querySelector('[aria-label="Chat settings"]');
                const menu = document.querySelector('[role="menu"]');
                const instrument = menu.firstElementChild;
                const submenu = document.querySelector('#instrument-options');
                trigger.onpointerdown = () => { trigger.setAttribute('aria-expanded', 'true'); menu.hidden = false; };
                instrument.onclick = () => { submenu.hidden = false; };
                instrument.onkeydown = event => { if (event.key === 'Escape') submenu.hidden = true; };
                trigger.onkeydown = event => {
                    if (event.key !== 'Escape') return;
                    trigger.setAttribute('aria-expanded', 'false');
                    menu.hidden = true;
                };
            </script>`);
        expect(await page.evaluate(fn => new Function(`return (${fn})`)()("catalog", {}), flowMusicPage.toString()))
            .toEqual({ audioModels: ["Lyria 3.5", "Lyria 3 Pro"] });
        expect(await page.getByRole("button", { name: "Chat settings" }).getAttribute("aria-expanded")).toBe("false");
        expect(await page.getByRole("textbox", { name: "Chat message" }).inputValue()).toBe("");
    } finally { await browser.close(); }
}, 15000);

test("Flow Music finds the original track in the matching turn and returns its MP3", async () => {
    const executablePath = [process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].find((path): path is string => Boolean(path && existsSync(path)));
    const browser = await chromium.launch({ headless: true, executablePath });
    try {
        const page = await browser.newPage();
        const track = "/song/e590a9b0-acd6-4c73-a88c-bec3590dc271";
        const bytes = [73, 68, 51, 4, 0, 0, 0, 0, 0, 0, 255, 251];
        await page.setContent(`<nav><button>New session</button></nav><main><textarea aria-label="Chat message"></textarea>
            <div data-mono-thread>
                <div class="chat-history-part user-part"><p data-user-bubble>Warm marimba chime</p></div>
                <div class="chat-history-part producer-part"><div role="button" aria-label="Open details for Mint Bells">
                    <a href="${track}">Mint Bells</a><button aria-label="More options for Mint Bells" aria-haspopup="menu">⋯</button>
                </div></div>
                <div class="chat-history-part user-part"><p data-user-bubble>Other request</p></div>
                <div class="chat-history-part producer-part"><a href="/song/604d5c1f-318b-478d-ab11-2b5701f4bfc1">Other song</a></div>
            </div></main><script>
                document.querySelector('[aria-haspopup="menu"]').onpointerdown = () => {
                    const menu = document.createElement('div');
                    menu.innerHTML = '<div role="menuitem" id="download">Download</div>';
                    document.body.append(menu);
                    menu.firstChild.onclick = () => {
                        const child = document.createElement('div'); child.role = 'menuitem'; child.textContent = 'MP3'; menu.append(child);
                        child.onclick = () => {
                            const blob = new Blob([new Uint8Array(${JSON.stringify(bytes)})], {type:'audio/mpeg'});
                            const anchor = document.createElement('a'); anchor.download = 'Mint Bells.mp3'; anchor.href = URL.createObjectURL(blob);
                            anchor.click(); URL.revokeObjectURL(anchor.href);
                        };
                    };
                };
            </script>`);
        const result = await page.evaluate(fn => new Function(`return (${fn})`)()("observe", { kind: "audio", prompt: "Warm marimba chime", existingMedia: true }, []), flowMusicPage.toString());
        expect(result).toEqual({ trackPath: track });
        const download = await page.evaluate(({ fn, track }) => new Function(`return (${fn})`)()(
            "Warm marimba chime", [], true, "audio", "flow-music", track,
        ), { fn: downloadPageMedia.toString(), track: result.trackPath });
        expect(download).toEqual({ encoded: Buffer.from(bytes).toString("base64") });
    } finally { await browser.close(); }
}, 15000);

test("Flow discovers both official model menus without creating or changing the original mode", async () => {
    const executablePath = [process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].find((path): path is string => Boolean(path && existsSync(path)));
    const browser = await chromium.launch({ headless: true, executablePath });
    try {
        const page = await browser.newPage();
        await page.setContent(`<!doctype html>
            <div role="textbox" contenteditable="true" aria-label="您希望创作什么？" style="min-height:2em"></div>
            <button aria-label="设置触发器">视频</button><button aria-label="开始生成" disabled></button>
            <div id="settings" hidden>
                <button role="radio" aria-checked="false">图片</button>
                <button role="radio" aria-checked="true">视频</button>
                <button aria-label="选择模型系列" aria-expanded="false">Omni 1.2 Flash</button>
            </div>
            <div id="models" role="menu" hidden></div>
            <script>
                const settings = document.querySelector("#settings"), model = settings.lastElementChild, menu = document.querySelector("#models");
                function toggleMenu() { menu.hidden = !menu.hidden; model.setAttribute("aria-expanded", String(!menu.hidden)); }
                document.querySelector('[aria-label=设置触发器]').onclick = () => { settings.hidden = !settings.hidden; };
                for (const radio of settings.querySelectorAll('[role=radio]')) radio.onclick = () => {
                    for (const item of settings.querySelectorAll('[role=radio]')) item.setAttribute('aria-checked', String(item === radio));
                    model.textContent = radio.textContent === '图片' ? '🍌 Nano Banana 3' : 'Omni 1.2 Flash';
                };
                model.onclick = () => {
                    menu.innerHTML = (model.textContent.includes('Banana') ? ['🍌 Nano Banana 3', '🍌 Nano Banana 2.1'] : ['Omni 1.2 Flash', 'Veo 3.1 - Lite'])
                        .map(name => '<button role="menuitem">'+name+'</button>').join('');
                    toggleMenu();
                };
                model.onkeydown = event => { if (event.key === 'Escape' && !menu.hidden) toggleMenu(); };
                document.querySelector('[aria-label=开始生成]').onclick = () => { document.body.dataset.generated = 'yes'; };
            </script>`);
        const catalog = await page.evaluate(fn => (new Function(`return (${fn})`)())("catalog", {}), flowPage.toString());
        expect(catalog).toEqual({ imageModels: ["🍌 Nano Banana 3", "🍌 Nano Banana 2.1"], videoModels: ["Omni 1.2 Flash", "Veo 3.1 - Lite"] });
        expect(await page.locator('[role=radio]').last().getAttribute('aria-checked')).toBe('true');
        expect(await page.locator('#settings').isVisible()).toBe(false);
        expect(await page.locator('body').getAttribute('data-generated')).toBeNull();
    } finally { await browser.close(); }
}, 15000);

test("Gemini discovers chat models and applies the requested official mode before sending", async () => {
    const executablePath = [process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].find((path): path is string => Boolean(path && existsSync(path)));
    const browser = await chromium.launch({ headless: true, executablePath });
    try {
        const page = await browser.newPage();
        await page.setContent(`<!doctype html>
            <div role="textbox" contenteditable="true" style="min-height:2em"></div>
            <button id="picker" aria-label="打开模式选择器，当前模式为“自动”" aria-expanded="false">模式</button>
            <button id="tools" aria-label="上传和工具" aria-haspopup="menu" aria-expanded="false">工具</button>
            <button id="send" aria-label="发送消息">发送</button>
            <div id="modes" hidden>
                <button role="menuitemradio" aria-checked="true"><span class="label">自动</span><br>根据需求调整回答</button>
                <button role="menuitemradio" aria-checked="false"><span class="label">更深入的分析</span><br>4 Neon</button>
            </div>
            <div id="toolsMenu" hidden><button role="menuitemcheckbox">制作图片</button>
                <button role="menuitemcheckbox" aria-disabled="true">制作视频</button></div>
            <script>
                const picker = document.querySelector("#picker"), modes = document.querySelector("#modes");
                const tools = document.querySelector("#tools"), toolsMenu = document.querySelector("#toolsMenu");
                for (const [trigger, menu] of [[picker, modes], [tools, toolsMenu]]) {
                    const toggle = () => { menu.hidden = !menu.hidden; trigger.setAttribute("aria-expanded", String(!menu.hidden)); };
                    trigger.onclick = toggle;
                    trigger.onkeydown = event => { if (event.key === "Escape" && !menu.hidden) toggle(); };
                }
                for (const mode of modes.children) mode.onclick = () => {
                    for (const row of modes.children) row.setAttribute("aria-checked", String(row === mode));
                    picker.setAttribute("aria-label", "打开模式选择器，当前模式为“" + (mode.textContent.includes("Neon") ? "Neon" : "自动") + "”");
                    picker.click();
                };
                document.querySelector("#send").onclick = () => { document.body.dataset.sent = picker.getAttribute("aria-label"); };
            </script>`);
        const run = (action: string, request: object) => page.evaluate(
            ({ fn, action, request }) => (new Function(`return (${fn})`)())(action, request),
            { fn: geminiPage.toString(), action, request });
        const draft = page.getByRole("textbox");
        await draft.fill("正在编辑的内容");
        expect(await run("catalog", {})).toEqual({
            imageModels: ["Nano Banana 3"], videoModels: [],
            models: ["gemini-web-auto", "gemini-web-4-neon"],
            modelNames: { "gemini-web-auto": "自动", "gemini-web-4-neon": "4 Neon" },
        });
        expect(await draft.innerText()).toBe("正在编辑的内容");
        await draft.fill("");
        expect(await run("submit", { kind: "text", model: "gemini-web-unavailable", prompt: "test" })).toEqual({ outcome: "controls" });
        expect(await page.locator("body").getAttribute("data-sent")).toBeNull();
        expect(await run("submit", { kind: "text", model: "gemini-web-4-neon", prompt: "Read this first.\n\nThen reply with a single word." })).toEqual({ submitted: true });
        expect(await page.locator("body").getAttribute("data-sent")).toContain("Neon");
    } finally { await browser.close(); }
}, 15000);


test("a fresh Flow request opens the dashboard and creates a project without touching the old project or generating", async () => {
    const executablePath = [process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].find((path): path is string => Boolean(path && existsSync(path)));
    const browser = await chromium.launch({ headless: true, executablePath });
    try {
        const page = await browser.newPage();
        const opened: string[] = [];
        const tabId = 7;
        await page.route("https://flow.google.com/**", route => route.fulfill({
            contentType: "text/html; charset=utf-8", body: new URL(route.request().url()).pathname === "/" ?
                `<button id="create"><span aria-hidden="true">add</span>新建项目</button>
                    <script>document.getElementById("create").onclick = () => location.assign("/project/new-catstv");</script>` :
                '<button id="generate">开始生成</button>',
        }));
        const tabs = {
            get: async (id: number) => {
                if (id !== tabId || !opened.length) throw new Error("tab was closed");
                return { id, url: page.url() };
            },
            create: async ({ url, active }: { url: string; active: boolean }) => {
                expect(active).toBe(false);
                opened.push(url);
                await page.goto(url, { waitUntil: "domcontentloaded", timeout: 5000 });
                return { id: tabId, url };
            },
        };
        const hooks = {
            channel: "google-flow", limit: 5000,
            ready: async () => page.getByRole("button", { name: "开始生成" }).isVisible(),
            createProject: async () => {
                const result = await page.evaluate(fn => new Function(`return (${fn})`)()(), createFlowProject.toString());
                expect(result).toBe("created");
                await page.waitForURL("**/project/new-catstv", { waitUntil: "domcontentloaded", timeout: 5000 });
                return result;
            },
        };

        const fresh = await openCreationTab(tabs, { ...hooks, task: { request: {} },
            saved: { tabId: 3, url: "https://flow.google.com/project/historical-project" } });
        expect(opened).toEqual(["https://flow.google.com/"]);
        expect(fresh.binding).toEqual({ tabId, url: "https://flow.google.com/project/new-catstv" });

        const reused = await openCreationTab(tabs, { ...hooks, task: { request: {} }, route: fresh.binding });
        expect(reused.binding).toEqual(fresh.binding);
        expect(opened).toHaveLength(1);

        const retrieve = await openCreationTab(tabs, { ...hooks, task: { request: { existingVideo: true } },
            route: { tabId: 3, url: "https://flow.google.com/project/historical-project" } });
        expect(opened.at(-1)).toBe("https://flow.google.com/project/historical-project");
        expect(retrieve.binding?.url).toBe(opened.at(-1));
    } finally { await browser.close(); }
}, 20_000);

test("Flow 图片任务先切出智能体，验证原图、横幅与单张数量，草稿或缺图时不提交", async () => {
    const executablePath = [process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].find((p): p is string => Boolean(p && existsSync(p)));
    const browser = await chromium.launch({headless:true,executablePath});
    const page = await browser.newPage();
    const ref = {name:"source.png",mime:"image/png",data:"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR3gAAAAASUVORK5CYII="};
    const job = {kind:"image",model:"🍌 Nano Banana 3",prompt:"Make the grass bend slightly\nPreserve the trees",ratio:"16:9",referenceResourceId:"owned",reference:ref};
    const send = (action:string) => page.evaluate(({fn,action,job}) => new Function("return ("+fn+")")()(action,job),{fn:flowPage.toString(),action,job});
    try {
        await page.setContent(`<!doctype html>
        <button id="panel" aria-label="智能体设置"></button>
        <button id="close" aria-label="关闭"><mat-icon>right_panel_close</mat-icon></button>
        <button hidden id="agent" aria-label="Flow 智能体" aria-pressed="true"></button>
        <flow-base-prompt-box>
            <div contenteditable="true" role="textbox" style="min-height:2em">用户草稿</div>
            <button id="settings" aria-label="设置触发器" hidden>图片 · x2</button>
            <button id="submit" aria-label="开始生成">开始生成</button>
        </flow-base-prompt-box>
        <div id="controls" hidden>
            <button role="radio" aria-checked="true">图片</button>
            <button aria-label="选择模型系列">🍌 Nano Banana 3</button>
            <button aria-label="宽高比：3:4" id="aspect">3:4</button>
            <button role="menuitemradio" id="wide" hidden>16:9 宽屏</button>
            <button role="radio" aria-checked="true" id="two">x2</button>
            <button role="radio" aria-checked="false" id="one">x1</button>
        </div>
        <flow-ingredient-chip><flow-image-ingredient-chip><img src="data:image/png;base64,${ref.data}"></flow-image-ingredient-chip></flow-ingredient-chip>
        <script>
            const el = id=>document.getElementById(id);
            const input = document.querySelector("[role=textbox]");
            const box = document.querySelector("flow-base-prompt-box");
            el("close").onclick=()=>{el("close").hidden=el("panel").hidden=true; el("agent").hidden=false;};
            el("agent").onclick=()=>{el("settings").hidden=false; el("agent").hidden=true;};
            el("settings").onclick=()=>{el("controls").hidden=!el("controls").hidden;};
            el("aspect").onclick=()=>{el("wide").hidden=false;};
            el("wide").onclick=()=>{
                el("wide").hidden=true;
                el("aspect").textContent="16:9";
                el("aspect").setAttribute("aria-label","宽高比：16:9");
            };
            el("one").onclick=()=>{el("two").setAttribute("aria-checked","false");el("one").setAttribute("aria-checked","true");};
            input.onpaste=e=>{
                const file=e.clipboardData.files[0];
                if(!file || document.body.dataset.accept!=="yes") return;
                e.preventDefault();
                const chip=document.querySelector("flow-ingredient-chip").cloneNode(true);
                chip.querySelector("img").src=URL.createObjectURL(file);
                const now = Date.now;
                document.body.dataset.uploads=String(Number(document.body.dataset.uploads || 0)+1);
                setTimeout(()=>{Date.now=()=>now()+25000;},40);
                // Simulate a loaded ingredient arriving after 25s without a second upload.
                setTimeout(()=>{box.append(chip);Date.now=now;},180);
            };
            el("submit").onclick=()=>{
                document.body.dataset.receipt = [input.innerText.trim().replace(/\\s+/g," "),box.querySelectorAll("flow-ingredient-chip").length,
                    el("aspect").textContent,el("one").getAttribute("aria-checked")].join("|");
                input.textContent="";
            };
        </script>`);
        expect(await send("prepare")).toEqual({outcome:"controls"});
        expect(await page.getByRole("textbox").innerText()).toBe("用户草稿");
        await page.getByRole("textbox").fill("");
        expect(await send("prepare")).toEqual({previous:[]});
        expect(await send("submit")).toEqual({outcome:"reference_upload"});
        expect(await page.locator("body").getAttribute("data-receipt")).toBeNull();
        // Flow can render the attachment host without a box. Its loaded
        // thumbnail still counts both for upload validation and draft safety.
        await page.addStyleTag({content:"flow-ingredient-chip { display: contents; }"});
        await page.evaluate(() => {
            const box = document.querySelector("flow-base-prompt-box")!;
            const chip = document.querySelector("flow-ingredient-chip")!;
            box.append(chip.cloneNode(true));
        });
        expect(await send("prepare")).toEqual({outcome:"controls"});
        await page.locator("flow-base-prompt-box flow-ingredient-chip").evaluate(chip=>chip.remove());
        await page.evaluate(()=>document.body.dataset.accept="yes");
        expect(await send("submit")).toEqual({submitted:true});
        expect(await page.locator("body").getAttribute("data-uploads")).toBe("1");
        expect(await page.locator("body").getAttribute("data-receipt")).toBe(job.prompt.replace("\n"," ")+"|1|16:9|true");
        expect(await send("submit")).toEqual({outcome:"controls"});
        await page.locator("body").evaluate(body=>body.insertAdjacentHTML("beforeend",
            '<section><flow-batch-info><flow-expandable-prompt><div class="prompt-text"><p>Make the grass bend slightly</p><p>Preserve the trees</p></div></flow-expandable-prompt></flow-batch-info><img data-media-id="multi" src="https://flow.google.com/layers.png"></section>'));
        expect(await send("observe")).toMatchObject({source:"https://flow.google.com/layers.png"});
        await page.locator("flow-base-prompt-box flow-ingredient-chip").evaluate(chip=>chip.remove());
        await page.evaluate(()=>{
            document.querySelector("[contenteditable]")!.classList.add("ProseMirror");
            const submit = document.getElementById("submit")!;
            submit.onclick = event => {
                if (!event.isTrusted) {
                    submit.dataset.attempts = String(Number(submit.dataset.attempts || 0)+1);
                    return;
                }
                document.querySelector("[contenteditable]")!.textContent="";
                document.querySelector("flow-base-prompt-box flow-ingredient-chip")?.remove();
            };
        });
        const pending=send("submit");
        await page.getByRole("status").waitFor({state:"visible",timeout:7000});
        await page.getByRole("button",{name:"开始生成"}).click();
        expect(await pending).toEqual({submitted:true});
        expect(await page.getByRole("status").count()).toBe(0);
        expect(await page.locator("#submit").getAttribute("data-attempts")).toBeNull();
    } finally { await browser.close(); }
},16000);

test("project receipts select the original Gemini turn and Flow result even with identical prompts", async () => {
    const executablePath = [process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].find((path): path is string => Boolean(path && existsSync(path)));
    const browser = await chromium.launch({ headless: true, executablePath });
    try {
        const page = await browser.newPage();
        await page.route("https://gemini.google.com/**", route => route.fulfill({
            contentType: "text/html",
            body: `<div class="ql-editor" contenteditable="true" style="min-height:2em"></div>
                <div class="conversation-container" id="saved-turn"><user-query><img class="gem-attachment-style-img"><p class="query-text-line">Repeat</p></user-query>
                <model-response><div class="markdown">Original</div></model-response></div>
                <div class="conversation-container" id="second-turn"><user-query><p class="query-text-line">Repeat</p></user-query>
                <model-response><div class="markdown">Newer</div></model-response></div>`,
        }));
        await page.goto("https://gemini.google.com/app/test");
        const run = (fn: Function, action: string, request: object, previous: string[] = []) => page.evaluate(
            args => new Function("return (" + args.fn + ")")()(args.action, args.request, args.previous),
            { fn: fn.toString(), action, request, previous });
        const task = { project: true, kind: "text", prompt: "Repeat", previousQueries: 0, turnId: "saved-turn", existingMedia: true };
        expect(await run(geminiPage, "health", task)).toBe(true);
        const opening = { project: true, kind: "text", opening: true, model: "gemini-web-auto" };
        expect(await run(geminiPage, "health", opening)).toBe(false);
        await page.locator("body").evaluate(body => body.insertAdjacentHTML("beforeend",
            '<button aria-label="打开模式选择器，当前模式为“自动”">自动</button>'));
        expect(await run(geminiPage, "health", opening)).toBe(true);
        expect(await run(geminiPage, "prepare", { kind: "text" })).toMatchObject({ previousQueries: 2 });
        expect(await run(geminiPage, "observe", task)).toEqual({ text: "Original" });
        expect(await run(geminiPage, "observe", { ...task, previousQueries: 1 })).toEqual({ outcome: "existing_missing" });
        expect(await run(geminiPage, "submit", { ...task, existingMedia: false, expectedURL: "https://gemini.google.com/app/other" })).toEqual({ outcome: "controls" });
        await page.locator(".conversation-container").evaluateAll(elements => elements.forEach(item => item.remove()));
        expect(await run(geminiPage, "health", task)).toBe(false);

        const preview = await page.evaluate(() => {
            const canvas = document.createElement("canvas");
            canvas.width = 512; canvas.height = 384;
            return canvas.toDataURL();
        });
        const batch = (id: string) => `<section><flow-batch-info><flow-expandable-prompt>Repeat</flow-expandable-prompt></flow-batch-info>
            <flow-grid-tile-container aria-label="${id}"><flow-image-tile><img data-media-id="${id}" src="${preview}"></flow-image-tile></flow-grid-tile-container></section>`;
        await page.route("https://flow.google.com/**", route => route.fulfill({
            contentType: "text/html", body: batch("result1") +
                '<div role="textbox" contenteditable="true"></div><button aria-label="Open settings"></button><button aria-label="Generate"></button>',
        }));
        await page.goto("https://flow.google.com/project/test");
        const flow = { kind: "image", prompt: "Repeat" };
        const oldImage = page.locator("flow-image-tile img");
        await oldImage.evaluate(img => img.removeAttribute("data-media-id"));
        expect(await run(flowPage, "prepare", flow)).toEqual({ outcome: "controls" });
        await oldImage.evaluate(img => img.setAttribute("data-media-id", "result1"));
        const previous = (await run(flowPage, "prepare", flow)).previous;
        expect(previous).toEqual(["result1"]);
        await page.locator("body").evaluate((body, html) => body.insertAdjacentHTML("beforeend", html), batch("result2"));
        const tile = page.locator("flow-grid-tile-container").last();
        await tile.evaluate(async element => {
            await element.querySelector("img")!.decode();
            element.setAttribute("aria-label","result1");
        });
        expect(await run(flowPage, "identity", flow, previous)).toMatchObject({mediaId:"result2"});
        await tile.evaluate(element => {
            element.setAttribute("aria-label","Generating");
            element.querySelector("img")!.removeAttribute("src");
        });
        expect(await run(flowPage, "identity", flow, ["image:result1"])).toEqual({ loading: true });
        await tile.evaluate(async (element, src) => {
            const image = element.querySelector("img")!;
            image.src = src;
            await image.decode();
            element.setAttribute("aria-label", "Generated");
        }, preview);
        const receipt = await run(flowPage, "identity", flow, ["image:result1"]);
        expect(receipt).toMatchObject({ matched: true, mediaId: "result2" });
        expect(await run(flowPage, "identity", flow)).toEqual({});
        await tile.evaluate(element => element.setAttribute("aria-label", "Renamed"));
        expect(await run(flowPage, "identity", { ...flow, expectedFlow: receipt.resultId })).toEqual(receipt);
        await page.evaluate(() => {
            document.querySelectorAll("flow-image-tile").forEach(element => {
                const button = document.createElement("button");
                button.setAttribute("aria-label", "下载");
                element.append(button);
                button.onclick = async () => {
                    const image = element.querySelector("img")!;
                    document.body.dataset.downloaded = image.dataset.mediaId;
                    const canvas = document.createElement("canvas");
                    canvas.width = document.body.dataset.thumbnail ? 512 : 1024;
                    canvas.height = canvas.width * .75;
                    const file = await new Promise<Blob>(resolve => canvas.toBlob(blob => resolve(blob!)));
                    const anchor = document.createElement("a");
                    anchor.download = "original_" + image.dataset.mediaId!.slice(0,8) + ".png";
                    anchor.href = URL.createObjectURL(file);
                    anchor.click();
                    URL.revokeObjectURL(anchor.href);
                };
            });
        });
        const download = (mediaId: string) => page.evaluate(async ({ fn, mediaId }) => {
            const result = await new Function("return (" + fn + ")")()("Repeat", [], true, "image", "google-flow", null, { url: location.href, mediaId });
            if (!result.encoded) return result;
            const bytes = Uint8Array.from(atob(result.encoded), c => c.charCodeAt(0));
            const image = await createImageBitmap(new Blob([bytes]));
            const size = [image.width, image.height];
            image.close();
            return size;
        }, { fn: downloadPageMedia.toString(), mediaId });
        expect(await download(receipt.mediaId)).toEqual([1024, 768]);
        expect(await page.locator("body").getAttribute("data-downloaded")).toBe("result2");
        expect(await download("unknown")).toEqual({ outcome: "existing_missing" });
        await tile.locator("img").evaluate(img => img.setAttribute("data-media-id", "2aaa2222-aaaa-1111-2222-bbbbbbbbbbbb"));
        expect(await download("2aaa2222-aaaa-1111-2222-bbbbbbbbbbbb")).toEqual([1024, 768]);
        await tile.locator("img").evaluate(img => img.setAttribute("data-media-id", "result2"));
        await page.locator("body").evaluate(el => el.dataset.thumbnail = "yes");
        expect(await download(receipt.mediaId)).toEqual({ outcome: "media" });
        await page.locator('[data-media-id="result2"]').evaluate(img => img.setAttribute("data-media-id", "different"));
        expect(await run(flowPage, "identity", { ...flow, expectedFlow: receipt.resultId })).toEqual({});
    } finally {
        await browser.close();
    }
}, 20000);
