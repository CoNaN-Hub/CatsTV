import { useId } from "react";
import { Check } from "lucide-react";
import { AgentAvatar } from "@/components/canvas/canvas-agent-avatar";
import "./super-agent-avatar.css";

/** Shared pixel grid for the launcher, conversation title and welcome scene. */
export function SuperAgentAvatar({ size = 30 }: { size?: number }) {
    const id = useId().replace(/:/g, "");
    return <svg className="super-agent-face" aria-hidden="true" width={size} height={size} viewBox="0 0 16 16" shapeRendering="crispEdges">
        <defs>
            <linearGradient id={id} x1=".22" x2=".86" y1=".88" y2=".2">
                <stop stopColor="#ffafbc"/><stop offset=".46" stopColor="#ffdfa9"/><stop offset="1" stopColor="#d8f17f"/>
            </linearGradient>
            <linearGradient id={id + "s"} x2="1" y2=".12">
                <stop stopColor="#ffb4bf"/><stop offset=".54" stopColor="#d1bde8"/><stop offset="1" stopColor="#8ac6f5"/>
            </linearGradient>
        </defs>
        <path fill={`url(#${id})`} d="M1 9h1V7h1V6h2V5h6v1h2v1h1v2h1v5h-1v1H2v-1H1z"/>
        <path fill={`url(#${id}s)`} d="M1 11h3v1h5v-1h3v-1h3v4h-1v2h-3v-1H5v1H2v-2H1z"/>
        <path fill="#66598e" opacity=".27" d="M1 9h1v4h2v1h8v-1h2V9h1v5h-1v1H2v-1H1z"/>
        <path fill="#fff" opacity=".45" d="M3 7h2V6h3v1H6v1H3z"/>
        <g className="super-agent-eyes">
            <path fill="#fff7f9" d="M3 9h1V8h3v4H3zm6 0h1V8h2v1h1v3H9z"/>
            <path fill="#503d60" d="M5 9h2v2H5zm6 0h2v2h-2z"/>
        </g>
        <g className="super-agent-crown">
            <path fill="#ffbf27" d="M4 1h1v1h2V1h2v1h2V1h1v3H4z"/>
            <path fill="#f29424" d="M5 4h6v1H5z"/><path fill="#ff617c" d="M7 2h2v1H7z"/>
        </g>
    </svg>;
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
