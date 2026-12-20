import { lazy, Suspense, useEffect, useState, type RefObject } from "react";
import type { SetURLSearchParams } from "react-router";
import type { LocalCreationOptions, LocalCreationProvider } from "@/services/api/local-creation";
import { resourceIdFromStorageKey } from "@/services/api/resources";
import { canvasProviderSection, type CanvasProviderSection, type ExternalCreationProvider } from "@/lib/creation-channels";
import type { CanvasCreationTarget } from "./canvas-external-creation";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";
import type { useCanvasExternalCreation } from "./use-canvas-external-creation";
import type { useCanvasNativeNodeGeneration } from "./use-canvas-native-node-generation";

const CanvasExternalCreation = lazy(() => import("./canvas-external-creation").then(({ CanvasExternalCreation }) => ({ default: CanvasExternalCreation })));
const CanvasModelSettings = lazy(() => import("@/components/account-settings/account-settings-modal").then(({ AccountSettingsModal }) => ({ default: AccountSettingsModal })));

type Options = {
    projectId: string;
    canvasTitle: string;
    sessionId: string;
    canCreate: boolean;
    searchParams: URLSearchParams;
    setSearchParams: SetURLSearchParams;
    nodesRef: RefObject<CanvasNodeData[]>;
    selectedNodeIdsRef: RefObject<ReadonlySet<string>>;
};

export function useCanvasCreationPanels({
    projectId, canvasTitle, sessionId, canCreate, searchParams, setSearchParams, nodesRef, selectedNodeIdsRef,
}: Options) {
    const [settings, setSettings] = useState<{ section: "channels" | "cli" | "canvas-features"; provider?: CanvasProviderSection }>();
    const openCliSettings = (provider?: CanvasProviderSection) => setSettings({ section: "cli", provider });
    const requestedProviderSettings = canvasProviderSection(searchParams.get("canvasFeature"));
    useEffect(() => {
        if (!requestedProviderSettings) return;
        setSettings({ section: "cli", provider: requestedProviderSettings });
        setSearchParams(params => {
            const next = new URLSearchParams(params);
            next.delete("canvasFeature");
            return next;
        }, { replace: true });
    }, [requestedProviderSettings, setSearchParams]);
    const [externalCreation, setExternalCreation] = useState<{ canvasId: string; sessionId: string; prompt: string; provider?: ExternalCreationProvider; target?: CanvasCreationTarget }>();
    const openExternalCreation = (prompt: string, provider?: ExternalCreationProvider) => {
        setSettings(undefined);
        const selection = selectedNodeIdsRef.current;
        const node = selection.size === 1 ? nodesRef.current.find(item => selection.has(item.id)) : undefined;
        const type = node?.type === CanvasNodeType.Image ? "image" : node?.type === CanvasNodeType.Video ? "video" : undefined;
        const source = node?.metadata?.externalCreation;
        const resourceId = resourceIdFromStorageKey(node?.metadata?.storageKey);
        const lovartFirstFrame = type === "image" && source?.provider === "lovart" && source.runId && resourceId
            ? { jobId: source.runId, resourceId } : undefined;
        const target: CanvasCreationTarget | undefined = node && type && !node.metadata?.locked
            ? { id: node.id, kind: type, title: node.title || (type === "image" ? "图片节点" : "视频节点"),
                lovartFirstFrame, hasReferenceImage: type === "image" && Boolean(resourceId) } : undefined;
        setExternalCreation({ canvasId: projectId, sessionId, prompt, provider, target });
    };

    function renderCreationPanels(
        externalCreationImports: ReturnType<typeof useCanvasExternalCreation>,
        submit: ReturnType<typeof useCanvasNativeNodeGeneration>["submit"],
    ) {
        const submitExternalToNode = (nodeId: string, id: string, provider: LocalCreationProvider, request: LocalCreationOptions) => {
            const { kind, prompt, model, ratio, resolution, durationSeconds, modelParams, thinking, voice, firstFrame, referenceNodeId, referenceResourceId } = request;
            return submit(nodeId, { provider, kind, model, ratio, resolution, durationSeconds, modelParams, thinking, voice, firstFrame, referenceNodeId, referenceResourceId, request: { prompt } }, id);
        };
        return <>
            {settings && <Suspense fallback={null}>
                <CanvasModelSettings key={settings.provider || settings.section} open initialSection={settings.section} initialProvider={settings.provider}
                    onClose={() => setSettings(undefined)} />
            </Suspense>}
            {externalCreation?.canvasId === projectId && externalCreation.sessionId === sessionId && canCreate &&
                <Suspense fallback={null}>
                    <CanvasExternalCreation key={`${projectId}/${sessionId}`} canvasId={projectId} sessionId={sessionId}
                        canvasTitle={canvasTitle} prompt={externalCreation.prompt} initialProvider={externalCreation.provider}
                        target={externalCreation.target} onSubmitToNode={submitExternalToNode} onOpenProviderSettings={provider => {
                            setExternalCreation(undefined);
                            openCliSettings(provider);
                        }}
                        onClose={() => setExternalCreation(undefined)} {...externalCreationImports} />
                </Suspense>}
        </>;
    }

    return {
        openCanvasSettings: () => setSettings({ section: "canvas-features" }),
        openModelSettings: () => setSettings({ section: "channels" }),
        openCliSettings, openExternalCreation, renderCreationPanels,
    };
}
