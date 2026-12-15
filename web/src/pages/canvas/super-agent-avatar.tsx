import { Check } from "lucide-react";
import { AgentAvatar } from "@/components/canvas/canvas-agent-avatar";
import "./super-agent-avatar.css";

export function SuperAgentAvatar({ size = 30, working = false }: { size?: number; working?: boolean }) {
    return <AgentAvatar role="super" state={working ? "running" : "idle"} live={working} size={size}/>;
}

export function SuperAgentWelcome() {
    return <div className="canvas-assistant-empty super-agent-welcome">
        <div className="super-agent-scene" aria-hidden="true">
            <SuperAgentAvatar size={32}/>
            <div className="super-agent-thought"><i/><i/><i/></div>
            <svg width="140" height="98" viewBox="0 0 140 98" className="super-agent-branches" fill="none" stroke="currentColor">
                <path d="M0 43C0 22 70 24 70 0V43M70 0C70 24 140 22 140 43"/>
                <path className="super-agent-reunion" strokeDasharray="3 3" d="M0 57C0 79 70 74 70 98M70 57V98M140 57C140 79 70 74 70 98"/>
            </svg>
            <div className="super-agent-crew">
                {(["writer", "editor", "visual"] as const).map((role, i) =>
                    <span key={role}><AgentAvatar role={role} state="idle"/><b>{i === 2 ? "?" : <Check size={11} strokeWidth={3}/>}</b></span>)}
            </div>
            <div className="super-agent-reunion"><AgentAvatar role="reviewer" state="idle"/></div>
        </div>
        <h3>Super Agent</h3>
        <p>直接说你的需求，Super Agent 会接着对话和画布里的内容做下去。</p>
    </div>;
}
