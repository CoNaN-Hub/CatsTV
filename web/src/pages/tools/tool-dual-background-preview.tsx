import { Images, LoaderCircle } from "lucide-react";
import { useEffect, useRef, useState } from "react";

const modes = [
    { value: "result", label: "结果", alt: "透明抠图结果" },
    { value: "white", label: "白底原图", alt: "白底原图" },
    { value: "black", label: "黑底原图", alt: "黑底原图" },
    { value: "mask", label: "蒙版", alt: "透明度蒙版" },
] as const;
const backdrops = [
    { value: "checker", label: "棋盘格" },
    { value: "black", label: "黑" },
    { value: "white", label: "白" },
    { value: "gray", label: "灰" },
] as const;

export type DualPreviewTab = typeof modes[number]["value"];
export type DualPreviewImage = { url: string; width: number; height: number };
type View = { scale: number | null; x: number; y: number };
const fitted: View = { scale: null, x: 0, y: 0 };

export function DualBackgroundPreview({ image, tab, onTab, processing }: {
    image?: DualPreviewImage;
    tab: DualPreviewTab;
    onTab: (tab: DualPreviewTab) => void;
    processing: boolean;
}) {
    const stageRef = useRef<HTMLDivElement>(null);
    const pointer = useRef<{ id: number; x: number; y: number } | null>(null);
    const [view, setView] = useState<View>(fitted);
    const [stage, setStage] = useState({ width: 0, height: 0 });
    const [dragging, setDragging] = useState(false);
    const [backdrop, setBackdrop] = useState<typeof backdrops[number]["value"]>("checker");
    const scaleToFit = image && stage.width && stage.height ? Math.min(stage.width / image.width, stage.height / image.height) : 1;
    const scale = view.scale ?? scaleToFit;

    useEffect(() => {
        setView(fitted);
        pointer.current = null;
        setDragging(false);
    }, [image?.url, tab]);

    useEffect(() => {
        const node = stageRef.current;
        if (!node) return;
        const readSize = () => setStage({ width: node.clientWidth, height: node.clientHeight });
        const observer = new ResizeObserver(readSize);
        observer.observe(node);
        readSize();
        return () => observer.disconnect();
    }, []);

    useEffect(() => {
        const node = stageRef.current;
        if (!node || !image || processing) return;
        const zoom = (event: WheelEvent) => {
            event.preventDefault();
            const rect = node.getBoundingClientRect();
            const at = { x: event.clientX - rect.left - rect.width / 2, y: event.clientY - rect.top - rect.height / 2 };
            const intensity = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? rect.height : 1);
            const factor = Math.exp(-Math.max(-240, Math.min(240, intensity)) / 470);
            setView((previous) => {
                const oldScale = previous.scale ?? scaleToFit;
                const nextScale = Math.max(Math.min(scaleToFit, 0.05), Math.min(Math.max(scaleToFit, 16), oldScale * factor));
                const ratio = nextScale / oldScale;
                return { scale: nextScale, x: at.x + (previous.x - at.x) * ratio, y: at.y + (previous.y - at.y) * ratio };
            });
        };
        node.addEventListener("wheel", zoom, { passive: false });
        return () => node.removeEventListener("wheel", zoom);
    }, [image, processing, scaleToFit]);

    function stopDrag(id?: number) {
        if (id !== undefined && pointer.current?.id !== id) return;
        const active = pointer.current?.id;
        pointer.current = null;
        setDragging(false);
        if (active !== undefined && stageRef.current?.hasPointerCapture(active)) stageRef.current.releasePointerCapture(active);
    }

    const current = modes.find((mode) => mode.value === tab);
    return <section className="tools-dual-preview-panel" aria-label="双图预览">
        <div className="tools-dual-preview-bar">
            <div className="tools-dual-segment" role="group" aria-label="预览内容">
                {modes.map(({ value, label }) => <button key={value} type="button" aria-pressed={tab === value} onClick={() => onTab(value)}>{label}</button>)}
            </div>
            <div className="tools-dual-view-actions">
                <output aria-label="预览缩放比例">{image ? `${Math.round(scale * 100)}%` : "—"}</output>
                <button className="tools-dual-button" type="button" disabled={!image || processing}
                    onClick={() => setView({ scale: 1, x: 0, y: 0 })}>100%</button>
                <button className="tools-dual-button" type="button" disabled={!image || processing} onClick={() => setView(fitted)}>适应窗口</button>
            </div>
        </div>
        <div ref={stageRef} className="tools-dual-stage" data-backdrop={backdrop} data-image={Boolean(image)} data-dragging={dragging}
            tabIndex={image ? 0 : -1} aria-label="图片预览，滚轮缩放，左键拖动"
            onKeyDown={(event) => {
                if (event.key === "0") { event.preventDefault(); setView(fitted); }
                if (event.key === "Escape") stopDrag();
            }}
            onPointerDown={(event) => {
                if (!image || processing || event.button !== 0 || pointer.current) return;
                event.currentTarget.setPointerCapture(event.pointerId);
                event.currentTarget.focus({ preventScroll: true });
                pointer.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
                setDragging(true);
            }}
            onPointerMove={(event) => {
                const previous = pointer.current;
                if (previous?.id !== event.pointerId) return;
                if (!(event.buttons & 1)) { stopDrag(event.pointerId); return; }
                const dx = event.clientX - previous.x;
                const dy = event.clientY - previous.y;
                pointer.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
                setView((value) => ({ ...value, x: value.x + dx, y: value.y + dy }));
            }}
            onPointerUp={(event) => stopDrag(event.pointerId)}
            onPointerCancel={(event) => stopDrag(event.pointerId)}
            onLostPointerCapture={(event) => stopDrag(event.pointerId)}>
            {image ? <img src={image.url} alt={current?.alt || ""} draggable={false}
                style={{ width: image.width, height: image.height, transform: `translate(-50%, -50%) translate(${view.x}px, ${view.y}px) scale(${scale})` }} /> :
                <div className="tools-dual-stage-empty">
                    <Images size={34} aria-hidden="true" />
                    <h2>恢复素材的透明边缘</h2>
                    <p>添加同一素材的黑白双底图，保留烟雾、辉光与半透明细节。</p>
                    <p>两图只改变背景，主体颜色与位置需要一致。</p>
                </div>}
            {processing ? <div className="tools-dual-processing" role="status"><LoaderCircle size={18} />正在恢复透明度…</div> : null}
        </div>
        <div className="tools-dual-preview-bar">
            <span>滚轮缩放 · 左键拖动</span>
            <div className="tools-dual-segment" role="group" aria-label="预览底色">
                {backdrops.map(({ value, label }) => <button key={value} type="button" aria-pressed={backdrop === value}
                    onClick={() => setBackdrop(value)}>{label}</button>)}
            </div>
        </div>
    </section>;
}
