import type { ReactNode } from "react";
import { Grid2X2, Wrench, X } from "lucide-react";
import { Link } from "react-router";

export function AtelierToolTabs({ title, canvasId, onClose, className = "", children }: {
    title: string;
    canvasId?: string;
    onClose: () => void;
    className?: string;
    children?: ReactNode;
}) {
    return <nav className={`tools-detail-tabs ${className}`} aria-label="画布与工具">
        <Link to={canvasId ? `/canvas/${encodeURIComponent(canvasId)}` : "/"}><Grid2X2 size={14} aria-hidden="true" />画布</Link>
        <span aria-current="page"><Wrench size={14} aria-hidden="true" />{title}
            <button type="button" aria-label={`关闭 ${title}`} onClick={onClose}><X size={14} aria-hidden="true" /></button>
        </span>
        {children}
    </nav>;
}
