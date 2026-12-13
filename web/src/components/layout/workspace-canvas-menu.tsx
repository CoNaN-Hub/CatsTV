import { App, Dropdown, Input, Select } from "antd";
import { Copy, FolderPlus, MoreVertical, Pencil, Trash2 } from "lucide-react";
import { useId, useRef, useState } from "react";

import { AppModal } from "@/components/ui/product/app-modal";
import { duplicateWorkspaceCanvas, moveWorkspaceCanvas, renameWorkspaceCanvas } from "@/services/workspace-canvas-operations";

export type CanvasAction = {
    id: string;
    groupId: string;
    title: string;
    kind: "rename" | "move" | "delete";
};

export function WorkspaceCanvasMenu({ id, groupId, title, onAction }: Omit<CanvasAction, "kind"> & {
    onAction: (action: CanvasAction) => void;
}) {
    const { message } = App.useApp();
    const menuId = useId();
    const trigger = useRef<HTMLButtonElement>(null);
    const [open, setOpen] = useState(false);
    const [copying, setCopying] = useState(false);
    const duplicate = async () => {
        if (copying) return;
        setCopying(true);
        try {
            await duplicateWorkspaceCanvas(id, title);
            message.success("画布副本已创建");
        } catch (error) {
            message.error(error instanceof Error ? error.message : "复制画布失败");
        } finally {
            setCopying(false);
        }
    };
    return <Dropdown trigger={["click"]} placement="rightTop" autoFocus open={open} onOpenChange={setOpen}
        classNames={{ root: "workspace-canvas-menu" }}
        menu={{
            id: menuId,
            items: [
                { key: "rename", label: "重命名", icon: <Pencil size={15} aria-hidden /> },
                { key: "copy", label: "复制画布", icon: <Copy size={15} aria-hidden /> },
                { type: "divider" },
                { key: "move", label: "移动至…", icon: <FolderPlus size={15} aria-hidden /> },
                { type: "divider" },
                { key: "delete", label: "删除", danger: true, icon: <Trash2 size={15} aria-hidden /> },
            ],
            onClick: ({ key, domEvent }) => {
                domEvent.preventDefault();
                setOpen(false);
                trigger.current?.focus({ preventScroll: true });
                if (key === "copy") void duplicate();
                else if (key === "rename" || key === "move" || key === "delete") onAction({ id, groupId, title, kind: key });
            },
        }}>
        <button ref={trigger} type="button" className="workspace-project-tree-more" aria-label={`画布操作：${title}`}
            title="画布操作" aria-haspopup="menu" aria-expanded={open} aria-controls={open ? menuId : undefined}
            disabled={copying} aria-busy={copying}>
            <MoreVertical size={16} aria-hidden />
        </button>
    </Dropdown>;
}

export function WorkspaceCanvasEditDialog({ action, groups, onClose, onMoved }: {
    action: CanvasAction;
    groups: { id: string; root: { title: string } }[];
    onClose: () => void;
    onMoved: (id: string) => void;
}) {
    const { message } = App.useApp();
    const moving = action.kind === "move";
    const options = groups.filter(group => group.id !== action.groupId)
        .map(group => ({ value: group.id, label: group.root.title || "未命名项目" }));
    const [destination, setDestination] = useState<string | undefined>(options.length ? undefined : "");
    const [name, setName] = useState(moving ? "" : action.title);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState("");
    const busy = useRef(false);
    const valid = moving ? destination === "" ? Boolean(name.trim()) : Boolean(destination) : Boolean(name.trim() && name.trim() !== action.title);
    const confirm = async () => {
        if (!valid || busy.current) return;
        busy.current = true;
        setSaving(true);
        setError("");
        try {
            if (moving) {
                const id = await moveWorkspaceCanvas(action.id, destination ? { groupId: destination } : { newProjectTitle: name });
                onMoved(id);
            } else {
                await renameWorkspaceCanvas(action.id, name);
            }
            message.success(moving ? "画布已移动" : "画布已重命名");
            onClose();
        } catch (cause) {
            setError(cause instanceof Error ? cause.message : "保存失败，请稍后重试");
        } finally {
            busy.current = false;
            setSaving(false);
        }
    };
    return <AppModal open title={moving ? "移动画布" : "重命名画布"} width={376}
        okText={moving ? "移动" : "确定"} cancelText="取消" confirmLoading={saving} okButtonProps={{ disabled: !valid }}
        onOk={() => void confirm()} onCancel={() => { if (!busy.current) onClose(); }}>
        <div className="workspace-canvas-edit">
            {moving && <Select autoFocus={Boolean(options.length)} aria-label="目标项目" placeholder="选择目标项目" disabled={saving}
                value={destination} onChange={setDestination} showSearch={{ optionFilterProp: "label" }}
                options={[...options, { value: "", label: "新建项目" }]} />}
            {(!moving || destination === "") && <Input autoFocus aria-label={moving ? "项目名称" : "画布名称"}
                placeholder={moving ? "输入项目名称" : "输入画布名称"} value={name} maxLength={100} disabled={saving}
                onFocus={event => event.target.select()} onChange={event => setName(event.target.value)}
                onPressEnter={event => { if (!event.nativeEvent.isComposing) void confirm(); }} />}
            {error && <p role="alert">{error}</p>}
        </div>
    </AppModal>;
}
