import { App, Dropdown, Input } from "antd";
import { Check, ChevronDown, Folder, Plus } from "lucide-react";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { Navigate, useNavigate } from "react-router";
import { WorkspaceRouteLoader } from "@/components/ui/aceternity/full-screen-loader";
import { AppModal } from "@/components/ui/product/app-modal";
import { readAssistantGenerationPreferences, removeAssistantGenerationPreferences, saveAssistantGenerationPreferences } from "@/lib/canvas/assistant-generation-preferences";
import { canvasWorkspaceProjectId, listCanvasWorkspaceProjectRoots } from "@/lib/canvas/canvas-workspace-project";
import type { LocalCreationProvider } from "@/services/api/local-creation";
import { isEmbeddedRuntime } from "@/lib/embedded-runtime";
import { saveAssistantInputDraft, type AssistantInputDraft } from "@/services/assistant-attachments";
import { createWorkspaceCanvasProject } from "@/services/workspace-project-repository";
import { useCanvasStore } from "@/stores/canvas/use-canvas-store";
import { CanvasAssistantSidebar } from "../canvas/canvas-assistant-sidebar";
import { useCanvasAssistant } from "../canvas/use-canvas-assistant";
import { prepareChatStart } from "./chat-start";

const ModelSettings = lazy(() => import("@/components/account-settings/account-settings-modal").then(m => ({ default: m.AccountSettingsModal })));

export default function ChatPage() {
    const hydrated = useCanvasStore(state => state.hydrated);
    if (isEmbeddedRuntime()) return <Navigate to="/" replace />;
    if (!hydrated) return <WorkspaceRouteLoader />;
    return <NewChat />;
}

function NewChat() {
    const assistant = useCanvasAssistant({ canvasId: "", initialOpen: false, observeHistory: true });
    const projects = useCanvasStore(state => state.projects);
    const roots = listCanvasWorkspaceProjectRoots(projects);
    const [selectedId, setSelectedId] = useState("");
    const selected = roots.find(root => canvasWorkspaceProjectId(root) === selectedId);
    const [newTitle, setNewTitle] = useState("");
    const [editing, setEditing] = useState<string>();
    const [settings, setSettings] = useState<{ section: "channels" | "canvas-features"; provider?: LocalCreationProvider }>();
    const [busy, setBusy] = useState(false);
    const pending = useRef(false);
    const mounted = useRef(false);
    const navigate = useNavigate();
    const { message } = App.useApp();
    useEffect(() => {
        mounted.current = true;
        return () => { mounted.current = false; };
    }, []);

    const submit = async (draft: AssistantInputDraft) => {
        if (pending.current) return;
        if (selectedId && !selected) {
            message.error("所选项目已不存在，请重新选择");
            return;
        }
        pending.current = true;
        setBusy(true);
        try {
            const title = selected ? selected.title || "未命名项目" : newTitle || Array.from(draft.text.trim().replace(/\s+/g, " ")).slice(0, 24).join("") || "新对话";
            const { id } = await createWorkspaceCanvasProject(title, selected?.projectId, undefined, selectedId || undefined);
            await saveAssistantInputDraft(id, draft);
            if (!mounted.current) return;
            saveAssistantGenerationPreferences(id, null, readAssistantGenerationPreferences("", null));
            removeAssistantGenerationPreferences("", null);
            navigate("/chat/" + encodeURIComponent(id), { state: { chatStart: prepareChatStart(id, draft) } });
        } catch (error) {
            message.error(error instanceof Error ? error.message : "未能新建对话，请重试");
        } finally {
            pending.current = false;
            setBusy(false);
        }
    };

    const controls = <div className="chat-start-controls">
        <Dropdown trigger={["click"]} placement="topLeft" disabled={busy}
            menu={{ selectedKeys: [selectedId], onClick: ({ key }) => { setSelectedId(key); setNewTitle(""); },
                items: [{ key: "", label: "自动新建项目" }, ...roots.map(root => ({
                    key: canvasWorkspaceProjectId(root),
                    icon: selected === root ? <Check size={15}/> : <Folder size={15}/>,
                    label: <span className="block max-w-52 truncate" title={root.title}>{root.title || "未命名项目"}</span>,
                }))] }}
            popupRender={menu => <div className="canvas-assistant-session-menu">{menu}</div>}>
            <button type="button" disabled={busy} aria-label="选择项目">
                <Folder size={16}/><span className="truncate">{(selected ? selected.title || "未命名项目" : newTitle) || "选择项目"}</span><ChevronDown size={14}/>
            </button>
        </Dropdown>
        <button type="button" disabled={busy} onClick={() => setEditing(newTitle)}><Plus size={16}/>新建项目</button>
        <span className="chat-start-hint" role="status">{busy ? "正在创建对话…" : selected ? "发送后在此项目中新建画布" : "首次发送时创建项目"}</span>
    </div>;

    const confirmTitle = () => {
        if (!editing?.trim()) return;
        setNewTitle(editing.trim());
        setSelectedId("");
        setEditing(undefined);
    };
    return <main className="chat-start flex h-full min-h-0 min-w-0">
        <CanvasAssistantSidebar assistant={assistant} chat chatStart={{ controls, busy, submit }} canvasTitle="新对话"
            dockable={false} readOnly={false} selectedNodeIds={[]} references={[]} onLocateNodes={() => {}} onRunProposal={() => {}}
            onOpenModelSettings={() => setSettings({ section: "channels" })}
            onOpenProviderSettings={provider => setSettings({ section: "canvas-features", provider })} />
        <AppModal open={editing !== undefined} title="新建项目" width={420} onCancel={() => setEditing(undefined)}
            okText="确定" cancelText="取消" okButtonProps={{ disabled: !editing?.trim() }} onOk={confirmTitle}>
            <Input autoFocus value={editing} maxLength={80} placeholder="项目名称" onChange={e => setEditing(e.target.value)}
                onPressEnter={e => { if (!e.nativeEvent.isComposing) confirmTitle(); }}/>
            <p className="mt-3 text-muted-foreground">发送第一条消息时创建项目和画布。</p>
        </AppModal>
        {settings && <Suspense fallback={null}><ModelSettings open initialSection={settings.section} initialProvider={settings.provider} onClose={() => setSettings(undefined)}/></Suspense>}
    </main>;
}
