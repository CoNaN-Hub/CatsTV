import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Button } from "antd";
import { FolderOpen, ImagePlus, Images, Upload, X } from "lucide-react";

import { AssetLibraryPickerModal } from "@/components/assets/asset-library-picker-modal";
import { AppModal } from "@/components/ui/product/app-modal";
import { ASSET_CATEGORY_LABELS } from "@/lib/asset-category";
import { createClientId } from "@/lib/client-id";
import { ownedResourceIdFromMediaRef } from "@/services/api/resources";
import { resolveImageUrl } from "@/services/image-storage";
import { useAssetStore } from "@/stores/use-asset-store";
import { TOOL_IMAGE_REFERENCE_LIMIT } from "./tool-image-ai-runtime";
import type { ToolSource } from "./tools-ai-contract";

export type ToolImageReferenceDraft = {
    id: string;
    source: ToolSource;
    preview: { url: string; name: string };
    objectUrl?: string;
};

export function ToolImageEditIngredients({ source, previewUrl, previewError, sourceControls, onChooseFile, onClearSource, onBrowseSource, references, onAdd, onRemove, onInsert, busy,
    primaryLabel = "原图", referenceLabel = "参考图", limit = TOOL_IMAGE_REFERENCE_LIMIT, intro }: {
    source?: ToolSource;
    previewUrl: string;
    previewError?: string;
    sourceControls?: ReactNode;
    onChooseFile?: (file: File) => void;
    onClearSource?: () => void;
    onBrowseSource?: () => void;
    primaryLabel?: string;
    referenceLabel?: string;
    limit?: number;
    intro?: ReactNode;
    references: readonly ToolImageReferenceDraft[];
    onAdd: (items: ToolImageReferenceDraft[]) => void;
    onRemove: (index: number) => void;
    onInsert: (slot: number) => void;
    busy: boolean;
}) {
    const assets = useAssetStore((state) => state.assets);
    const uploadRef = useRef<HTMLInputElement>(null);
    const localUrls = useRef(new Set<string>());
    const [pickerOpen, setPickerOpen] = useState(false);
    const [preview, setPreview] = useState<ToolImageReferenceDraft["preview"]>();
    const [notice, setNotice] = useState("");
    const remaining = limit - references.length;
    const canAdd = !busy && remaining > 0;

    const images = useMemo(() => assets.filter((asset) => asset.kind === "image").map((asset) => ({
        id: asset.id,
        title: asset.title,
        category: asset.category || "other",
        kindLabel: "图片",
        mediaKind: "image" as const,
        asset,
    })), [assets]);

    useEffect(() => {
        const urls = localUrls.current;
        return () => {
            urls.forEach((url) => URL.revokeObjectURL(url));
            urls.clear();
        };
    }, []);

    function addFiles(files: File[]) {
        if (!canAdd) return;
        const accepted = files.filter((file) => file.type.startsWith("image/") || /\.(png|jpe?g|webp|avif|gif|bmp|svg|heic|heif)$/i.test(file.name));
        setNotice(accepted.length > remaining
            ? `仅添加前 ${remaining} 张，${referenceLabel}最多 ${limit} 张。`
            : accepted.length < files.length ? "参考素材仅支持图片文件。" : "");
        onAdd(accepted.slice(0, remaining).map((file) => {
            const url = URL.createObjectURL(file);
            localUrls.current.add(url);
            return {
                id: createClientId(),
                source: { kind: "image", url, file, name: file.name },
                preview: { url, name: file.name },
                objectUrl: url,
            };
        }));
    }

    function removeReference(index: number) {
        const url = references[index]?.objectUrl;
        if (url) {
            URL.revokeObjectURL(url);
            localUrls.current.delete(url);
        }
        setNotice("");
        onRemove(index);
    }

    return <div className="tools-instruction-stage">
        {intro}
        <div className="tools-instruction-ingredients" role="group" aria-label="改图素材">
            <section className="tools-instruction-original" aria-label={primaryLabel}>
                <header className="tools-instruction-section-header">
                    <h2>{primaryLabel}</h2>
                    {source ? <span title={source.name}>{source.name}</span> : null}
                </header>
                <div className="tools-instruction-original-preview" onDragOver={(event) => {
                    if (event.dataTransfer.types.includes("Files")) event.preventDefault();
                }} onDrop={(event) => {
                    event.preventDefault();
                    if (!onChooseFile || busy) return;
                    const file = event.dataTransfer.files[0];
                    if (file) onChooseFile(file);
                }}>
                    {source && previewUrl ? (
                        <button className="tools-instruction-zoom" type="button" aria-label={`预览${primaryLabel}`} onClick={() => setPreview({ url: previewUrl, name: source.name })}>
                            <img src={previewUrl} alt={source.name} />
                        </button>
                    ) : !source && onBrowseSource ? (
                        <button type="button" className="tools-instruction-empty tools-instruction-add" disabled={busy} onClick={onBrowseSource}>
                            <Images size={25} aria-hidden="true" />
                            <strong>选择{primaryLabel}</strong>
                            <span>也可将图片拖到这里</span>
                        </button>
                    ) : (
                        <div className="tools-instruction-empty">
                            <Images size={25} aria-hidden="true" />
                            {previewError ? <span className="tools-error" role="alert">{previewError}</span> : <span>{source ? "正在读取原图" : "拖入一张原图"}</span>}
                        </div>
                    )}
                </div>
                <div className="tools-instruction-slot-footer">
                    {source ? <>
                        <Button size="small" disabled={busy} onClick={() => onInsert(1)} title={source.name}>@图片1</Button>
                        {onClearSource ? <Button size="small" type="text" aria-label={`移除${primaryLabel}`} title={`移除${primaryLabel}`} icon={<X size={15} />}
                            disabled={busy} onClick={onClearSource} /> : null}
                    </> : null}
                    {sourceControls}
                </div>
            </section>

            <section className="tools-instruction-reference" aria-label={referenceLabel} onDragOver={(event) => {
                if (canAdd) event.preventDefault();
            }} onDrop={(event) => {
                event.preventDefault();
                addFiles(Array.from(event.dataTransfer.files));
            }}>
                <header className="tools-instruction-section-header">
                    <h2>{referenceLabel}</h2>
                    <span>{references.length}/{limit}</span>
                </header>
                {references.length ? <ol className="tools-instruction-reference-grid">
                    {references.map((item, index) => {
                        const slot = index + 2;
                        return <li key={item.id}>
                            <button type="button" className="tools-instruction-reference-preview" aria-label={`预览${referenceLabel} ${index + 1}`}
                                onClick={() => setPreview(item.preview)}>
                                <img src={item.preview.url} alt={item.preview.name} />
                            </button>
                            <div className="tools-instruction-reference-actions">
                                <Button size="small" disabled={busy} onClick={() => onInsert(slot)} title={item.preview.name}>@图片{slot}</Button>
                                <Button size="small" type="text" aria-label={`移除${referenceLabel} ${index + 1}`} icon={<X size={15} />}
                                    disabled={busy} onClick={() => removeReference(index)} />
                            </div>
                        </li>;
                    })}
                </ol> : <button type="button" className="tools-instruction-empty tools-instruction-add" disabled={!canAdd} onClick={() => setPickerOpen(true)}>
                    <ImagePlus size={25} aria-hidden="true" />
                    <strong>选择{referenceLabel}</strong>
                    <span>可拖入最多 {limit} 张图片</span>
                </button>}
                <div className="tools-instruction-slot-footer">
                    <Button disabled={!canAdd} icon={<Upload size={16} />} onClick={() => uploadRef.current?.click()}>上传{referenceLabel}</Button>
                    <Button disabled={!canAdd} type="text" icon={<FolderOpen size={16} />} onClick={() => setPickerOpen(true)}>从素材库选{referenceLabel}</Button>
                    <input ref={uploadRef} type="file" hidden multiple={limit > 1} accept="image/*" aria-label={`选择本地${referenceLabel}`} onChange={(event) => {
                        addFiles(Array.from(event.currentTarget.files || []));
                        event.currentTarget.value = "";
                    }} />
                </div>
                {notice ? <p className="tools-error" role="status">{notice}</p> : null}
            </section>
        </div>

        {pickerOpen ? <AssetLibraryPickerModal open remoteLibrary remoteKind="image" mediaKinds={["image"]} multiple={false}
            title={`选择${referenceLabel}`} items={images} categoryLabels={ASSET_CATEGORY_LABELS} onClose={() => setPickerOpen(false)}
            onConfirm={async (_ids, [item]) => {
                const asset = item?.asset;
                if (asset?.kind !== "image") throw new Error("请选择图片素材。");
                const { storageKey, dataUrl, width, height } = asset.data;
                const url = await resolveImageUrl(storageKey, dataUrl);
                const previewUrl = await resolveImageUrl(storageKey, dataUrl, { renderable: true });
                if (!url || !previewUrl) throw new Error("所选图片没有可读取的原件。");
                onAdd([{
                    id: createClientId(),
                    source: { url, name: asset.title, kind: "image", width, height, resourceId: ownedResourceIdFromMediaRef(storageKey, url) || undefined },
                    preview: { url: previewUrl, name: asset.title },
                }]);
                setNotice("");
                setPickerOpen(false);
            }} /> : null}
        {preview ? <AppModal centered open title={preview.name} footer={null} onCancel={() => setPreview(undefined)} width={900}>
            <img className="tools-instruction-enlarged" src={preview.url} alt={preview.name} />
        </AppModal> : null}
    </div>;
}
