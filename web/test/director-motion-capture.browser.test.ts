import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { chromium } from "playwright";

// The editor and R3F commit separately. Check the rendered pixels, including the case
// where the requested camera isn't active and the editor seeks backwards.
test("director review waits for the rig and samples camera and actor at the same instant", async () => {
    const bundle = await Bun.build({
        entrypoints: ["motion-capture"],
        target: "browser",
        external: ["/cat-mark.svg"],
        define: {
            "import.meta.env.DEV": "false", "import.meta.env.PROD": "true",
            "import.meta.env.MODE": '"production"', "import.meta.env.VITE_CANVAS_LOCAL_MODE": "true",
            "import.meta.env.VITE_CANVAS_BACKEND_URL": '"/api"', __APP_VERSION__: '"test"',
            "process.env.NODE_ENV": '"production"',
        },
        plugins: [{
            name: "motion-capture",
            setup(build) {
                build.onResolve({ filter: /^motion-capture$/ }, args => ({ path: args.path, namespace: "test" }));
                build.onResolve({ filter: /^@\// }, args => ({ path: Bun.resolveSync("../src/" + args.path.slice(2), import.meta.dir) }));
                build.onLoad({ filter: /.*/, namespace: "test" }, () => ({
                    resolveDir: import.meta.dir,
                    loader: "tsx",
                    contents: `
                        import { createRef } from "react";
                        import { flushSync } from "react-dom";
                        import { createRoot } from "react-dom/client";
                        import { DirectorViewport } from "@/components/canvas/director/director-viewport";
                        import { createDirectorCamera, createDirectorScene, directorIdentityTransform } from "@/lib/canvas/director/director-scene-factory";

                        const root = createRoot(document.getElementById("root"));
                        const viewport = createRef();
                        const scene = createDirectorScene();
                        const camera = createDirectorCamera();
                        scene.cameras.push(camera);
                        scene.ground.visible = scene.labelsVisible = scene.gridVisible = false;
                        scene.background = "#000000";
                        scene.lights = [];
                        scene.environmentIntensity = 3;
                        camera.target = [0, 1, 0];
                        const key = (time, position) => ({id: String(time), time, transform: directorIdentityTransform(position)});
                        camera.keyframes = [key(0, [0, 1, 6]), key(1, [0, 1, 3])];
                        scene.objects[0].keyframes = [key(0, [-1, 0, 0]), key(1, [1, 0, 0])];
                        const noop = () => {};
                        window.sample = async (time, mode = "review") => {
                            flushSync(() => root.render(<DirectorViewport ref={viewport} scene={scene} viewMode="camera"
                                playhead={time} renderMode="beauty" playing={false} transformMode="translate"
                                selectedBone={null} selectedObjectId={null} onActorRigReady={noop} />));
                            const file = await viewport.current.captureReviewFrame(camera.id, scene, undefined, time, mode);
                            const image = await createImageBitmap(file);
                            const canvas = document.createElement("canvas");
                            const {width, height} = image;
                            canvas.width = width;
                            canvas.height = height;
                            const ctx = canvas.getContext("2d");
                            ctx.drawImage(image, 0, 0);
                            image.close();
                            const rgba = ctx.getImageData(0, 0, width, height).data;
                            let count = 0, totalX = 0;
                            for (let i = 0; i < rgba.length; i += 4) {
                                if (Math.max(rgba[i], rgba[i+1], rgba[i+2]) < 24) continue;
                                count++;
                                totalX += (i/4) % width;
                            }
                            return { count, x: totalX / count / width, width };
                        };
                        window.cancel = async () => {
                            const controller = new AbortController();
                            const work = viewport.current.captureReviewFrame(camera.id, scene, controller.signal, 5);
                            controller.abort();
                            return work.then(() => "completed", err => err.name);
                        };
                    `,
                }));
            },
        }],
    });
    if (!bundle.success) throw new Error(bundle.logs.map(item => item.message).join("\n"));
    const code = await bundle.outputs.find(o => o.kind === "entry-point")!.text();
    const executablePath = [process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"]
        .find((path): path is string => Boolean(path && existsSync(path)));
    const browser = await chromium.launch({ executablePath, headless: true, args: ["--enable-unsafe-swiftshader"] });
    try {
        const page = await browser.newPage();
        await page.route("**/*", route => {
            const path = new URL(route.request().url()).pathname;
            if (path === "/") return route.fulfill({
                contentType: "text/html",
                body: '<style>.director-viewport-shell{width:960px;height:540px}</style><div id="root"></div><script type="module" src="/test.js"></script>',
            });
            if (path === "/test.js") return route.fulfill({ contentType: "application/javascript", body: code });
            if (path === "/canvas/models/quaternius-standard-male.glb") return route.fulfill({ path: import.meta.dir + "/../public" + path });
            return route.abort();
        });
        await page.goto("http://director.test/");
        const [first, last, again, full, cancelled] = await page.evaluate(async () => {
            const { sample, cancel } = window as unknown as {
                sample: (time: number, mode?: string) => Promise<{ count: number; x: number; width: number }>;
                cancel: () => Promise<string>;
            };
            return [await sample(0), await sample(1), await sample(0), await sample(0.5, "shot"), await cancel()] as const;
        });
        expect(first.width).toBe(900);
        expect(first.count).toBeGreaterThan(100);
        expect(first.x).toBeLessThan(0.45);
        expect(last.x).toBeGreaterThan(0.6);
        expect(last.count).toBeGreaterThan(first.count * 2);
        expect(again).toEqual(first);
        expect(full.width).toBe(960);
        expect(full.x).toBeCloseTo(0.5, 1);
        expect(cancelled).toBe("AbortError");
    } finally {
        await browser.close();
    }
}, 50_000);
