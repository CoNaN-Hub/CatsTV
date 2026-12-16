import { useEffect, useRef, type RefObject } from "react";

import { makeHorizon } from "./horizon";

export function HomeHorizon({ gallery, selected }: { selected: string; gallery: RefObject<HTMLDivElement | null> }) {
    const canvas = useRef<HTMLCanvasElement>(null);
    const switchedAt = useRef(-Infinity);
    useEffect(() => { switchedAt.current = performance.now(); }, [selected]);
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
                const age = (now - switchedAt.current - 355) / 160;
                const pulse = motion.matches ? 0 : Math.exp(-age * age);
                context.putImageData(render(time, mouse, pulse), 0, 0);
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
            if (!width || !height || !rail.offsetHeight) return;
            // Limit work on ultra-wide monitors. The selected folder always settles at the center of the rail.
            const cell = Math.max(2, width / 900, height / 750);
            surface.width = Math.round(width / cell);
            surface.height = Math.round(height / cell);
            const bounds = rail.getBoundingClientRect();
            const scale = bounds.height / (29 * cell);
            const line = (bounds.top + bounds.height / 2 - top) / cell;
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
    return <canvas ref={canvas} className="catstv-home-horizon" aria-hidden="true" />;
}
