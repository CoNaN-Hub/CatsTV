import { PRODUCT_NAME } from "@/lib/product-brand";
import { App } from "antd";
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";

import { isBuiltinCatsTVChannel, isEmptyCatsTVPlaceholder } from "@/lib/catstv-channel";
import { mergeManagedCatsTVCatalog, shouldRefreshCatsTVCatalog } from "@/lib/managed-catstv-catalog";
import { localWorkspaceConfig } from "@/lib/user-session";
import { cancelCatsTVConnection, disconnectCatsTVConnection, getCatsTVConnection, getCatsTVConnectionEpoch, openCatsTVWallet, startCatsTVConnection, type CatsTVConnectionSummary } from "@/services/api/catstv-connection";
import { getLocalModelConfig } from "@/services/api/workspace";
import { normalizeConfigSnapshot, useConfigStore } from "@/stores/use-config-store";

const CatsTVConnectionContext = createContext<ReturnType<typeof useConnectionState> | null>(null);

export function CatsTVConnectionProvider({ children }: { children: ReactNode }) {
    const connection = useConnectionState();
    return <CatsTVConnectionContext.Provider value={connection}>{children}</CatsTVConnectionContext.Provider>;
}

export function useCatsTVConnection() {
    const connection = useContext(CatsTVConnectionContext);
    if (!connection) throw new Error("CatsTVConnectionProvider is required");
    return connection;
}

