import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { chromium, type Page } from "playwright";
import { downloadPageMedia, flowMusicPage } from "../../tools/catstv-browser-bridge/pages.mjs";

const composer = `
    <button aria-label="New side chat"></button>
    <button aria-label="Producer settings"></button>
    <main><textarea aria-label="Chat message"></textarea>
        <button aria-label="Send message" disabled></button>
        <section id="history"></section>
    </main>
    <dialog aria-label="Producer settings">
        <button aria-label="Close"></button>
        <button role="combobox" aria-label="Music model, Lyria 4" aria-expanded="false">Lyria 4</button>
        <div role="listbox" aria-label="Music model" hidden>
            <button role="option">Lyria 4</button>
            <button role="option">Lyria 3.5<br>Classic</button>
            <button role="option" aria-disabled="true">Lyria locked</button>
        </div>
        <button>Done</button>
    </dialog>
    <script>
        const button = label => document.querySelector('button[aria-label="' + label + '"]');
        const settings = document.querySelector("dialog"), combo = document.querySelector("[role=combobox]");
        const list = document.querySelector("[role=listbox]"), input = document.querySelector("textarea");
        const sent = button("Send message");
        button("Producer settings").onclick = () => settings.showModal();
        settings.firstElementChild.onclick = settings.lastElementChild.onclick = () => settings.close();
        function showList(open) {
            list.hidden = !open;
            combo.setAttribute("aria-expanded", String(open));
        }
        combo.onpointerdown = () => showList(true);
        document.addEventListener("keydown", event => {
            if (event.key === "Escape" && !list.hidden) showList(false);
        });
        for (const option of list.children) option.onclick = () => {
            combo.textContent = option.innerText.split("\\n")[0];
            combo.setAttribute("aria-label", "Music model, " + combo.textContent);
            showList(false);
        };
        input.oninput = () => sent.disabled = !input.value;
        sent.onclick = () => {
            document.body.dataset.sent = [input.value, combo.textContent].join("|");
            input.value = "";
        };
    </script>`;
const prompt = "Warm marimba chime";
const sideChat = async (page: Page) => page.evaluate(() => {
    document.querySelector('button[aria-label="Producer settings"]')?.remove();
    history.pushState({}, "", "/session?side=1");
});
const run = (page: Page, action: string, args: Record<string, unknown> = {}, previous: string[] = []) =>
    page.evaluate(({ fn, action, request, previous }) => new Function(`return (${fn})`)()(action, request, previous),
        { fn: flowMusicPage.toString(), action, request: { kind: "audio", prompt, ...args }, previous });

