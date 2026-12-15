import { App, Dropdown } from "antd";
import { ArrowUpRight, Captions, Check, ChevronDown, Film, Image, LayoutGrid, Music2, Plus } from "lucide-react";
import { useRef, useState } from "react";
import { useNavigate } from "react-router";
import { createWorkspaceCanvasProject } from "@/services/workspace-project-repository";
import { useCanvasStore, type CanvasProject } from "@/stores/canvas/use-canvas-store";
import { SuperAgentAvatar } from "../canvas/super-agent-avatar";

export function useNewChatCanvas() {
    const navigate = useNavigate();
    const { message } = App.useApp();
    const [creating, setCreating] = useState(false);
    const pending = useRef(false);
    const create = async () => {
        if (pending.current) return;
        pending.current = true;
        setCreating(true);
        try {
            const { id } = await createWorkspaceCanvasProject("Chat");
            navigate("/chat/" + encodeURIComponent(id));
        } catch (error) {
            message.error(error instanceof Error ? error.message : "未能新建对话画布");
        } finally {
            pending.current = false;
            setCreating(false);
        }
    };
    return { creating, create };
}

function canvasName(project: CanvasProject) {
    return [project.title, project.canvasTitle].filter(Boolean).join(" · ") || "未命名画布";
}

export function ChatCanvasMenu({ canvasId, onOpen, disabled, readOnly }: {
    canvasId: string;
    onOpen?: () => void;
    disabled: boolean;
    readOnly: boolean;
}) {
    const projects = useCanvasStore(state => state.projects);
    const current = projects.find(project => project.id === canvasId);
    const navigate = useNavigate();
    const { creating, create } = useNewChatCanvas();
    return <div className="chat-canvas-switch">
        <Dropdown disabled={disabled || creating} trigger={["click"]} placement="bottomRight"
            popupRender={menu => <div className="canvas-assistant-session-menu" data-canvas-keyboard-scope>{menu}</div>}
            menu={{ items: [
                { key: "create", icon: <Plus size={15}/>, label: "新建对话画布", disabled: readOnly, onClick: create },
                { type: "divider" },
                ...projects.map(project => ({
                    key: "canvas:" + project.id,
                    label: <span className="block max-w-52 truncate" title={canvasName(project)}>{canvasName(project)}</span>,
                    icon: project.id === canvasId ? <Check size={15}/> : <LayoutGrid size={15}/>,
                    onClick: () => navigate("/chat/" + encodeURIComponent(project.id) + (readOnly ? "?readonly=1" : "")),
                })),
            ] }}>
            <button type="button" aria-label="切换对话画布" title="切换对话画布">
                <LayoutGrid size={14}/><span>{current ? canvasName(current) : "当前画布"}</span><ChevronDown size={13}/>
            </button>
        </Dropdown>
        <button type="button" title="打开画布" aria-label="打开画布" onClick={onOpen} disabled={disabled || creating}><ArrowUpRight size={17}/></button>
    </div>;
}

const ideas = [
    { icon: Captions, label: "写脚本", text: "帮我写一段 15 秒的产品短片脚本，主角是" },
    { icon: Image, label: "设计海报", text: "先写一句海报文案，再生成一张竖版海报，主题是" },
    { icon: Film, label: "制作短片", text: "根据画布里的素材制作一条带旁白的短片，想要的风格是" },
    { icon: Music2, label: "生成配音", text: "用自然、轻松的声音，为下面这段文字生成一条旁白。\n" },
];

export function ChatWelcome({ onPrompt, disabled }: { onPrompt: (prompt: string) => void; disabled: boolean }) {
    return <div className="chat-welcome">
        <SuperAgentAvatar size={42}/>
        <h1>今天想创作什么？</h1>
        <div className="chat-ideas">
            {ideas.map(({ icon: Icon, label, text }) => <button key={label} type="button" disabled={disabled} onClick={() => onPrompt(text)}>
                <Icon size={16} strokeWidth={1.7}/>{label}
            </button>)}
        </div>
    </div>;
}

export function ChatCanvasDivider() {
    function resize(handle: HTMLButtonElement, x: number) {
        const host = handle.parentElement;
        if (!host) return;
        const bounds = host.getBoundingClientRect();
        host.style.setProperty("--chat-pane-width", Math.round(x - bounds.left) + "px");
    }
    return <button type="button" className="chat-canvas-divider" aria-label="调整对话和画布宽度" title="拖动调整宽度，双击复位"
        onPointerDown={event => {
            if (event.button === 0) event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={event => {
            if (event.currentTarget.hasPointerCapture(event.pointerId)) resize(event.currentTarget, event.clientX);
        }}
        onDoubleClick={event => event.currentTarget.parentElement?.style.removeProperty("--chat-pane-width")}
        onKeyDown={event => {
            if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
            event.preventDefault();
            event.stopPropagation();
            resize(event.currentTarget, event.currentTarget.getBoundingClientRect().left + 4 + (event.key === "ArrowLeft" ? -24 : 24));
        }} />;
}
