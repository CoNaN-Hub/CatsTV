import { useEffect, useRef, type RefObject } from "react";

import { makeHorizon } from "./horizon";

export function HomeHorizon({ gallery }: { gallery: RefObject<HTMLDivElement | null> }) {
    const canvas = useRef<HTMLCanvasElement>(null);
    useEffect(() => {
        const surface = canvas.current;
        const rail = gallery.current;
        const context = surface?.getContext("2d", { alpha: false });
        if (!surface || !rail || !context) return;
        const scene = surface.parentElement!;
        const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
        let animation = 0;
        let last = 0;
        let time = 0;
        let mouse = 0;
        let target = 0;
        let render: ReturnType<typeof makeHorizon>;
        const draw = (now: number) => {
            if (document.hidden || !render) return;
            const elapsed = now - last;
            if (!last || elapsed >= 1000 / 30 - 1) {
                if (last) time += Math.min(.08, elapsed / 1000);
                last = now;
                mouse += (target - mouse) * .08;
                context.putImageData(render(time, mouse), 0, 0);
            }
            if (!motion.matches) animation = requestAnimationFrame(draw);
        };
        const start = () => {
            cancelAnimationFrame(animation);
            last = 0;
            draw(performance.now());
        };
        const resize = () => {
            const { width, height, top } = surface.getBoundingClientRect();
            if (!width || !height) return;
            // Limit work on ultra-wide monitors. Keep the reflection tied to the folders.
            const cell = Math.max(2, width / 900, height / 750);
            surface.width = Math.round(width / cell);
            surface.height = Math.round(height / cell);
            const scale = Math.min(1, height / 900) * 2 / cell;
            const line = (rail.getBoundingClientRect().bottom - top) / cell + 6 * scale;
            render = makeHorizon(surface.width, surface.height, line, scale);
            start();
        };
        const move = (event: PointerEvent) => {
            const rect = surface.getBoundingClientRect();
            target = (event.clientX - rect.left) * 2 / rect.width - 1;
        };
        const reset = () => { target = 0; };
        const observer = new ResizeObserver(resize);
        observer.observe(surface);
        observer.observe(rail);
        scene.addEventListener("pointermove", move);
        scene.addEventListener("pointerleave", reset);
        motion.addEventListener("change", start);
        document.addEventListener("visibilitychange", start);
        return () => {
            cancelAnimationFrame(animation);
            observer.disconnect();
            scene.removeEventListener("pointermove", move);
            scene.removeEventListener("pointerleave", reset);
            motion.removeEventListener("change", start);
            document.removeEventListener("visibilitychange", start);
        };
    }, [gallery]);
    return <canvas ref={canvas} className="beeftv-home-horizon" aria-hidden="true" />;
}
