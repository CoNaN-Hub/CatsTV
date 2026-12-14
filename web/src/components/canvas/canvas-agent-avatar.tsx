import { canvasGoalTaskAvatar } from "./canvas-agent-motion";
import type { AssistantGoalTask } from "@/services/api/agent-assistant";
import writerAvatar from "@/assets/agent-avatars/writer.png";
import directorAvatar from "@/assets/agent-avatars/director.png";
import visualAvatar from "@/assets/agent-avatars/visual.png";
import editorAvatar from "@/assets/agent-avatars/editor.png";
import soundAvatar from "@/assets/agent-avatars/sound.png";
import reviewerAvatar from "@/assets/agent-avatars/reviewer.png";
import type { GoalTaskRole, GoalTaskStatus } from "@/services/api/assistant-goal-team";
import "./canvas-agent-avatar.css";

const AVATARS = {
    writer: writerAvatar, director: directorAvatar, visual: visualAvatar, editor: editorAvatar,
    sound: soundAvatar, reviewer: reviewerAvatar, layout: visualAvatar, generalist: writerAvatar,
} satisfies Record<GoalTaskRole, string>;

export function AgentAvatar({ role, state, live, sourceTaskId, sourceProjectId }: {
    role: GoalTaskRole; state: GoalTaskStatus | "idle"; live?: boolean;
    sourceTaskId?: string; sourceProjectId?: string;
}) {
    return <span className="canvas-team-avatar" data-role={role} data-state={state}
        data-live={live || undefined} data-agent-source-id={sourceTaskId}
        data-agent-source-project-id={sourceProjectId} aria-hidden="true">
        <span className="canvas-team-pose">
            <span className="canvas-team-frame">
                <img src={AVATARS[role] ?? writerAvatar} width={64} height={16} alt="" draggable={false} />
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