function useConnectionState() {
    const { message } = App.useApp();
    const [connection, setConnection] = useState<CatsTVConnectionSummary | null>(null);
    const hasOfficialService = useConfigStore((state) => state.config.channels.some((channel) =>
        isBuiltinCatsTVChannel(channel) && !isEmptyCatsTVPlaceholder(channel)));
    const shouldPoll = hasOfficialService || connection?.state === "pending" || connection?.state === "connecting" || Boolean(connection?.hasCredential);
    const [busy, setBusy] = useState(false);
    const [loading, setLoading] = useState(shouldPoll);
    const [syncing, setSyncing] = useState(false);
    const [catalogSyncFailed, setCatalogSyncFailed] = useState(false);
    const [balanceRefreshFailed, setBalanceRefreshFailed] = useState(false);
    const currentConnection = useRef<CatsTVConnectionSummary | null>(null);
    const appliedState = useRef<string | undefined>(undefined);
    const catalogSync = useRef<{ state: string; selection: string; adopt: boolean; pending: boolean } | null>(null);
    const actionPending = useRef(false);
    const mutationSeq = useRef(0);
    const scheduleNextPoll = useRef<((state?: string) => void) | null>(null);

    const applyConnection = async (summary: CatsTVConnectionSummary, options?: { allowRetry?: boolean }) => {
        const previousState = currentConnection.current?.state;
        currentConnection.current = summary;
        setConnection(summary);
        scheduleNextPoll.current?.(summary.state);
        const retry = catalogSync.current?.state === summary.state ? catalogSync.current : null;
        if (retry?.pending) return;
        if (appliedState.current === summary.state && !(retry && options?.allowRetry)) return;
        appliedState.current = summary.state;
        if (!retry && !shouldRefreshCatsTVCatalog(previousState, summary.state)) {
            catalogSync.current = null;
            setCatalogSyncFailed(false);
            return;
        }
        const intent = retry || { state: summary.state, selection: useConfigStore.getState().config.assistantModel, adopt: summary.state === "connected" && Boolean(previousState && previousState !== "connected"), pending: false };
        catalogSync.current = intent;
        intent.pending = true;
        setSyncing(true);
        try {
            const result = await getLocalModelConfig();
            if (catalogSync.current !== intent) return;
            const current = useConfigStore.getState().config;
            useConfigStore.getState().replaceConfig(localWorkspaceConfig(normalizeConfigSnapshot({
                config: mergeManagedCatsTVCatalog(current, result.config, intent.adopt && current.assistantModel === intent.selection),
            }).config));
            catalogSync.current = null;
            setCatalogSyncFailed(false);
        } catch {
            if (catalogSync.current === intent) setCatalogSyncFailed(true);
        } finally {
            intent.pending = false;
            if (!catalogSync.current || catalogSync.current === intent) setSyncing(false);
        }
    };

    const refresh = async (options?: { allowRetry?: boolean }) => applyConnection(await getCatsTVConnection(), options);

    useEffect(() => {
        if (!shouldPoll) return;
        let stopped = false;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const arm = (state = currentConnection.current?.state) => {
            clearTimeout(timer);
            if (stopped) return;
            timer = setTimeout(poll, state === "pending" || state === "connecting" ? 2000 : 30000);
        };
        scheduleNextPoll.current = arm;
        const poll = async () => {
            if (!actionPending.current) {
                const epoch = getCatsTVConnectionEpoch();
                const seq = mutationSeq.current;
                try {
                    const summary = await getCatsTVConnection();
                    if (!stopped && !actionPending.current && epoch === getCatsTVConnectionEpoch() && seq === mutationSeq.current) {
                        await applyConnection(summary);
                    }
                } catch { /* 后台状态读取失败时保留已确认的连接，手动操作显示错误。 */ }
            }
            if (!stopped) {
                setLoading(false);
                arm();
            }
        };
        void poll();
        return () => {
            stopped = true;
            scheduleNextPoll.current = null;
            clearTimeout(timer);
        };
    }, [shouldPoll]);

    const runAction = async (action: () => Promise<CatsTVConnectionSummary>, options?: { allowRetry?: boolean }) => {
        if (actionPending.current) return;
        actionPending.current = true;
        mutationSeq.current += 1;
        setBusy(true);
        const previous = currentConnection.current;
        try {
            await applyConnection(await action(), options);
        } catch (error) {
            try { await refresh(); } catch { setConnection(previous); }
            message.error(error instanceof Error ? error.message : `无法更新 ${PRODUCT_NAME} 连接，请重试`);
        } finally {
            actionPending.current = false;
            setLoading(false);
            setBusy(false);
        }
    };

    const connect = () => runAction(async () => {
        const state = currentConnection.current?.state;
        if (state === "expired" || state === "revoked" || state === "rejected") await disconnectCatsTVConnection();
        setConnection({ state: "connecting", hasCredential: currentConnection.current?.hasCredential || false });
        return startCatsTVConnection();
    });

    const retryCatalog = () => {
        const current = currentConnection.current;
        if (current?.catalogFailed || current?.state === "catalog_failed") return connect();
        return runAction(getCatsTVConnection, { allowRetry: true });
    };

    const refreshBalance = async () => {
        if (actionPending.current) return;
        const epoch = getCatsTVConnectionEpoch();
        const seq = mutationSeq.current;
        try {
            const summary = await getCatsTVConnection(undefined, { refresh: true });
            if (!actionPending.current && epoch === getCatsTVConnectionEpoch() && seq === mutationSeq.current) {
                mutationSeq.current += 1;
                setBalanceRefreshFailed(false);
                await applyConnection(summary);
            }
        } catch {
            if (epoch === getCatsTVConnectionEpoch() && seq === mutationSeq.current) {
                setBalanceRefreshFailed(true);
            }
        }
    };

    const applySummary = (summary: CatsTVConnectionSummary) => {
        mutationSeq.current += 1;
        setBalanceRefreshFailed(false);
        void applyConnection(summary);
    };

    const getMutationSeq = () => mutationSeq.current;

    const applyBalanceCnyIfCurrent = (expectedSeq: number, balanceCny: string) => {
        if (actionPending.current || expectedSeq !== mutationSeq.current) return false;
        const current = currentConnection.current;
        if (!current || !/^\d+(?:\.\d{2})?$/.test(balanceCny)) return false;
        const nextBalance = balanceCny === "0.00" ? "zero" : "available";
        mutationSeq.current += 1;
        setBalanceRefreshFailed(false);
        if (current.balanceCny === balanceCny && current.balance === nextBalance) return true;
        void applyConnection({ ...current, balance: nextBalance, balanceCny });
        return true;
    };

    return {
        connection,
        busy,
        loading,
        syncing,
        balanceRefreshFailed,
        catalogSyncFailed: catalogSyncFailed || Boolean(connection?.catalogFailed || connection?.state === "catalog_failed"),
        connect,
        cancel: () => runAction(cancelCatsTVConnection),
        disconnect: () => runAction(disconnectCatsTVConnection),
        refresh: () => runAction(getCatsTVConnection, { allowRetry: true }),
        refreshBalance,
        getMutationSeq,
        applySummary,
        applyBalanceCnyIfCurrent,
        retryCatalog,
        openAccount: () => openCatsTVWallet().catch((error) => message.error(error instanceof Error ? error.message : `无法打开 ${PRODUCT_NAME} 账户`)),
    };
}
