import { expect, test } from "bun:test";
import { withCanvasWheelHarness } from "./helpers/canvas-wheel-harness";

test("缩放提交保持节点几何，中键平移保持光标反馈且释放后恢复命中", async () => {
    await withCanvasWheelHarness(async (page) => {
        for (const deltaY of [-120, -80, 100, 60]) {
            const measured = await page.evaluate(async (delta) => {
                const container = document.querySelector("[data-canvas-viewport]")!;
                const initialWidth = document.querySelector("#node")!.getBoundingClientRect().width;
                container.dispatchEvent(new WheelEvent("wheel", { deltaY: delta, clientX: 350, clientY: 220, bubbles: true, cancelable: true }));
                await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
                const before = document.querySelector("#node")!.getBoundingClientRect();
                (window as unknown as { commitWheelViewport(): void }).commitWheelViewport();
                const after = document.querySelector("#node")!.getBoundingClientRect();
                return { initialWidth, before: { x: before.x, y: before.y, width: before.width }, after: { x: after.x, y: after.y, width: after.width } };
            }, deltaY);
            expect(measured.after.x).toBeCloseTo(measured.before.x, 2);
            expect(measured.before.width).toBeCloseTo(measured.initialWidth * Math.pow(1.1, -deltaY / 72), 2);
            expect(measured.after.y).toBeCloseTo(measured.before.y, 2);
            expect(measured.after.width).toBeCloseTo(measured.before.width, 2);
        }
        const beforeIdle = await page.locator("#node").boundingBox();
        await page.waitForTimeout(180);
        const afterIdle = await page.locator("#node").boundingBox();
        expect(afterIdle!.x).toBeCloseTo(beforeIdle!.x, 2);
        expect(afterIdle!.width).toBeCloseTo(beforeIdle!.width, 2);

        await page.addStyleTag({ content: '[data-canvas-pan-cursor]{position:absolute;inset:0;z-index:50;cursor:grabbing}' });
        const classBeforePan = await page.locator('[data-canvas-viewport]').getAttribute('class');
        await page.mouse.move(400, 320);
        await page.mouse.down({ button: 'middle' });
        await page.waitForFunction(() => getComputedStyle(document.querySelector('[data-canvas-pan-cursor]')!).pointerEvents === 'auto');
        expect(await page.evaluate(() => getComputedStyle(document.elementFromPoint(400, 320)!).cursor)).toBe('grabbing');
        const beforePan = await page.locator('#node').boundingBox();
        await page.mouse.move(500, 360, { steps: 8 });
        await page.mouse.up({ button: 'middle' });
        await page.waitForFunction(() => getComputedStyle(document.querySelector('[data-canvas-pan-cursor]')!).pointerEvents === 'none');
        const afterPan = await page.locator('#node').boundingBox();
        expect(afterPan!.x - beforePan!.x).toBeCloseTo(100, 1);
        expect(afterPan!.y - beforePan!.y).toBeCloseTo(40, 1);
        expect(afterPan!.width).toBeCloseTo(beforePan!.width, 2);
        expect(await page.locator('[data-canvas-viewport]').getAttribute('class')).toBe(classBeforePan);
        expect(await page.evaluate(() => document.body.style.cursor)).toBe('');
        expect(await page.evaluate(() => document.elementFromPoint(500, 360)?.hasAttribute('data-canvas-pan-cursor'))).toBe(false);
    });
}, 30000);

test("Command-wheel keeps the pointer anchor when the canvas moves sideways and reaches precision zoom without snapping", async () => {
    await withCanvasWheelHarness(async (page) => {
        await page.evaluate(() => { document.querySelector<HTMLElement>("#root")!.style.transform = "translateX(280px)"; });
        const anchor = { x: 535, y: 152 };
        const viewport = page.locator("[data-canvas-viewport]");
        const node = page.locator("#node");
        const before = (await node.boundingBox())!;
        await page.mouse.move(anchor.x, anchor.y);
        await page.keyboard.down("Meta");
        await page.mouse.wheel(0, -39);
        await page.waitForFunction(() => Number(document.querySelector<HTMLElement>("[data-canvas-viewport]")!.style.getPropertyValue("--canvas-live-scale")) > 1);
        const mid = (await node.boundingBox())!;
        await page.mouse.wheel(0, -40);
        await page.waitForFunction((width) => document.querySelector("#node")!.getBoundingClientRect().width > width + 1, mid.width);
        const next = (await node.boundingBox())!;
        expect(Math.log(next.width / mid.width) / Math.log(mid.width / before.width)).toBeCloseTo(40 / 39, 2);
        expect((anchor.x - next.x) / next.width).toBeCloseTo((anchor.x - before.x) / before.width, 3);
        expect((anchor.y - next.y) / next.height).toBeCloseTo((anchor.y - before.y) / before.height, 3);

        await page.mouse.wheel(0, -2400);
        await page.keyboard.up("Meta");
        await page.waitForFunction(() => document.querySelector<HTMLElement>("[data-canvas-viewport]")!.style.getPropertyValue("--canvas-committed-scale") === "8");
        expect(await viewport.getAttribute("data-canvas-viewport-interacting")).toBeNull();
        const final = (await node.boundingBox())!;
        expect(final.width).toBeCloseTo(800, 2);
        expect((anchor.x - final.x) / final.width).toBeCloseTo((anchor.x - before.x) / before.width, 3);
    }, "?wheel=pan");
}, 30_000);

