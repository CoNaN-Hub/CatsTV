import type { ReactNode } from "react";
import { Button } from "antd";
import { ArrowLeft, PanelsTopLeft } from "lucide-react";
import { Link } from "react-router";
import { PageHeader } from "@/components/layout/workspace-page";

export function ToolHeader({ title, onBack, canvasId, children }: {
    title: string;
    onBack: () => void;
    canvasId?: string;
    children?: ReactNode;
}) {
    return <PageHeader title={title}
        leading={<Button type="text" aria-label="返回工具列表" title="返回工具列表" icon={<ArrowLeft size={17} aria-hidden />} onClick={onBack} />}
        actions={children || canvasId ? <>
            {children}
            {canvasId && <Link className="tools-return-canvas" to={`/canvas/${encodeURIComponent(canvasId)}`} aria-label="返回画布" title="返回画布">
                <PanelsTopLeft size={16} aria-hidden />
            </Link>}
        </> : undefined} />;
}
