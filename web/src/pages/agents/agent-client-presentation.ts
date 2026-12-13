import { PRODUCT_NAME } from "@/lib/product-brand";
import type { AgentClient, AgentClientKind, AgentClientMode, AgentClientSetup, AgentIntegration, AgentIntegrationKind } from "@/services/api/agent-clients";

export const agentClientKinds = ["workbuddy", "codex", "antigravity", "claude", "other"] as const satisfies readonly AgentClientKind[];
export type AgentChoice = typeof agentClientKinds[number];

export function agentChoice(kind: AgentClientKind): AgentChoice {
    return kind === "cursor" || kind === "claude-desktop" ? "other" : kind;
}

const kindLabels: Record<AgentClientKind, string> = {
    workbuddy: "WorkBuddy",
    antigravity: "Antigravity",
    codex: "Codex",
    claude: "Claude Code",
    "claude-desktop": "Claude Desktop",
    cursor: "Cursor",
    other: "其他 MCP 客户端",
};

const kindSummaries: Record<AgentClientKind, string> = {
    workbuddy: `重新打开 WorkBuddy，在自定义连接器里确认信任并启用 ${PRODUCT_NAME}。`,
    antigravity: `重新打开 Antigravity，在 MCP 服务器列表中启用 ${PRODUCT_NAME}。`,
    codex: `重新打开 Codex，在 MCP 服务器列表里确认 ${PRODUCT_NAME} 已启用。`,
    claude: `重新打开 Claude Code，输入 /mcp 查看 ${PRODUCT_NAME} 的连接状态。`,
    "claude-desktop": "在 Claude 桌面应用里连接。",
    cursor: "在 Cursor 的配置里连接。",
    other: "支持 MCP 的工具都能连。",
};

const modeLabels: Record<AgentClientMode, string> = {
    "read-only": "只读连接",
    "read-write": "全部创作工具",
};

const modeSummaries: Record<AgentClientMode, string> = {
    "read-only": "只允许查看画布和素材。需要生成与编辑时可更改权限并重新连接。",
    "read-write": `可使用 ${PRODUCT_NAME} 的全部创作工具，操作审批由连接的 Agent 负责。`,
};

export function agentClientKindLabel(kind: AgentClientKind | string) {
    return kindLabels[kind as AgentClientKind] || "其他 MCP 客户端";
}

export function agentClientKindSummary(kind: AgentClientKind) {
    return kindSummaries[kind];
}

export function agentClientModeLabel(mode: AgentClientMode | string) {
    return modeLabels[mode as AgentClientMode] || modeLabels["read-only"];
}

export function agentClientModeSummary(mode: AgentClientMode) {
    return modeSummaries[mode];
}

export type AgentClientSetupBlock = {
    /** 待粘贴的整段内容；凭证只存在于这里，页面不再单独展示。 */
    text: string;
    format: "command" | "json";
    instruction: string;
};

const COMMAND_INSTRUCTION = `粘贴到终端运行；Windows 请使用 PowerShell。连接时请保持 ${PRODUCT_NAME} 开启。`;

const configInstructions: Record<AgentClientKind, string> = {
    workbuddy: "将生成的服务项合并到 ~/.workbuddy/mcp.json 里的 mcpServers，重启 WorkBuddy 后确认信任。",
    antigravity: "将生成的服务项合并到 ~/.gemini/config/mcp_config.json 里的 mcpServers，然后重启 Antigravity。",
    codex: "粘贴到你使用的工具的 MCP 配置文件里。",
    claude: "粘贴到你使用的工具的 MCP 配置文件里。",
    "claude-desktop": `打开 Claude Desktop 的设置 → 开发者 → 编辑配置，将生成的服务项合并到 mcpServers，保留已有服务，然后完全退出并重新打开 Claude。连接时请保持 ${PRODUCT_NAME} 开启。`,
    cursor: "粘贴到 ~/.cursor/mcp.json。",
    other: "粘贴到你使用的工具的 MCP 配置文件里。",
};

