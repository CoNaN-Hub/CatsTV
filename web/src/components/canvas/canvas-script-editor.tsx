import { App, Button, Input, InputNumber, Popover, Radio, Select, Table } from "antd";
import type { ColumnsType } from "antd/es/table";
import { ChevronDown, ChevronUp, Columns3, Copy, Film, Image as ImageIcon, Link2, Plus, Search, Trash2 } from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";

import { StoryboardAssetsCell } from "@/components/canvas/storyboard-assets-cell";
import { CheckboxGroup } from "@/components/ui/base/checkbox";
import { createStoryboardRow } from "@/lib/canvas/canvas-project-domain";
import { applyAssetsToStoryboardRows, collectSelectedBindableAssetNodes } from "@/lib/canvas/canvas-storyboard-assets";
import { AppModal } from "@/components/ui/product/app-modal";
import { CopyStoryboard } from "./storyboard-sheet-cells";
import styles from "./storyboard-sheet.module.css";
import { STORYBOARD_COLUMNS, resolveStoryboardVisibleColumns } from "@/lib/canvas/canvas-storyboard-columns";
import type { CanvasNodeData, StoryboardColumn, StoryboardRow, StoryboardVideoInputMode } from "@/types/canvas";

const EMPTY_STORYBOARD_ROWS: StoryboardRow[] = [];

export function resolveStoryboardGenerationRowIds(filteredRows: StoryboardRow[], selectedIds: string[]): string[] {
    if (selectedIds.length > 0) return selectedIds;
    return filteredRows.map((row) => row.id);
}

export function storyboardEditorImageButtonLabel(
    videoInputMode: StoryboardVideoInputMode,
    selectedCount: number,
    filteredCount: number,
): string {
    const noun = videoInputMode === "keyframe" ? "首帧" : "分镜图";
    if (selectedCount > 0) return `生成${noun} (${selectedCount})`;
    if (filteredCount > 0) return `生成全部${noun} (${filteredCount})`;
    return `生成${noun}`;
}

export function storyboardEditorVideoButtonLabel(
    videoInputMode: StoryboardVideoInputMode,
    selectedCount: number,
    filteredCount: number,
): string {
    if (videoInputMode === "keyframe") {
        if (selectedCount > 0) return `确认首帧并生成 (${selectedCount})`;
        if (filteredCount > 0) return `确认首帧并生成全部 (${filteredCount})`;
        return "确认首帧并生成";
    }
    if (selectedCount > 0) return `生成视频 (${selectedCount})`;
    if (filteredCount > 0) return `生成全部视频 (${filteredCount})`;
    return "生成视频";
}

