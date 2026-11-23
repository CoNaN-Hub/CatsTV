export type AssistantMode = "chat" | "super";
export type GoalTaskRole = "writer" | "director" | "visual" | "editor" | "sound" | "reviewer";
export type GoalTaskStatus = "pending" | "running" | "reviewing" | "revising" | "completed" | "failed" | "blocked" | "cancelled";

export type GoalRevision = { sourceTurnId: string; taskIds: string[]; editedNode?: { nodeId: string; taskId: string } };
export type GoalReview = { version: number; approved: boolean; feedback: string };

export type GoalTask = {
    id: string;
    role: GoalTaskRole;
    title: string;
    instruction: string;
    dependsOn: string[];
    round?: number;
    version?: number;
    dependencyVersions?: Record<string, number>;
    reviewHistory?: GoalReview[];
    reworkReason?: "requested" | "dependency_changed" | "review_feedback";
    status: GoalTaskStatus;
    output?: string;
    error?: string;
};

export type GoalTeam = {
    sourceTurnId?: string;
    nodeBindings?: Array<{ nodeId: string; taskId: string; version: number }>;
    goal: string;
    status: "running" | "completed" | "failed" | "cancelled";
    tasks: GoalTask[];
};
