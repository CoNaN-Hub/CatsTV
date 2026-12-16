import { afterAll, beforeAll, expect, test } from "bun:test";
import { chromium, type Browser } from "playwright";
import { existsSync } from "node:fs";
import { productCss } from "./fixtures/product-css";

let browser: Browser;
let server: ReturnType<typeof Bun.serve>;
beforeAll(async () => {
    const build = await Bun.build({ entrypoints: [import.meta.dir + "/fixtures/canvas-storyboard-layout-harness.tsx"], target: "browser", define: { "import.meta.env": "{}", "process.env.NODE_ENV": '"production"' }, plugins: [{ name: "source-alias", setup(builder) {
        builder.onResolve({ filter: /^@\// }, (args) => ({ path: Bun.resolveSync("../src/" + args.path.slice(2), import.meta.dir) }));
        builder.onLoad({ filter: /src\/components\/model-logo\.tsx$/ }, () => ({ contents: "export function ModelLogo() { return null; }", loader: "js" }));
    } }] });
    if (!build.success) throw new Error(build.logs.join("\n"));
    const script = await build.outputs.find(o => o.path.endsWith(".js"))!.text();
    const styles = await Promise.all(build.outputs.filter(o => o.path.endsWith(".css")).map(o => o.text()));
    const css = [await productCss(), ...styles].join("\n");
    server = Bun.serve({ port: 0, fetch(request) {
        if (new URL(request.url).pathname === "/harness.js") return new Response(script, { headers: { "Content-Type": "text/javascript" } });
        if (new URL(request.url).pathname === "/harness.css") return new Response(css, { headers: { "Content-Type": "text/css" } });
        return new Response('<!doctype html><link rel="stylesheet" href="/harness.css"><div id="root"></div><script type="module" src="/harness.js"></script>', { headers: { "Content-Type": "text/html" } });
    } });
    const executablePath = [process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].find((item): item is string => Boolean(item && existsSync(item)));
    browser = await chromium.launch({ headless: true, executablePath });
}, 30_000);
afterAll(async () => { await browser?.close(); server?.stop(true); });

test("缩放和滚动多镜头的分镜表时，左右各一个公共端口，输入对应整表设定", async () => {
    const page = await browser.newPage();
    page.setDefaultTimeout(3000);
    try {
        await page.goto(server.url + "?node&zoom");
        const card = page.locator('[data-node-id="script"]');
        const rows = card.getByRole("region", { name: "分镜镜头列表" });
        await rows.waitFor();
        for (const position of [0, 1]) {
            const scrollTop = await rows.evaluate((element, fraction) => {
                element.scrollTop = element.scrollHeight * fraction;
                return element.scrollTop;
            }, position);
            if (position) expect(scrollTop).toBeGreaterThan(0);
            expect(await card.getByRole("button", { name: /连接点/ }).count()).toBe(2);
            const node = (await card.boundingBox())!;
            for (const side of ["left", "right"]) {
                const port = card.locator(`[data-canvas-connection-rail="${side}"]`);
                const box = (await port.boundingBox())!;
                expect(Math.abs(box.y + box.height / 2 - node.y - node.height / 2)).toBeLessThan(1);
                await port.click();
                expect(await page.locator("body").getAttribute("data-connection")).toBe(side === "left" ? "script/target/storyboard:context" : "script/source/");
            }
        }
    } finally { await page.close(); }
}, 15_000);

test("inline edits persist into the expanded editor, opening a sheet does not write anything", async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 992 } });
    try {
        await page.goto(server.url + "?node");
        await page.getByRole("table").waitFor();
        expect(await page.getByTestId("updates").textContent()).toBe("0");
        expect(await page.getByRole("textbox", { name: "分镜剧情与项目设定" }).count()).toBe(0);
        const duration = page.getByRole("spinbutton", {name: "第 1 镜时长（秒）"});
        await duration.fill("2.2");
        await duration.press("Tab");
        const plot = page.getByLabel("第 1 镜画面描述");
        await plot.fill("");
        expect(await plot.inputValue({ timeout: 1200 })).toBe("");
        await plot.fill("店主转向来客。");
        await page.getByLabel("分镜内容列").selectOption("videoMotionPrompt");
        expect(await page.getByLabel("第 1 镜视频提示词").inputValue()).toBe("缓慢抬头");
        const assets = page.getByLabel("关联画布资产").first();
        await assets.click();
        await page.getByText("关联镜头参考资产").waitFor({ timeout: 2000 });
        await assets.click();
        await page.getByText("关联镜头参考资产").waitFor({ state: "hidden", timeout: 2000 });
        await page.getByRole("button", {name:"新增镜头"}).click();
        expect(await page.getByRole("row").count()).toBe(4);
        await page.getByRole("button", {name:"展开分镜表"}).click();
        const dialog = page.getByRole("dialog");
        await dialog.waitFor();
        expect(await dialog.getByLabel("第 1 镜画面描述").inputValue()).toBe("店主转向来客。");
        expect(await dialog.getByLabel("第 1 镜时长（秒）").inputValue()).toBe("2.2");
    } finally { await page.close(); }
}, 15_000);

