import { Button } from "antd";
import { MessageSquarePlus } from "lucide-react";
import { Navigate } from "react-router";
import { WorkspaceRouteLoader } from "@/components/ui/aceternity/full-screen-loader";
import { isEmbeddedRuntime } from "@/lib/embedded-runtime";
import { useCanvasStore } from "@/stores/canvas/use-canvas-store";
import { useNewChatCanvas } from "./chat-controls";

export default function ChatPage() {
    const hydrated = useCanvasStore(state => state.hydrated);
    const recent = useCanvasStore(state => state.projects.reduce<typeof state.projects[number] | undefined>(
        (latest, project) => !latest || project.updatedAt > latest.updatedAt ? project : latest, undefined));
    const { creating, create } = useNewChatCanvas();
    if (isEmbeddedRuntime()) return <Navigate to="/" replace />;
    if (!hydrated) return <WorkspaceRouteLoader />;
    if (recent && !creating) return <Navigate to={"/chat/" + encodeURIComponent(recent.id)} replace />;
    return <main className="flex h-full flex-col items-center justify-center gap-4">
        <h1 className="text-2xl font-semibold">开始第一次对话</h1>
        <p className="text-muted-foreground">用一张新画布保存这次对话和生成的作品。</p>
        <Button type="primary" size="large" loading={creating} onClick={create} icon={<MessageSquarePlus size={17}/>}>新建画布并开始</Button>
    </main>;
}
