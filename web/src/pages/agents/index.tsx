import { useQuery } from "@tanstack/react-query";
import { App, Button, Popconfirm } from "antd";
import { Copy, History, KeyRound, LoaderCircle, Plug, RefreshCw, Settings2, X } from "lucide-react";
import { useState } from "react";

import { AppModal } from "@/components/ui/product/app-modal";
import { useCopyText } from "@/hooks/use-copy-text";
import { connectAgentIntegration, createAgentClient, disconnectAgentIntegration, listAgentClients, revokeAgentClient, type AgentClientMode, type AgentClientRegistration } from "@/services/api/agent-clients";
import { ApiError } from "@/services/api/request";
import { useAppearanceStore } from "@/stores/use-appearance-store";

import { agentChoice, agentClientDisplayLabel, agentClientKindLabel, agentClientKinds, agentClientKindSummary, agentClientLastUsedLabel, agentClientModeLabel, agentClientModeSummary, agentIntegrationHint, type AgentChoice } from "./agent-client-presentation";
import { AgentConnectPanel } from "./agent-connect-panel";
import { AgentMark } from "./agent-mark";
import { RecentMCPCalls } from "./recent-mcp-calls";
import "./agents.css";

const names = (kind: AgentChoice) => kind === "other" ? "其他 Agent" : agentClientKindLabel(kind);
const modalStyles = { mask: { background: "rgb(0 0 0 / 48%)", backdropFilter: "none" }, container: { boxShadow: "none" } };
const panels = {
    manage: { title: "连接配置", icon: Settings2 },
    history: { title: "MCP 调用记录", icon: History },
    manual: { title: "手动配置", icon: KeyRound },
};
type Panel = keyof typeof panels;

