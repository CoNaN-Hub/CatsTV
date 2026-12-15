import { CollectionGrid, PaginationBar } from "@/components/layout/workspace-page";
import { WorkspaceErrorState, WorkspaceLoadingState, WorkspaceState } from "@/components/layout/workspace-state";
import { cn } from "@/lib/utils";
import { AssetCard, AssetsBatchBar, AssetsEmptyState } from "./assets-grid-cards";
import { AssetsLibraryModals } from "./assets-modals";
import type { AssetsPageController } from "./use-assets-page-controller";

export function buildAssetsCreateMenuItems(
    onUpload: () => void,
    onNewFolder: () => void,
    onUploadModel: () => void = () => undefined,
    onImportArchive: () => void = () => undefined,
) {
    return [
        { key: "image", label: "上传资产", onClick: onUpload },
        { key: "model", label: "上传 3D 模型", onClick: onUploadModel },
        { key: "import", label: "导入素材包", onClick: onImportArchive },
        { key: "folder", label: "新建文件夹", onClick: onNewFolder },
    ];
}

export function assetsCreateMenuItems(c: AssetsPageController) {
    return buildAssetsCreateMenuItems(
        () => c.assetUploadInputRef.current?.click(),
        () => { c.setFolderName(""); c.setFolderEditor("new"); },
        () => c.modelUploadInputRef.current?.click(),
        () => c.assetArchiveInputRef.current?.click(),
    );
}

export function AssetsLibraryFileInputs({ controller: c }: { controller: AssetsPageController }) {
    return (
        <>
            <input
                ref={c.assetUploadInputRef}
                type="file"
                accept="image/*,video/*,audio/*,.mp3,.wav,.m4a,.aac,.flac,.ogg"
                multiple
                className="hidden"
                onChange={(event) => {
                    const files = Array.from(event.currentTarget.files || []);
                    event.currentTarget.value = "";
                    if (!files.length) return;
                    const folder = c.sourceTab === "personal" && c.folderFilter !== "all" && c.folderFilter !== "uncategorized" ? c.folderFilter : "";
                    void c.uploadFiles(files, folder);
                }}
            />
            <input
                ref={c.modelUploadInputRef}
                data-testid="assets-model-upload-input"
                type="file"
                accept=".glb,.gltf,model/gltf-binary,model/gltf+json"
                className="hidden"
                onChange={(event) => {
                    const file = event.currentTarget.files?.[0];
                    event.currentTarget.value = "";
                    void c.uploadModelFile(file);
                }}
            />
            <input
                ref={c.assetArchiveInputRef}
                data-testid="assets-archive-import-input"
                type="file"
                accept="application/zip,.zip"
                className="hidden"
                onChange={(event) => {
                    const file = event.currentTarget.files?.[0];
                    event.currentTarget.value = "";
                    void c.importAssetArchive(file);
                }}
            />
        </>
    );
}

export function AssetsLibraryResults({ controller: c, compact = false }: { controller: AssetsPageController; compact?: boolean }) {
    return (
        <>
            {c.selectedAssets.length ? (
                <AssetsBatchBar
                    count={c.selectedAssets.length}
                    allSelected={c.allFilteredSelected}
                    onSelectAll={() => c.setSelectedIds((current) => Array.from(new Set([...current, ...c.visibleAssetIds])))}
                    onClear={() => c.setSelectedIds([])}
                    onExport={() => void c.exportSelectedAssets()}
                    onDelete={() => c.setBatchDeleteOpen(true)}
                    folderOptions={c.folderSelectOptions}
                    onMoveToFolder={(folderId) => void c.moveSelectedAssetsToFolder(c.selectedAssets.map((asset) => asset.id), folderId)}
                />
            ) : null}
            {c.canonicalReads && c.assetPageQuery.isError ? (
                <WorkspaceErrorState compact title="素材读取失败" description="请稍后重试。" actionLabel="重试" onRetry={() => void c.assetPageQuery.refetch()} />
            ) : c.canonicalReads && !c.remoteReady ? (
                <WorkspaceLoadingState label="正在读取素材" detail="正在加载已保存的素材。" rows={compact ? 1 : undefined} />
            ) : c.libraryEmpty ? (
                compact ? <WorkspaceState icon="assets" compact title="素材库为空" /> : <AssetsEmptyState onImport={() => c.assetUploadInputRef.current?.click()} />
            ) : (
                <>
                    {c.visibleAssets.length === 0 ? (
                        <WorkspaceState icon={null} compact title="没有匹配的素材" description="调整关键词或筛选条件后再试。" />
                    ) : (
                        <CollectionGrid className={cn("library-grid", "assets-library-grid", c.assetViewMode === "list" && "is-list-view")}>
                            {c.orderedVisibleAssets.map((asset) => (
                                <AssetCard
                                    key={asset.id}
                                    asset={asset}
                                    selected={c.selectedIds.includes(asset.id)}
                                    deleting={c.deletingAsset?.id === asset.id}
                                    deletePending={c.deletePending}
                                    onSelect={(selected) => c.setSelectedIds((current) => (selected ? [...new Set([...current, asset.id])] : current.filter((id) => id !== asset.id)))}
                                    onOpen={() => c.setPreviewAsset(asset)}
                                    onFavorite={() => void c.toggleFavorite(asset)}
                                    onRename={(title) => c.renameAsset(asset, title)}
                                    onCopy={c.copyAssetText}
                                    onDownload={c.downloadImage}
                                    onDelete={() => c.setDeletingAsset(asset)}
                                    onConfirmDelete={c.confirmDelete}
                                    onCancelDelete={() => c.setDeletingAsset(null)}
                                    folderOptions={c.folderSelectOptions}
                                    onMoveToFolder={(folderId) => void c.moveSelectedAssetsToFolder([asset.id], folderId)}
                                />
                            ))}
                        </CollectionGrid>
                    )}
                    <PaginationBar
                        current={c.page}
                        pageSize={c.pageSize}
                        total={c.traversalTotal}
                        pageSizeOptions={[40, 80, 120]}
                        onChange={(nextPage, nextPageSize) => {
                            c.setPage(nextPageSize !== c.pageSize ? 1 : nextPage);
                            c.setPageSize(nextPageSize);
                        }}
                    />
                </>
            )}
        </>
    );
}

export function AssetsLibraryDialogs({ controller: c }: { controller: AssetsPageController }) {
    return (
        <AssetsLibraryModals
            previewAsset={c.previewAsset}
            onClosePreview={() => c.setPreviewAsset(null)}
            onCopyAssetText={c.copyAssetText}
            onDownloadAsset={c.downloadImage}
            folderEditor={c.folderEditor}
            folderSaving={c.folderSaving}
            folderName={c.folderName}
            onFolderNameChange={c.setFolderName}
            onCancelFolder={() => { c.setFolderEditor(null); c.setFolderName(""); }}
            onSaveFolder={c.saveFolder}
            batchDeleteOpen={c.batchDeleteOpen}
            deletePending={c.deletePending}
            deleteInFlight={c.deleteInFlight}
            selectedAssetsCount={c.selectedAssets.length}
            onCancelBatchDelete={() => c.setBatchDeleteOpen(false)}
            onConfirmBatchDelete={c.confirmBatchDelete}
        />
    );
}