export function CanvasScriptEditor({
    node,
    nodes,
    selectedCanvasNodeIds,
    readOnly = false,
    open,
    onClose,
    onUpdateRows,
    onVisibleColumnsChange,
    onGenerateImages,
    onGenerateVideos,
    onVideoInputModeChange,
}: {
    node: CanvasNodeData | null;
    nodes: CanvasNodeData[];
    selectedCanvasNodeIds?: Iterable<string>;
    readOnly?: boolean;
    open: boolean;
    onClose: () => void;
    onUpdateRows: (rows: StoryboardRow[]) => void;
    onVisibleColumnsChange: (columns: StoryboardColumn[]) => void;
    onGenerateImages: (rowIds: string[]) => void;
    onGenerateVideos: (rowIds: string[]) => void;
    onVideoInputModeChange: (mode: StoryboardVideoInputMode) => void;
}) {
    const { message } = App.useApp();
    const [query, setQuery] = useState("");
    const [editing, setEditing] = useState<{ id: string; columns: StoryboardColumn[] }>();
    const [selectedIds, setSelectedIds] = useState<string[]>([]);
    useEffect(() => {
        setSelectedIds([]);
        setEditing(undefined);
        setQuery("");
    }, [node?.id, open]);
    const rows = node?.metadata?.storyboard?.rows || EMPTY_STORYBOARD_ROWS;
    const visibleColumns = editing?.columns ?? resolveStoryboardVisibleColumns(node?.metadata?.storyboard?.visibleColumns, rows, node?.metadata?.storyboardVisibleColumnsCustomized);
    const videoInputMode = node?.metadata?.storyboardVideoInputMode || "direct";
    const nodeById = useMemo(() => new Map(nodes.map((item) => [item.id, item])), [nodes]);
    const selectedBindableNodes = useMemo(
        () => collectSelectedBindableAssetNodes(nodes, selectedCanvasNodeIds),
        [nodes, selectedCanvasNodeIds],
    );
    const filteredRows = useMemo(() => {
        const keyword = query.trim().toLowerCase();
        return keyword
            ? rows.filter((row) => row.id === editing?.id || STORYBOARD_COLUMNS.some(({ value }) =>
                value === "assets"
                    ? row.assetBindings?.some(binding => nodeById.get(binding.nodeId)?.title?.toLowerCase().includes(keyword))
                    : String(row[value] ?? "").toLowerCase().includes(keyword)
            ))
            : rows;
    }, [nodeById, query, rows, editing?.id]);
    useEffect(() => {
        setSelectedIds((current) => {
            const next = current.filter((id) => rows.some((row) => row.id === id));
            return next.length === current.length && next.every((id, index) => id === current[index]) ? current : next;
        });
    }, [rows]);
    const targetRowIds = useMemo(
        () => resolveStoryboardGenerationRowIds(filteredRows, selectedIds),
        [filteredRows, selectedIds],
    );
    const updateRow = (rowId: string, patch: Partial<StoryboardRow>) => onUpdateRows(rows.map((row) => (row.id === rowId ? { ...row, ...patch } : row)));
    const moveRow = (rowId: string, direction: -1 | 1) => {
        const index = rows.findIndex((row) => row.id === rowId);
        const nextIndex = index + direction;
        if (index < 0 || nextIndex < 0 || nextIndex >= rows.length) return;
        const next = [...rows];
        [next[index], next[nextIndex]] = [next[nextIndex], next[index]];
        onUpdateRows(next.map((row, rowIndex) => ({ ...row, shotNumber: rowIndex + 1 })));
    };
    const duplicateRow = (row: StoryboardRow) => {
        const index = rows.findIndex((item) => item.id === row.id);
        const next = [...rows];
        next.splice(index + 1, 0, { ...row, id: `shot-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, imageNodeId: undefined, videoNodeId: undefined, status: "idle" });
        onUpdateRows(next.map((item, rowIndex) => ({ ...item, shotNumber: rowIndex + 1 })));
    };
    const removeRow = (rowId: string) => onUpdateRows(rows.filter((row) => row.id !== rowId).map((row, index) => ({ ...row, shotNumber: index + 1 })));
    const bindSelectedAssetsToTargetRows = () => {
        if (!selectedBindableNodes.length || !targetRowIds.length) return;
        const result = applyAssetsToStoryboardRows(rows, targetRowIds, selectedBindableNodes);
        onUpdateRows(result.rows);
        if (result.updatedShotNumbers.length === 1) {
            message?.success?.(`已将 ${selectedBindableNodes.length} 个素材关联到第 ${result.updatedShotNumbers[0]} 镜`);
        } else if (result.updatedShotNumbers.length > 1) {
            message?.success?.(`已将 ${selectedBindableNodes.length} 个素材关联到 ${result.updatedShotNumbers.length} 个镜头`);
        }
    };

    const columns: ColumnsType<StoryboardRow> = STORYBOARD_COLUMNS
        .filter((option) => visibleColumns.includes(option.value))
        .map((option) => ({
            title: option.label,
            dataIndex: option.value,
            key: option.value,
            width: option.value === "shotNumber" ? 58 : option.value === "durationSeconds" ? 104 : option.value === "assets" ? 196 : option.value === "plotDescription" || option.value === "dialogue" || option.value === "timeBeats" || option.value.endsWith("Prompt") ? 260 : 170,
            fixed: option.value === "shotNumber" ? ("left" as const) : undefined,
            render: (_: unknown, row: StoryboardRow) =>
                option.value === "shotNumber" ? (
                    <span className="font-semibold tabular-nums">{row.shotNumber}</span>
                ) : option.value === "durationSeconds" ? (
                    <InputNumber variant="borderless" aria-label={`第 ${row.shotNumber} 镜时长（秒）`} className="w-full" min={1} max={60} readOnly={readOnly} value={row.durationSeconds} suffix="秒" onChange={(value) => updateRow(row.id, { durationSeconds: Number(value) || 1 })} />
                ) : option.value === "assets" ? (
                    <StoryboardAssetsCell
                        compact
                        bindings={row.assetBindings || []}
                        nodes={nodes}
                        selectedCanvasNodeIds={selectedCanvasNodeIds}
                        onChange={readOnly ? undefined : (assetBindings) => updateRow(row.id, { assetBindings })}
                    />
                ) : option.value === "shotSize" ? (
                    <Select
                        variant="borderless" aria-label={`第 ${row.shotNumber} 镜景别`}
                        className="w-full"
                        disabled={readOnly}
                        value={row.shotSize || undefined}
                        placeholder="选择景别"
                        options={["特写", "近景", "中景", "全景", "远景"].map((value) => ({ value, label: value }))}
                        onChange={(shotSize) => updateRow(row.id, { shotSize })}
                    />
                ) : (
                    <Input.TextArea
                        variant="borderless" aria-label={`第 ${row.shotNumber} 镜${option.label}`}
                        autoSize={{ minRows: 1, maxRows: 9 }}
                        readOnly={readOnly}
                        value={String(row[option.value] || "")}
                        placeholder="—"
                        onFocus={() => setEditing({ id: row.id, columns: visibleColumns })}
                        onBlur={() => setEditing(undefined)}
                        onChange={(event) => updateRow(row.id, { [option.value]: event.target.value } as Partial<StoryboardRow>)}
                    />
                ),
        }));
    if (!readOnly) columns.push({
        title: "操作",
        key: "actions",
        dataIndex: "shotNumber",
        width: 144,
        fixed: "right" as const,
        render: (_: unknown, row: StoryboardRow) => (
            <div className="flex gap-1">
                <SmallButton title="上移" disabled={row.id === rows[0]?.id} onClick={() => moveRow(row.id, -1)}>
                    <ChevronUp className="size-3.5" />
                </SmallButton>
                <SmallButton title="下移" disabled={row.id === rows.at(-1)?.id} onClick={() => moveRow(row.id, 1)}>
                    <ChevronDown className="size-3.5" />
                </SmallButton>
                <SmallButton title="复制" disabled={readOnly} onClick={() => duplicateRow(row)}>
                    <Copy className="size-3.5" />
                </SmallButton>
                <SmallButton title="删除" disabled={readOnly} onClick={() => removeRow(row.id)}>
                    <Trash2 className="size-3.5" />
                </SmallButton>
            </div>
        ),
    });

    const copyRows = selectedIds.length ? rows.filter(row => selectedIds.includes(row.id)) : filteredRows;
    const total = Number(rows.reduce((sum, row) => sum + Number(row.durationSeconds || 0), 0).toFixed(2));
    return (
        <AppModal flush title={
            <div className={styles.editorTitle}>
                <strong title={node?.title}>{node?.title || "分镜表"}</strong>
                <span>{rows.length} 镜 · {total} 秒</span>
            </div>
        } open={open} onCancel={onClose} footer={null} width="min(1480px, calc(100vw - 40px))">
            <div className={styles.editorTools}>
                <Input style={{ width: 220 }} prefix={<Search size={15} />} allowClear placeholder="搜索镜头、台词或提示词" value={query} onChange={event => { setQuery(event.target.value); setSelectedIds([]); }} />
                {!readOnly && (
                    <Popover trigger="click" placement="bottomLeft" content={
                        <CheckboxGroup className={styles.columnPicker} options={STORYBOARD_COLUMNS} value={visibleColumns}
                            onChange={values => { if (values.length) onVisibleColumnsChange(values); }} />
                    }>
                        <Button icon={<Columns3 size={15} />}>显示列</Button>
                    </Popover>
                )}
                <CopyStoryboard rows={copyRows} columns={visibleColumns} nodes={nodes} label={selectedIds.length ? "复制选中镜头" : "复制当前表格"} />
                <span className="min-w-0 flex-1" />
                {!readOnly && selectedBindableNodes.length > 0 && targetRowIds.length > 0 && (
                    <Button icon={<Link2 size={15} />} onClick={bindSelectedAssetsToTargetRows}>
                        关联已选素材 ({selectedBindableNodes.length})
                    </Button>
                )}
                {!readOnly && <>
                    <Button icon={<Plus size={15} />} onClick={() => { setQuery(""); onUpdateRows([...rows, createStoryboardRow(rows.length + 1)]); }}>
                        新增镜头
                    </Button>
                    <Popover trigger="click" placement="bottomRight" content={
                        <div className="flex flex-col gap-3" data-canvas-keyboard-scope>
                            <Radio.Group value={videoInputMode} onChange={event => onVideoInputModeChange(event.target.value)}
                                options={[{ value: "direct", label: "直接生成" }, { value: "keyframe", label: "先做首帧" }]} />
                            <Button icon={<ImageIcon size={15} />} disabled={!targetRowIds.length} onClick={() => onGenerateImages(targetRowIds)}>
                                {storyboardEditorImageButtonLabel(videoInputMode, selectedIds.length, filteredRows.length)}
                            </Button>
                            <Button icon={<Film size={15} />} disabled={!targetRowIds.length} onClick={() => onGenerateVideos(targetRowIds)}>
                                {storyboardEditorVideoButtonLabel(videoInputMode, selectedIds.length, filteredRows.length)}
                            </Button>
                        </div>
                    }>
                        <Button icon={<Film size={15} />}>{selectedIds.length ? `生成选中镜头 (${selectedIds.length})` : "生成"}<ChevronDown size={14} /></Button>
                    </Popover>
                </>}
            </div>
            <div className={styles.editor}>
            <Table<StoryboardRow>
                rowKey="id"
                size="small"
                bordered
                sticky
                pagination={false}
                scroll={{ x: columns.reduce((sum, col) => sum + Number(col.width), readOnly ? 0 : 40), y: "max(140px, calc(80dvh - 196px))" }}
                dataSource={filteredRows}
                columns={columns}
                rowSelection={readOnly ? undefined : { selectedRowKeys: selectedIds, onChange: (keys) => setSelectedIds(keys.map(String)) }}
            />
            </div>
        </AppModal>
    );
}

function SmallButton({ title, children, onClick, disabled }: { title: string; children: ReactNode; onClick: () => void; disabled?: boolean }) {
    return (
        <button
            type="button"
            disabled={disabled}
            className="grid size-7 shrink-0 place-items-center rounded opacity-65 transition enabled:hover:bg-black/5 enabled:hover:opacity-100 disabled:cursor-not-allowed disabled:opacity-25 dark:enabled:hover:bg-white/10"
            title={title}
            onMouseDown={(event) => event.stopPropagation()}
            onClick={(event) => {
                event.stopPropagation();
                onClick();
            }}
        >
            {children}
        </button>
    );
}