export default function AgentConnections({ onClose }: { onClose: () => void }) {
    const { message } = App.useApp();
    const copyText = useCopyText();
    const brand = useAppearanceStore((state) => state.appearance.brandName);
    const [open, setOpen] = useState(true);
    const [selected, setSelected] = useState<AgentChoice>("workbuddy");
    const [panel, setPanel] = useState<Panel | null>(null);
    const [closingPanel, setClosingPanel] = useState(false);
    const [pending, setPending] = useState<"connect" | "disconnect" | "setup" | "detect" | null>(null);
    const [registration, setRegistration] = useState<Pick<AgentClientRegistration, "client" | "setup">>();
    const [chosenMode, setChosenMode] = useState<AgentClientMode>();
    const [error, setError] = useState("");
    const query = useQuery({
        queryKey: ["agent-clients"],
        queryFn: ({ signal }) => listAgentClients(signal),
        retry: false,
        refetchInterval: 5000,
    });
    const clients = query.data?.clients ?? [];
    const cli = query.data?.cli;
    const integration = query.data?.integrations?.find((item) => item.kind === selected);
    const manual = clients.filter((client) => agentChoice(client.kind) === selected && !(client.desktopIntegration && integration));
    const latest = clients.filter((client) => client.lastUsedAt).sort((a, b) => Date.parse(b.lastUsedAt!) - Date.parse(a.lastUsedAt!))[0];
    const name = names(selected);
    const busy = Boolean(pending);
    const dismissible = !busy && panel === null;
    const blocked = busy || !cli?.available || Boolean(query.error);
    const mode = chosenMode ?? integration?.mode ?? "read-write";
    const changed = Boolean(integration?.mode && mode !== integration.mode);
    const managed = integration?.connected || integration?.needsRetry;
    const ready = integration?.connected && !integration.needsRetry;
    const unavailable = query.error instanceof ApiError && (query.error.status === 403 || query.error.status === 404);
    const { title: panelTitle, icon: PanelIcon } = panels[panel ?? "manage"];

    function select(kind: AgentChoice) {
        if (selected === kind) return;
        setSelected(kind);
        setChosenMode(undefined);
        setError("");
    }

    function closePanel() {
        if (!busy) setClosingPanel(true);
    }

    function clearPanel() {
        setPanel(null);
        setClosingPanel(false);
        setRegistration(undefined);
    }

    async function perform(action: "connect" | "disconnect" | "detect" | "setup", id?: string) {
        if (busy) return;
        setPending(action);
        setError("");
        try {
            if (action === "detect") {
                const result = await query.refetch({ throwOnError: true });
                const found = result.data?.integrations?.find(item => item.kind === selected)?.detected;
                if (found) message.success(`已检测到 ${name}`);
                else if (integration) message.info(`尚未检测到 ${name}`);
                return;
            }
            if (action === "setup") {
                const { client, setup } = await createAgentClient({ kind: selected, mode });
                setRegistration({ client, setup });
                setPanel("manual");
                return;
            }
            if (action === "connect" && integration) {
                const { integration: updated } = await connectAgentIntegration(integration.kind, mode);
                if (!updated.connected || updated.needsRetry) throw new Error("配置未通过检查，请查看连接状态后重试。");
                message.success(`${name} 配置已写入并验证`);
            } else if (id) {
                await revokeAgentClient(id);
                message.success("已撤销手动连接");
            } else if (integration) {
                const result = await disconnectAgentIntegration(integration.kind);
                if (result.warning) message.info(result.warning);
                else message.success(`已断开 ${name}`);
            }
            if (!id) setChosenMode(undefined);
        } catch (cause) {
            const text = cause instanceof Error ? cause.message : "连接操作失败，请稍后重试。";
            if (id || panel) message.error(text);
            else setError(text);
        } finally {
            if (action !== "detect") await query.refetch();
            setPending(null);
        }
    }

    const status = query.isPending ? "正在检测本机连接…" : query.error ? "无法读取连接状态"
        : integration?.needsRetry ? "连接需要修复" : ready ? "本机连接已配置"
        : manual.some(item => item.lastUsedAt) ? "手动连接已验证" : manual.length ? "等待客户端连接" : "本机连接未开启";
    const hint = unavailable ? `请从本机 ${brand} 工作区管理连接。`
        : query.error ? "未能读取本机配置，请稍后重试。"
        : query.isPending ? "" : !cli?.available ? `缺少 ${brand} 命令行工具，无法生成连接配置。`
        : integration?.needsRetry ? "连接记录与本机配置不一致。请重新配置，或先断开旧连接。"
        : changed ? "点击「应用权限」后，新的权限才会生效。"
        : !integration ? "将生成的服务项合并到目标客户端的 mcpServers 中，再重启客户端。"
        : !integration.detected || (ready && !integration.skillInstalled) ? agentIntegrationHint(integration)
        : agentClientKindSummary(selected);
    const recheck = Boolean(query.error || (integration && !integration.detected));
    const primary = recheck ? "重新检测" : !integration ? "生成连接配置" : changed ? "应用权限"
        : integration.needsRetry ? "修复连接" : ready ? "重新配置" : "一键配置";

    return (
        <AppModal flush open={open} width="var(--workspace-panel-width)" className="mcp-dialog"
            title={<div className="mcp-title">连接 Agent<span>MCP</span></div>} footer={null}
            closeIcon={<X size={18} />} closable={{ "aria-label": "关闭 MCP", disabled: !dismissible }}
            keyboard={dismissible} mask={{ closable: dismissible }} onCancel={() => setOpen(false)} afterClose={onClose}
            styles={modalStyles}>
            <div className="mcp-content">
                <div className="mcp-layout">
                    <nav className="mcp-choices" aria-label="选择 Agent">
                        {agentClientKinds.map(kind =>
                            <button key={kind} data-agent-client-kind={kind} type="button" aria-pressed={selected === kind}
                                disabled={busy} onClick={() => select(kind)}>
                                <AgentMark kind={kind} />
                                <span>{names(kind)}{latest && agentChoice(latest.kind) === kind && <small>上次使用</small>}</span>
                            </button>
                        )}
                    </nav>
                    <section className="mcp-detail" aria-labelledby="mcp-title">
                        <div className="mcp-pair">
                            <AgentMark kind="brand" />
                            <span className="mcp-wire" data-ready={Boolean(ready)}><Plug size={16} aria-hidden /></span>
                            <AgentMark kind={selected} />
                        </div>
                        <h2 id="mcp-title">{selected === "other" ? "连接其他支持 MCP 的 Agent" : `在 ${name} 中使用 ${brand}`}</h2>
                        <p className="mcp-lead">{selected === "other" ? "为支持标准输入输出的 MCP 客户端生成专属连接配置。" :
                            "在对话中查看素材、调整画布和生成内容。"}</p>
                        <div className="mcp-options">
                            <span className="mcp-status" role="status" data-ready={Boolean(ready && !query.error)}>{status}</span>
                            {managed && <Popconfirm title={`断开 ${name} 的本机连接？`} okText="断开" cancelText="取消" onConfirm={() => perform("disconnect")}>
                                <button className="mcp-small" disabled={busy || Boolean(query.error)}>断开连接</button>
                            </Popconfirm>}
                            <label><input type="checkbox" checked={mode === "read-write"} disabled={blocked}
                                onChange={event => setChosenMode(event.target.checked ? "read-write" : "read-only")} />允许生成与编辑</label>
                        </div>
                        <div className="mcp-help">
                            <h3>{ready ? "客户端配置已就绪" : integration && !integration.detected ? "未检测到客户端" : "接入说明"}</h3>
                            {!blocked && !recheck && !ready && <p>{integration ? "一键配置会在本机添加 MCP 服务并检查配置。"
                                : "凭据仅显示一次，可在「查看配置」中撤销连接。"}</p>}
                            {hint && <p>{hint}</p>}
                            {mode === "read-only" && <p>只读模式下，Agent 只能查看画布和素材。</p>}
                            {ready && <p>保持 {brand} 运行，打开目标画布后即可让 Agent 继续项目。</p>}
                            {error && <p role="alert">{error}</p>}
                        </div>
                    </section>
                </div>
                <footer className="mcp-actions">
                    <button disabled={busy} aria-haspopup="dialog" onClick={() => setPanel("manage")}><Settings2 size={15} /><span>查看配置</span></button>
                    <button disabled={busy} aria-haspopup="dialog" onClick={() => setPanel("history")}><History size={15} /><span>调用记录</span></button>
                    <div className="mcp-main-actions">
                        <button className="mcp-secondary" disabled={!(ready || manual.length)} onClick={() =>
                            copyText(`请通过 ${brand} MCP 查看当前打开的画布，先概括已有素材和工作进度，再给出下一步建议。`, "已复制继续项目提示词")}>
                            <Copy size={15} /><span>复制继续项目提示词</span>
                        </button>
                        <button className="mcp-primary" disabled={busy || (!recheck && blocked)}
                            onClick={() => recheck ? perform("detect") : integration ? perform("connect") : perform("setup")}>
                            {busy ? <LoaderCircle className="animate-spin" size={16} /> : recheck ? <RefreshCw size={16} /> : <Plug size={16} />}
                            <span>{primary}</span>
                        </button>
                    </div>
                </footer>
            </div>
            <AppModal flush open={panel !== null && !closingPanel} className="mcp-panel"
                width={`min(${panel === "history" ? 680 : 520}px, calc(var(--workspace-panel-width) - 24px))`}
                title={<div className="mcp-title"><PanelIcon size={18} aria-hidden />{panelTitle}</div>} footer={null}
                closeIcon={<X size={18} />} closable={{ "aria-label": `关闭${panelTitle}`, disabled: busy }}
                keyboard={!busy} mask={{ closable: !busy }} onCancel={closePanel} afterClose={clearPanel} styles={modalStyles}>
                {panel === "history" && <RecentMCPCalls />}
                {panel === "manual" && (registration ?
                    <AgentConnectPanel registration={registration} onClose={closePanel}
                        verified={manual.some(item => item.id === registration.client.id && item.lastUsedAt)} />
                    : <div className="agent-connect-panel space-y-4">
                        <p className="text-sm">{agentClientModeSummary(mode)}</p>
                        <Button type="primary" loading={busy} disabled={blocked} onClick={() => perform("setup")}>生成连接配置</Button>
                    </div>)}
                {panel === "manage" && <div className="agent-detail-sections">
                    <section className="agent-detail-card">
                        <div className="agent-section-heading">
                            <h2><AgentMark kind={selected} />{name}</h2>
                            <span className="mcp-status" data-ready={Boolean(ready && !query.error)}>{status}</span>
                        </div>
                        {integration?.mode && <p>当前权限　{agentClientModeLabel(integration.mode)}</p>}
                        {hint && <p>{hint}</p>}
                    </section>
                    <section className="agent-detail-card">
                        <div className="agent-section-heading">
                            <h2>手动连接</h2>
                            <Button size="small" disabled={blocked} onClick={() => setPanel("manual")}>手动配置</Button>
                        </div>
                        {manual.map(client => <div className="agent-detail-row" key={client.id}>
                            <div><p className="agent-registration-name">{agentClientDisplayLabel(client)}</p>
                                {agentClientModeLabel(client.mode)} · {agentClientLastUsedLabel(client.lastUsedAt)}</div>
                            <Popconfirm title="撤销这条手动连接？" okText="撤销" cancelText="取消" onConfirm={() => perform("disconnect", client.id)}>
                                <Button size="small" disabled={busy}>撤销</Button>
                            </Popconfirm>
                        </div>)}
                        {!manual.length && !query.error && !query.isPending && <p>暂无手动连接</p>}
                    </section>
                    {cli?.available && <section className="agent-detail-card">
                        <div className="agent-section-heading"><h2>命令行工具</h2>
                            <Button size="small" onClick={() => copyText(cli.installCommand)}>复制安装命令</Button>
                        </div>
                        <pre>{cli.installCommand}</pre>
                    </section>}
                </div>}
            </AppModal>
        </AppModal>
    );
}
