// Mirrors the bundle's JSON contracts only. The editor runs in its own frame.
export type SkillId = "trumanmap-director" | "scene-designer" | "acting-director" | "cinematography" | "previs-reviewer" | "video-director";
export type Stage = { id: string; label?: string; props: string[]; marks?: { who: string; at: number[] }[] };
type Actor = { name: string; role?: string };
type Action = { who: string; do: string; at: number; seconds: number; to?: string; face?: string; line?: string };
type Camera = { who?: string; size: string; angle: string; move: string; side?: string };
type Shot = Camera & { start: number; seconds: number; line?: string };

export type Plan = {
    version: 1;
    title: string;
    setting: string;
    format: string;
    duration: number;
    cast: Actor[];
    actions: Action[];
    shots: Shot[];
};

export type Scene = {
    version: 1;
    stageId: string;
    setting: string;
    blocking: { who: string; start: string; route: string; support: string; at?: number[] }[];
    props: string[];
    missing: string[];
    cameraLane: string;
};
export type Acting = {
    version: 1;
    cast: Actor[];
    actions: Action[];
    cues: { who: string; at: number; seconds: number; beat: string; detail: string }[];
};
export type Cinematography = {
    version: 1;
    shots: Shot[];
    coverage: { shot: number; purpose: string; staging: string; watch: string }[];
};
export type Prepared = { version: 1; plan: Plan; scene?: Scene; acting?: Acting; cinematography?: Cinematography };

export type Review = {
    version: 1;
    status: "pass" | "unverified" | "revise";
    issues: {
        shot: number;
        frame: number;
        owner: Exclude<SkillId, "previs-reviewer" | "video-director"> | "host";
        problem: string;
        fix: string;
    }[];
    unchecked: string[];
};

type Dialogue = { speaker: string; text: string };
type Reference = { id: string; kind: string; target: string };
export type Drafts = {
    source?: "local" | "model";
    version: 1;
    format: string;
    mode: "draft";
    review: Review;
    shots: {
        shot: number;
        start: number;
        seconds: number;
        prompt: string;
        camera: Camera;
        actions: (Action & { sourceOffset: number; sourceSeconds: number })[];
        dialogue: Dialogue | null;
        continuityIn: string;
        continuityOut: string;
        references: Reference[];
        context: Reference[];
    }[];
    subtitles: (Dialogue & {shot: number; start: number; end: number})[];
};

export type RunOptions = {
    canvasId?: string;
    model: string;
    visionModel?: string;
    images?: string[];
    stages?: Stage[];
    signal: AbortSignal;
    progress: (message: string) => void;
};
export type Media = {
    fps: number;
    actualDuration: number;
    evidence: unknown[];
    notes: string[];
    frames: { shot: number; frame: number; url: string }[];
    assets: { id: string; kind: string; shot?: number; label?: string }[];
    style?: string;
};
export type Change = {
    scope: "camera" | "acting" | "scene" | "plan";
    shots: number[];
    lockedShots: number[];
    direction: string;
    script: string;
};

export type SkillRequest = {
    id: SkillId;
    instructions: string;
    schema: unknown;
    input: Record<string, unknown>;
    attempt: number;
    feedback: {path: string; message: string}[];
    signal: AbortSignal;
};
