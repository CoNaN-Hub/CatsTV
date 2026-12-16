import { Plus } from "lucide-react";
import { useMemo, useRef, type CSSProperties, type RefObject } from "react";
import { Link } from "react-router";

import type { CanvasLibrarySummary } from "@/services/api/workspace-data";
import { useInterfaceLanguage } from "@/stores/use-interface-language";
import { HomeCover, folderCovers } from "./home-preview";

type GalleryProps = {
    gallery: RefObject<HTMLDivElement | null>;
    projects: CanvasLibrarySummary[];
    selected: number;
    disabled: boolean;
    onSelect: (id: string) => void;
};

const widths = [104, 83, 73, 63, 55, 49];
const offsets = [0, 105, 196, 278, 347, 411];
function placement(index: number): CSSProperties {
    const distance = Math.min(Math.abs(index), widths.length - 1);
    return {
        "--x": Math.sign(index) * offsets[distance],
        "--scale": widths[distance] / widths[0],
        "--fade": 1 - distance * .11,
    } as CSSProperties;
}

export const blankCanvas = "/canvas?mode=new";

export function RecentCanvases({ gallery, projects, selected, disabled, onSelect }: GalleryProps) {
    const english = useInterfaceLanguage(state => state.language === "en-US");
    const newCanvas = english ? "New blank canvas" : "新建空白画布";
    const covers = useMemo(() => projects.map(folderCovers), [projects]);
    const swipe = useRef<number | null>(null);
    const didSwipe = useRef(false);
    const wheel = useRef({ sum: 0, last: 0 });
    const select = (index: number, focus = false) => {
        if (disabled || !projects[index]) return;
        onSelect(projects[index].id);
        if (focus) gallery.current?.querySelector<HTMLButtonElement>(`button[data-index="${index}"]`)?.focus({ preventScroll: true });
    };

    return <div className="catstv-home-gallery" ref={gallery}>
        {projects.length > 0 && <Link className="catstv-home-gallery-label" to="/project">{english ? "Recent projects" : "最近项目"}</Link>}
        <div className="catstv-home-thumbnails" role="group" aria-label={english ? "Recent canvases" : "最近画布"}
            onKeyDown={event => {
                const index = { ArrowLeft: selected + 1, ArrowRight: selected - 1, Home: projects.length - 1, End: 0 }[event.key];
                if (typeof index !== "number") return;
                event.preventDefault();
                select(index, true);
            }}
            onWheel={event => {
                if (Math.abs(event.deltaX) <= Math.abs(event.deltaY)) return;
                const state = wheel.current;
                if (event.timeStamp - state.last > 160) state.sum = 0;
                state.last = event.timeStamp;
                if (state.sum === Infinity) return;
                state.sum += event.deltaX;
                if (Math.abs(state.sum) < 28) return;
                select(selected - Math.sign(state.sum));
                state.sum = Infinity;
            }}
            onPointerDown={event => { swipe.current = event.clientX; didSwipe.current = false; }}
            onClickCapture={event => {
                if (!didSwipe.current || !event.detail) return;
                event.preventDefault();
                event.stopPropagation();
            }}
            onPointerCancel={() => { swipe.current = null; }}
            onPointerUp={event => {
                const dx = event.clientX - (swipe.current ?? event.clientX);
                swipe.current = null;
                if (Math.abs(dx) > 30) {
                    didSwipe.current = true;
                    select(selected + Math.sign(dx));
                }
            }}>
            {projects.map((project, index) => {
                const position = selected - index;
                if (Math.abs(position) > 5) return null;
                const title = project.title || (english ? "Untitled canvas" : "未命名画布");
                return <button type="button" key={project.id} className="catstv-home-thumbnail"
                    aria-pressed={position === 0} aria-label={title} data-label={title} data-index={index}
                    tabIndex={position ? -1 : 0} disabled={disabled} style={placement(position)}
                    onClick={() => select(index)}>
                    <span className="catstv-home-folder">
                        <span className="catstv-home-folder-art">{covers[index].map((sources, i) =>
                            <span key={i}><HomeCover id={project.id} sources={sources} /></span>)}</span>
                    </span>
                </button>;
            })}
            {selected < 5 && <Link className="catstv-home-thumbnail catstv-home-blank-tile" to={blankCanvas}
                style={placement(selected + 1)} aria-label={newCanvas} data-label={newCanvas}>
                <span><Plus size={13} strokeWidth={2} aria-hidden="true" /></span>
            </Link>}
        </div>
    </div>;
}
