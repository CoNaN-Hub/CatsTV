import Antigravity from "@lobehub/icons/es/Antigravity/components/Color";
import ClaudeCode from "@lobehub/icons/es/ClaudeCode/components/Color";
import OpenAI from "@lobehub/icons/es/OpenAI/components/Mono";
import { LayoutGrid } from "lucide-react";
import { resolveEmbeddedAssetUrl } from "@/lib/embedded-runtime";
import type { AgentChoice } from "./agent-client-presentation";
import workbuddy from "./workbuddy.png";

export function AgentMark({ kind }: { kind: AgentChoice | "brand" }) {
    return <span className={`mcp-mark mcp-mark-${kind}`} aria-hidden>
        {kind === "brand" && <img src={resolveEmbeddedAssetUrl("/logo.svg")} alt="" draggable={false} />}
        {kind === "workbuddy" && <img src={workbuddy} alt="" draggable={false} />}
        {kind === "codex" && <OpenAI size="80%" />}
        {kind === "antigravity" && <Antigravity size="80%" />}
        {kind === "claude" && <ClaudeCode size="100%" />}
        {kind === "other" && <LayoutGrid size="67%" strokeWidth={1.6} />}
    </span>;
}