/**
 * codex / claude 给一条终端命令，cursor / other 给一段配置。
 * 后端只会给出其中一种；若与类型不一致，按实际给到的那一种展示，避免页面空白。
 */
export function agentClientSetupBlock(setup: AgentClientSetup | undefined): AgentClientSetupBlock | null {
    if (!setup) return null;
    const command = setup.command?.trim() || "";
    const json = setup.json?.trim() || "";
    const prefersCommand = setup.kind === "codex" || setup.kind === "claude";
    const text = prefersCommand ? command || json : json || command;
    if (!text) return null;
    const format: "command" | "json" = text === command ? "command" : "json";
    return { text, format, instruction: format === "command" ? COMMAND_INSTRUCTION : configInstructions[setup.kind] || configInstructions.other };
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** 最近使用：没用过要说没用过，不要显示一个假的时间。 */
export function agentClientLastUsedLabel(lastUsedAt: string | null | undefined, now: number = Date.now()) {
    if (!lastUsedAt) return "还没用过";
    const used = Date.parse(lastUsedAt);
    if (!Number.isFinite(used)) return "还没用过";
    const elapsed = now - used;
    if (elapsed < MINUTE) return "刚刚";
    if (elapsed < HOUR) return `${Math.floor(elapsed / MINUTE)} 分钟前`;
    if (elapsed < DAY) return `${Math.floor(elapsed / HOUR)} 小时前`;
    if (elapsed < 30 * DAY) return `${Math.floor(elapsed / DAY)} 天前`;
    return new Intl.DateTimeFormat("zh-CN", { year: "numeric", month: "long", day: "numeric" }).format(used);
}

export function agentClientDisplayLabel(client: AgentClient) {
    return client.label?.trim() || agentClientKindLabel(client.kind);
}

export function agentIntegrationKindLabel(kind: AgentIntegrationKind) {
    return kindLabels[kind];
}

/** 状态只说明本机事实：没检测到、已接入或还没接入。 */
export function agentIntegrationStatusLabel(integration: AgentIntegration) {
    if (integration.needsRetry) return "需要重试";
    if (integration.connected) return "已接入";
    return integration.detected ? "未接入" : "未检测到";
}

export type AgentIntegrationAction = "connect" | "disconnect" | "unavailable";

export function agentIntegrationAction(integration: AgentIntegration): AgentIntegrationAction {
    // A connected config can outlive the agent installation; always let the
    // user remove the managed configuration. Retry also starts by cleaning up.
    if (integration.needsRetry || integration.connected) return "disconnect";
    return integration.detected ? "connect" : "unavailable";
}

/** 一行说清接入会发生什么、未检测到该怎么办、断开能恢复什么。 */
export function agentIntegrationHint(integration: AgentIntegration) {
    const name = integration.name || agentIntegrationKindLabel(integration.kind);
    if (integration.needsRetry) return "上一次没有清理完连接。再点一次断开即可重试。";
    if (integration.kind === "workbuddy" || integration.kind === "antigravity") {
        if (!integration.detected) return "没有找到 " + name + " 的配置目录。请先在本机打开一次客户端，再重新检测。";
        return integration.connected ? agentClientKindSummary(integration.kind) : `将 ${PRODUCT_NAME} 添加到 ${name} 的 MCP 配置，其他服务保持不变。`;
    }
    if (integration.connected && !integration.detected) return `已接入，但这次没有检测到 ${name}。重新打开或重新安装 ${name} 后就会生效。`;
    if (!integration.detected) return `没有检测到 ${name} 的命令行。安装后打开一次，再回到这里。`;
    if (integration.connected && !integration.skillInstalled) return "已接入，但使用说明没有写入。请检查对应技能目录里是否已有同名内容。";
    if (integration.connected) return `已接入。打开 ${name} 就能使用 ${PRODUCT_NAME} 画布。`;
    return `接入后会在 ${name} 里添加 ${PRODUCT_NAME}，并装好一份画布使用说明。`;
}
