import type { AssetsTab } from "./assets-shared";

export type WorkspaceAssetsLocation = {
    workspaceAssetReturn?: string;
    workspaceAssetOriginKey?: string;
    reopenWorkspaceAssets?: boolean;
    workspaceAssetTab?: AssetsTab;
};

let pendingReturn: { originKey: string; tab: AssetsTab; reopen: boolean } | undefined;

export function returnToWorkspaceAssetDock(location: WorkspaceAssetsLocation | null, tab: AssetsTab, reopen: boolean, goBack: () => void) {
    const originKey = location?.workspaceAssetOriginKey;
    if (!originKey) return false;
    if (pendingReturn?.originKey === originKey) return true;
    pendingReturn = { originKey, tab, reopen };
    goBack();
    return true;
}

export function takeWorkspaceAssetReturn(locationKey: string) {
    if (pendingReturn?.originKey !== locationKey) return undefined;
    const result = pendingReturn;
    pendingReturn = undefined;
    return result;
}