async function musicSession(check: (page: Page) => Promise<void>) {
    const executablePath = [process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"]
        .find((path): path is string => Boolean(path && existsSync(path)));
    const browser = await chromium.launch({ headless: true, executablePath });
    try {
        const page = await browser.newPage();
        await page.route("**/*", route => route.fulfill({ contentType: "text/html", body: composer }));
        await page.goto("https://www.flowmusic.app/session/test");
        await check(page);
    } finally {
        await browser.close();
    }
}

test("Flow Music detects Producer settings, lists enabled models and verifies selection before sending", () => musicSession(async page => {
    expect(await run(page, "health")).toBe(true);
    await page.evaluate(() => history.replaceState({}, "", "/"));
    expect(await run(page, "health", { opening: true })).toBe(false);
    await page.evaluate(() => history.replaceState({}, "", "/session/test"));
    expect(await run(page, "health", { opening: true })).toBe(true);
    expect(await run(page, "catalog")).toEqual({ audioModels: ["Lyria 4", "Lyria 3.5"] });
    expect(await page.getByRole("dialog").count()).toBe(0);
    expect(await run(page, "configure", { model: "Lyria locked" })).toEqual({ outcome: "controls" });
    expect(await run(page, "configure", { model: "Lyria 3.5" })).toEqual({ configured: true });
    expect(await run(page, "health", { side: true })).toBe(false);
    expect(await run(page, "submit", { model: "Lyria 3.5" })).toEqual({ outcome: "controls" });
    expect(await page.locator("body").getAttribute("data-sent")).toBeNull();
    await sideChat(page);
    expect(await run(page, "health", { side: true })).toBe(true);
    expect(await run(page, "health", { expectedURL: "https://www.flowmusic.app/session/other?side=1" })).toBe(false);
    expect(await run(page, "submit", { expectedURL: "https://www.flowmusic.app/session/other?side=1" })).toEqual({ outcome: "controls" });
    expect(await run(page, "submit", { model: "Lyria 3.5", expectedURL: page.url() })).toEqual({ submitted: true });
    expect(await page.locator("body").getAttribute("data-sent")).toBe(prompt + "|Lyria 3.5");
    await page.evaluate(() => history.pushState({}, "", "/session/loading?side=1"));
    expect(await run(page, "health", { side: true })).toBe(false);
    expect(await run(page, "prepare")).toEqual({ outcome: "controls" });
    await page.evaluate(() => history.pushState({}, "", "/session?side=1"));
    await page.locator("body").evaluate(body => body.insertAdjacentHTML("afterbegin", "<button>Sign in</button>"));
    expect(await run(page, "health")).toBe(false);
}), 15000);

test("Flow Music reads a delayed keyboard-only Radix portal and closes it without changing the model", () => musicSession(async page => {
    await page.evaluate(() => {
        const dialog = document.querySelector("dialog")!;
        const combo = document.querySelector<HTMLElement>("[role=combobox]")!;
        const list = document.querySelector<HTMLElement>("[role=listbox]")!;
        const trigger = document.querySelector<HTMLElement>('button[aria-label="Producer settings"]')!;
        trigger.onclick = () => dialog.show();
        combo.onpointerdown = null;
        list.id = "radix-:r6:";
        list.removeAttribute("aria-label");
        document.body.append(list);
        combo.setAttribute("aria-controls", list.id);
        combo.onkeydown = event => {
            if (event.key !== "ArrowDown" || document.activeElement !== combo) return;
            combo.setAttribute("aria-expanded", "true");
            setTimeout(() => { list.hidden = false; }, 180);
        };
        for (const option of list.querySelectorAll("button")) {
            const select = option.onclick!;
            option.onclick = null;
            option.onkeydown = event => {
                if (event.key === "Enter" && document.activeElement === option) select.call(option, new MouseEvent("click"));
            };
        }
    });
    expect(await run(page, "catalog")).toEqual({ audioModels: ["Lyria 4", "Lyria 3.5"] });
    expect(await page.locator("[role=combobox]").getAttribute("aria-label")).toBe("Music model, Lyria 4");
    expect(await page.getByRole("dialog").count()).toBe(0);
    expect(await page.getByRole("listbox").count()).toBe(0);
    expect(await run(page, "configure", { model: "Lyria 3.5" })).toEqual({ configured: true });
    expect(await page.locator("[role=combobox]").getAttribute("aria-label")).toBe("Music model, Lyria 3.5");
    expect(await page.locator("body").getAttribute("data-sent")).toBeNull();
}), 15000);

test("Flow Music keeps the current model when the listbox never mounts", () => musicSession(async page => {
    await page.locator("[role=combobox]").evaluate(combo => { (combo as HTMLElement).onpointerdown = null; });
    expect(await run(page, "catalog")).toEqual({ audioModels: ["Lyria 4"] });
    expect(await page.getByRole("dialog").count()).toBe(0);
    expect(await run(page, "configure", { model: "Lyria 4" })).toEqual({ configured: true });
    expect(await page.locator("body").getAttribute("data-sent")).toBeNull();
}), 15000);

test("Flow Music keeps history and player results outside the original user turn out of recovery", () => musicSession(async page => {
    await sideChat(page);
    const old = "/song/ff48a690-b62d-418b-90af-bbd110576c06";
    const track = "/song/361719a3-0b7a-4df8-9a9f-609d000b507d";
    const user = (name: string) => `<div class="chat-history-part user-part" data-quote-role="user">You<p data-user-bubble>${name}</p></div>`;
    const response = (path: string) => `<div class="chat-history-part producer-part" data-quote-role="producer"><a href="${path}">Song</a></div>`;
    const append = (markup: string) => page.locator("#history").evaluate((history, html) => history.insertAdjacentHTML("beforeend", html), markup);
    await append(user(prompt) + response(old));
    expect(await run(page, "prepare")).toEqual({ outcome: "controls" });
    expect(await run(page, "submit")).toEqual({ outcome: "controls" });
    await page.evaluate(() => history.pushState({}, "", "/session/music?side=1"));
    expect(await run(page, "health", { side: true })).toBe(true);
    const { previous, previousQueries } = await run(page, "prepare");
    expect(previous).toEqual([old]);
    await append(user(prompt) + "<aside><audio src='/library.mp3'></audio></aside>");
    await page.locator("textarea").evaluate(input => input.remove());
    expect(await run(page, "identity", { previousQueries })).toEqual({ matched: true });
    expect(await run(page, "identity", { previousQueries, prompt: "Another request" })).toEqual({ matched: false });
    expect(await run(page, "observe", { previousQueries }, previous)).toEqual({});
    await append(response(track) + user("Unrelated") + response(old));
    expect(await run(page, "identity", { previousQueries })).toEqual({ matched: false });
    expect(await run(page, "observe", { previousQueries }, previous)).toEqual({ trackPath: track });
    expect(await run(page, "observe", { previousQueries, existingMedia: true }, previous)).toEqual({ trackPath: track });
    expect(await run(page, "observe", { previousQueries, expectedTrack: old, existingMedia: true }, previous)).toEqual({ outcome: "existing_missing" });
    expect(await run(page, "observe", { previousQueries, expectedTrack: track, existingMedia: true }, previous)).toEqual({ trackPath: track });
    expect(await run(page, "observe", { existingMedia: true })).toEqual({ outcome: "existing_missing" });
    expect(await run(page, "observe", { prompt: "Warm marimba", existingMedia: true })).toEqual({ outcome: "existing_missing" });
    await page.locator("main").evaluate(main => main.insertAdjacentHTML("afterbegin", '<textarea aria-label="Chat message"></textarea>'));
    expect(await run(page, "submit", { existingMedia: true })).toEqual({ outcome: "controls" });
    expect(await page.locator("body").getAttribute("data-sent")).toBeNull();
}), 15000);

test("Flow Music only creates a fresh legacy session when not recovering", () => musicSession(async page => {
    expect(await run(page, "create")).toBe("unsupported");
    await page.evaluate(() => {
        document.querySelector('button[aria-label="Producer settings"]')?.remove();
        const create = document.createElement("button");
        create.textContent = "New session";
        create.onclick = () => history.pushState({}, "", "/session/legacy");
        document.body.append(create);
    });
    expect(await run(page, "configure")).toEqual({ configured: true, legacy: true });
    expect(await run(page, "create", { existingMedia: true })).toBe("unsupported");
    expect(page.url()).toMatch(/\/session\/test$/);
    expect(await run(page, "create")).toBe("created");
    expect(page.url()).toMatch(/\/session\/legacy$/);
    const { previous } = await run(page, "prepare");
    await page.locator("main").evaluate((main, prompt) => {
        main.insertAdjacentHTML("afterbegin", `<p>${prompt}</p><audio src="/new.mp3"></audio>`);
    }, prompt);
    expect(await run(page, "identity", { previousQueries: 0 }, previous)).toEqual({ matched: true });
}), 15000);

test("Flow Music opens the matched producer menu even if the library also lists the song", () => musicSession(async page => {
    await sideChat(page);
    const track = "/song/6eb139f6-ff66-4b67-8fe0-d78587fe370b";
    const bytes = [73, 68, 51, 4, 0, 0, 0, 0, 0, 0, 255, 251];
    await page.evaluate(({ track, bytes, prompt }) => {
        const card = `<div role="button" aria-label="Play tune"><a href="${track}">Tune</a></div><button aria-label="More options for Tune"></button>`;
        document.querySelector("main")!.insertAdjacentHTML("afterbegin", `<aside>${card}</aside>
            <div class="chat-history-part user-part" data-quote-role="user"><p data-user-bubble>${prompt}</p></div>
            <div class="chat-history-part producer-part" data-quote-role="producer">${card}</div>`);
        document.querySelector("aside button")!.addEventListener("pointerdown", () => { document.body.dataset.library = "opened"; });
        document.querySelector(".producer-part button")!.addEventListener("pointerdown", () => {
            const download = document.createElement("button");
            download.role = "menuitem";
            download.textContent = "Download";
            document.body.append(download);
            download.onclick = () => {
                download.textContent = "MP3";
                download.onclick = () => {
                    const anchor = document.createElement("a");
                    anchor.download = "test.mp3";
                    anchor.href = URL.createObjectURL(new Blob([new Uint8Array(bytes)]));
                    anchor.click();
                    URL.revokeObjectURL(anchor.href);
                };
            };
        });
    }, { track, bytes, prompt });
    const download = (previousQueries: number) => page.evaluate(({ fn, track, prompt, previousQueries }) => new Function(`return (${fn})`)()(
        prompt, [], true, "audio", "flow-music", track, { previousQueries },
    ), { fn: downloadPageMedia.toString(), track, prompt, previousQueries });
    expect(await download(1)).toEqual({ outcome: "existing_missing" });
    const result = await download(0);
    expect(result).toEqual({ encoded: Buffer.from(bytes).toString("base64") });
    expect(await page.locator("body").getAttribute("data-library")).toBeNull();
}), 15000);
