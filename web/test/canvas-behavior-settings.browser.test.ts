import { expect, test } from "bun:test";
import { withCanvasWheelHarness } from "./helpers/canvas-wheel-harness";

test("workspace canvas settings update a live canvas and restore after reload", async () => {
    await withCanvasWheelHarness(async (page) => {
        const flow = page.locator(".canvas-connection-flow");
        const flowSwitch = page.getByRole("switch", { name: "连线流动动画" });
        await flow.waitFor({ state: "attached" });
        await flowSwitch.click();
        await flow.waitFor({ state: "detached" });

        await page.getByRole("button", { name: "Canvas tab" }).click();
        const grid = page.locator("[data-canvas-grid-layer]");
        const gridSwitch = page.getByRole("switch", { name: "显示网格" });
        await grid.waitFor({ state: "attached" });
        await gridSwitch.click();
        await grid.waitFor({ state: "detached" });
        await page.reload();
        await flowSwitch.waitFor();
        expect(await flowSwitch.getAttribute("aria-checked")).toBe("false");
        expect(await flow.count()).toBe(0);
        expect(await grid.count()).toBe(0);
    }, "?settings=connection");
}, 90_000);

test("right-button pan keeps right-click available without reopening the menu on drag", async () => {
    await withCanvasWheelHarness(async (page) => {
        await page.getByRole("switch", { name: "右键拖动平移" }).click();
        const node = page.locator("#node");
        const initial = await node.boundingBox();
        await page.mouse.move(600, 450);
        await page.mouse.down({ button: "right" });
        await page.mouse.move(655, 480, { steps: 4 });
        await page.mouse.up({ button: "right" });
        await page.waitForFunction((x) => document.querySelector("#node")!.getBoundingClientRect().x > x + 50, initial!.x);
        expect(await page.locator("[data-context-menu-count]").textContent()).toBe("0");
        await page.mouse.click(600, 450, { button: "right" });
        await page.waitForFunction(() => document.querySelector("[data-context-menu-count]")?.textContent === "1");
    }, "?settings=interaction");
}, 90_000);

test("completion sound reacts once to a terminal task when enabled", async () => {
    await withCanvasWheelHarness(async (page) => {
        await page.evaluate(() => {
            const original = AudioContext.prototype.createOscillator;
            let notes = 0;
            AudioContext.prototype.createOscillator = function () {
                notes++;
                return original.call(this);
            };
            Object.assign(window, { harnessSoundNotes: () => notes });
        });
        await page.getByRole("switch", { name: "生成完成提示音" }).click();
        await page.evaluate(() => {
            const { publishHarnessTask } = window as unknown as { publishHarnessTask: (id: string) => void };
            publishHarnessTask("task-1");
            publishHarnessTask("task-1");
        });
        await page.waitForFunction(() => (window as unknown as { harnessSoundNotes: () => number }).harnessSoundNotes() === 2);
    }, "?settings=sound");
}, 90_000);