test("read-only sheets expose copy without row edits or generation", async () => {
    const page = await browser.newPage();
    try {
        await page.addInitScript(() => Object.defineProperty(navigator, "clipboard", { value: {
            async write([item]: ClipboardItem[]) {
                for (const mime of item!.types) document.body.dataset[mime.split("/")[1]!] = await (await item!.getType(mime)).text();
            },
        } }));
        await page.goto(server.url + "?node&readonly");
        await page.getByRole("table").waitFor();
        expect(await page.getByLabel("第 1 镜画面描述").isEditable()).toBe(false);
        expect(await page.getByLabel("第 1 镜时长（秒）").isEditable()).toBe(false);
        await page.getByLabel("复制分镜表").click();
        await page.locator("body[data-plain][data-html]").waitFor({ timeout: 2000 });
        expect(await page.locator("body").getAttribute("data-plain")).toContain("黄衣外卖员站在电梯前");
        expect(await page.locator("body").getAttribute("data-html")).toContain("缓慢抬头</td>");
        expect(await page.getByRole("button", { name: /连接点/ }).count()).toBe(0);
        expect(await page.getByLabel("新增镜头").count()).toBe(0);
        expect(await page.getByLabel("更多操作").count()).toBe(0);
    } finally { await page.close(); }
}, 15_000);

test("optional script split dialog accepts upstream text without a second prompt", async () => {
    const page = await browser.newPage();
    try {
        for (const linked of [false, true]) {
            await page.goto(server.url + (linked ? "?node&story" : "?node"));
            await page.getByRole("button", {name:"更多操作"}).click();
            await page.getByText("按剧本拆镜…").click();
            await page.getByRole("dialog").waitFor();
            expect(await page.getByLabel("生成分镜").isEnabled()).toBe(linked);
            await page.keyboard.press("Escape");
            await page.getByRole("dialog").waitFor({state:"hidden"});
            expect(await page.getByTestId("updates").textContent()).toBe("0");
        }
    } finally { await page.close(); }
}, 15_000);

for (const mode of ["light", "dark"]) {
    test(`storyboard fixed cells hide scrolling content in ${mode} mode`, async () => {
        const page = await browser.newPage({ viewport: { width: 1440, height: 992 } });
        try {
            await page.goto(server.url + "?" + mode);
            await page.getByRole("dialog").waitFor();
            await page.locator(".ant-table-tbody tr.ant-table-row").first().waitFor();
            const checkOpaque = async () => {
                const colors = await page.locator(".ant-table-thead th.ant-table-cell-fix, .ant-table-row td.ant-table-cell-fix").evaluateAll((cells) => cells.map((cell) => getComputedStyle(cell).backgroundColor));
                expect(colors.length).toBeGreaterThan(4);
                for (const color of colors) expect(color).toMatch(/^rgb\(\d+, \d+, \d+\)$/);
            };
            await checkOpaque();
            await page.locator(".ant-table-tbody tr.ant-table-row").first().getByRole("checkbox").check();
            await page.locator(".ant-table-tbody tr.ant-table-row").nth(1).hover();
            await checkOpaque();
            await page.locator(".ant-table-body").evaluate((body) => { body.scrollLeft = body.scrollWidth; });
            await checkOpaque();
            const layout = await page.locator(".ant-table-tbody tr.ant-table-row").first().evaluate((row) => {
                const cells = [...row.querySelectorAll("td")];
                const actions = cells.at(-1)!.getBoundingClientRect();
                const assets = cells.at(-2)!.getBoundingClientRect();
                const input = row.querySelector(".ant-input-number")!;
                const duration = input.closest("td")!.getBoundingClientRect();
                const field = input.getBoundingClientRect();
                return { assetsRight: assets.right, actionsLeft: actions.left, fieldWidth: field.width, durationWidth: duration.width };
            });
            expect(layout.assetsRight).toBeLessThanOrEqual(layout.actionsLeft + 1);
            expect(layout.fieldWidth).toBeLessThan(layout.durationWidth);
        } finally { await page.close(); }
    }, 15_000);
}