test("editable and scroll surfaces keep their wheel input boundaries", async () => {
    await withCanvasWheelHarness(async (page) => {
        await page.evaluate(() => {
            const control = document.createElement("textarea");
            control.id = "scroll-control";
            control.setAttribute("data-canvas-wheel-scroll", "");
            control.style.cssText = "position:absolute;top:220px;left:220px;width:140px;height:100px";
            control.value = "一行内容\n".repeat(50);
            document.querySelector("[data-canvas-viewport]")!.append(control);
        });
        await page.locator("#scroll-control").focus();
        await page.mouse.move(270, 260);
        await page.mouse.wheel(0, 70);
        await page.waitForFunction(() => document.querySelector("#scroll-control")!.scrollTop > 0);
        const result = await page.locator("#scroll-control").evaluate(async (control) => {
            const event = new WheelEvent("wheel", { deltaY: -30, metaKey: true, bubbles: true, cancelable: true, clientX: 270, clientY: 260 });
            control.dispatchEvent(event);
            await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
            return { prevented: event.defaultPrevented, width: document.querySelector("#node")!.getBoundingClientRect().width };
        });
        expect(result).toEqual({ prevented: true, width: 100 });
    });
}, 30_000);

test("two real touch pointers zoom continuously around their moving midpoint", async () => {
    await withCanvasWheelHarness(async (page) => {
        const client = await page.context().newCDPSession(page);
        await client.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 2 });
        await client.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ id: 0, x: 160, y: 140 }, { id: 1, x: 340, y: 140 }] });
        await client.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ id: 0, x: 130, y: 150 }, { id: 1, x: 390, y: 150 }] });
        await page.waitForFunction(() => document.querySelector("#node")!.getBoundingClientRect().width > 130);
        await client.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ id: 0, x: 45, y: 160 }, { id: 1, x: 495, y: 160 }] });
        await page.waitForFunction(() => document.querySelector("#node")!.getBoundingClientRect().width > 175);
        const beforeEnd = (await page.locator("#node").boundingBox())!;
        await client.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
        const camera = page.locator("[data-canvas-viewport]");
        await page.waitForFunction(() => !document.querySelector("[data-canvas-viewport]")!.hasAttribute("data-canvas-viewport-interacting"));
        const after = (await page.locator("#node").boundingBox())!;
        expect(after.width).toBeCloseTo(250, 2);
        expect(after.x + after.width / 2).toBeCloseTo(270, 2);
        expect(after.y + after.height / 2).toBeCloseTo(160, 2);
        expect(after.width).toBeCloseTo(beforeEnd.width, 2);
        expect(await camera.getAttribute("data-canvas-viewport-zooming")).toBeNull();
    });
}, 30_000);

test("Chromium trackpad pinch delivers consecutive scale changes to the canvas in pan mode", async () => {
    await withCanvasWheelHarness(async (page) => {
        await page.evaluate(() => {
            const samples: number[] = [];
            document.querySelector("[data-canvas-viewport]")!.addEventListener("canvas:graphics-viewport-preview", (event) => {
                samples.push((event as CustomEvent<{ k: number }>).detail.k);
            });
            Object.assign(window, { trackpadScales: samples });
        });
        const client = await page.context().newCDPSession(page);
        await client.send("Input.synthesizePinchGesture", { x: 250, y: 140, scaleFactor: 1.35, relativeSpeed: 300, gestureSourceType: "mouse" });
        await page.waitForFunction(() => !document.querySelector("[data-canvas-viewport]")!.hasAttribute("data-canvas-viewport-interacting"));
        const scales = await page.evaluate(() => (window as unknown as { trackpadScales: number[] }).trackpadScales);
        expect(new Set(scales).size).toBeGreaterThan(2);
        expect(scales.at(-1)).toBeGreaterThan(1);
        const node = (await page.locator("#node").boundingBox())!;
        expect(node.x + node.width / 2).toBeCloseTo(250, 2);
        expect(node.y + node.height / 2).toBeCloseTo(140, 2);
    }, "?wheel=pan");
}, 30_000);

test("WebKit gesture scale moves the canvas before gesture end and commits at the same pointer anchor", async () => {
    await withCanvasWheelHarness(async (page) => {
        const result = await page.evaluate(async () => {
            const canvas = document.querySelector<HTMLElement>("[data-canvas-viewport]")!;
            const node = document.querySelector("#node")!;
            const gesture = (type: string, scale: number) => {
                const event = new MouseEvent(type, { clientX: 250, clientY: 140, bubbles: true, cancelable: true });
                Object.defineProperty(event, "scale", { value: scale });
                canvas.dispatchEvent(event);
                return event.defaultPrevented;
            };
            const start = gesture("gesturestart", 1);
            const change = gesture("gesturechange", 1.42);
            await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
            const live = node.getBoundingClientRect();
            const committedBeforeEnd = canvas.style.getPropertyValue("--canvas-committed-scale");
            const end = gesture("gestureend", 1.42);
            await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
            return {
                prevented: [start, change, end], width: live.width, anchorX: live.left + live.width / 2, anchorY: live.top + live.height / 2,
                committedBeforeEnd, committedAfterEnd: canvas.style.getPropertyValue("--canvas-committed-scale"), finalWidth: node.getBoundingClientRect().width,
            };
        });
        expect(result.prevented).toEqual([true, true, true]);
        expect(result.width).toBeCloseTo(142, 2);
        expect(result.anchorX).toBeCloseTo(250, 2);
        expect(result.anchorY).toBeCloseTo(140, 2);
        expect(result.committedBeforeEnd).toBe("1");
        expect(result.committedAfterEnd).toBe("1.42");
        expect(result.finalWidth).toBeCloseTo(result.width, 2);
    });
}, 30_000);
