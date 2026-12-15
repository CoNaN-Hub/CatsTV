import { canvasGoalTaskAvatar } from "./canvas-agent-motion";
import type { AssistantGoalTask } from "@/services/api/agent-assistant";
import superAvatar from "@/assets/agent-avatars/super.png";
import layoutAvatar from "@/assets/agent-avatars/layout.png";
import generalistAvatar from "@/assets/agent-avatars/generalist.png";
import writerAvatar from "@/assets/agent-avatars/writer.png";
import directorAvatar from "@/assets/agent-avatars/director.png";
import visualAvatar from "@/assets/agent-avatars/visual.png";
import editorAvatar from "@/assets/agent-avatars/editor.png";
import soundAvatar from "@/assets/agent-avatars/sound.png";
import reviewerAvatar from "@/assets/agent-avatars/reviewer.png";
import type { GoalTaskRole, GoalTaskStatus } from "@/services/api/assistant-goal-team";
import "./canvas-agent-avatar.css";

type AvatarRole = GoalTaskRole | "super";

const AVATARS = {
    super: superAvatar, layout: layoutAvatar, generalist: generalistAvatar,
    writer: writerAvatar, director: directorAvatar, visual: visualAvatar, editor: editorAvatar,
    sound: soundAvatar, reviewer: reviewerAvatar,
} satisfies Record<AvatarRole, string>;

export function AgentAvatar({ role, state, live, size, sourceTaskId, sourceProjectId }: {
    role: AvatarRole; state: GoalTaskStatus | "idle"; live?: boolean; size?: number;
    sourceTaskId?: string; sourceProjectId?: string;
}) {
    return <span className={role === "super" ? "canvas-team-avatar super-agent-face" : "canvas-team-avatar"}
        style={size ? { width: size, height: size } : undefined} data-role={role} data-state={state}
        data-live={live || undefined} data-agent-source-id={sourceTaskId}
        data-agent-source-project-id={sourceProjectId} aria-hidden="true">
        <span className="canvas-team-pose">
            <span className="canvas-team-frame">
                <img src={AVATARS[role] ?? generalistAvatar} width={512} height={64} alt="" draggable={false} />
            </span>
        </span>
    </span>;
}

const expertIcons: Record<string, GoalTaskRole> = {
    声音资料核对: "sound", 视觉参考核对: "visual", 叙事结构分析: "writer",
};

export function ProjectAgentAvatar({ task, owner = task }: { task: AssistantGoalTask; owner?: AssistantGoalTask }) {
    const specialty = owner.kind === "analysis" && Object.hasOwn(expertIcons, owner.title) ? expertIcons[owner.title] : undefined;
    return <span className="canvas-project-agent-avatar" aria-hidden="true">
        <AgentAvatar role={specialty ?? canvasGoalTaskAvatar(owner.kind)} state={task.status === "queued" ? "pending" : task.status}
            live={task.status === "running"} />
    </span>;
}
