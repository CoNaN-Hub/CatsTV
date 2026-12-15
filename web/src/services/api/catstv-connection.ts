import { PRODUCT_NAME } from "@/lib/product-brand";
import { http } from "@/services/api/request";

let connectionEpoch = 0;
export function getCatsTVConnectionEpoch() {
    return connectionEpoch;
}

/** 请求期间 CatsTV 连接被重连或断开：丢弃旧连接的结果，不能当成新连接的数据。 */
export class CatsTVConnectionChangedError extends Error {
    constructor() {
        super(`${PRODUCT_NAME} 连接已变更，请重新读取`);
        this.name = "CatsTVConnectionChangedError";
    }
}

export type CatsTVAccount = {
    id: string;
    username?: string;
    display_name?: string;
    email?: string;
};

export type CatsTVConnectionState = "disconnected" | "connecting" | "connection_error" | "pending" | "connected" | "expired" | "cancelled" | "rejected" | "store_error" | "catalog_failed" | "revoked";

export type CatsTVConnectionSummary = {
    state: CatsTVConnectionState | string;
    userCode?: string;
    verificationUri?: string;
    expiresAt?: string;
    account?: CatsTVAccount | null;
    keyName?: string;
    tokenId?: string;
    market?: string;
    walletUrl?: string;
    balance?: "unknown" | "zero" | "available" | string;
    balanceCny?: string;
    catalogFailed?: boolean;
    errorReason?: string;
    connectedAt?: string;
    credentialRef?: string;
    hasCredential?: boolean;
};

export type CatsTVTopUpMethod = {
    type: "wxpay" | "alipay" | string;
    name: string;
    minTopup?: number;
};

export type CatsTVTopUpBonusTier = {
    threshold: number;
    bonus: number;
};

export type CatsTVTopUpCardInfo = {
    paymentCurrency: string;
    creditCurrency: string;
    minAmount: number;
    maxAmount: number;
    usdCnyRate: string;
};

export type CatsTVTopUpInfo = {
    currency: string;
    enableOnlineTopup: boolean;
    payMethods: CatsTVTopUpMethod[];
    minTopup: number;
    maxTopup: number;
    amountOptions: number[];
    bonusEnabled: boolean;
    bonusTiers?: CatsTVTopUpBonusTier[];
    enableCardTopup: boolean;
    card?: CatsTVTopUpCardInfo | null;
    balanceCny?: string;
};

export type CatsTVTopUpCheckoutRequest = {
    paymentMethod: "wxpay" | "alipay" | "card";
    amount?: number;
    amountUsd?: string;
    tradeNo?: string;
};

export type CatsTVTopUpCheckoutResult = {
    tradeNo: string;
    paymentMethod: string;
    fxRate?: string;
    amount: { currency: string; value: string };
    credit: { currency: string; value: string };
    opened: boolean;
    openError?: string;
};

export type CatsTVTopUpReconcileResult = {
    status: "pending" | "success" | "expired" | string;
    credited: boolean;
    settled?: boolean;
    retryAfter?: number;
    message?: string;
    balanceCny?: string;
    connection: CatsTVConnectionSummary;
};

export function getCatsTVConnection(signal?: AbortSignal, options?: { refresh?: boolean }) {
    const url = options?.refresh ? "/catstv/connection?refresh=1" : "/catstv/connection";
    return http.get<CatsTVConnectionSummary>(url, { signal });
}

export function getCatsTVTopUpInfo(signal?: AbortSignal) {
    return http.get<CatsTVTopUpInfo>("/catstv/connection/topup/info", { signal });
}

export function startCatsTVTopUpCheckout(payload: CatsTVTopUpCheckoutRequest, signal?: AbortSignal) {
    return http.post<CatsTVTopUpCheckoutResult>("/catstv/connection/topup/checkout", payload, { signal, timeout: 25_000 });
}

export function reconcileCatsTVTopUp(tradeNo: string, signal?: AbortSignal) {
    return http.post<CatsTVTopUpReconcileResult>("/catstv/connection/topup/reconcile", { tradeNo }, { signal, timeout: 15_000 });
}

export function startCatsTVConnection(signal?: AbortSignal) {
    connectionEpoch++;
    // Authorization may need a proxy handshake and one safe direct attempt.
    return http.post<CatsTVConnectionSummary>("/catstv/connection/start", {}, { signal, timeout: 35_000 });
}

export function cancelCatsTVConnection(signal?: AbortSignal) {
    connectionEpoch++;
    return http.post<CatsTVConnectionSummary>("/catstv/connection/cancel", {}, { signal });
}

export function disconnectCatsTVConnection(signal?: AbortSignal) {
    connectionEpoch++;
    return http.post<CatsTVConnectionSummary>("/catstv/connection/disconnect", {}, { signal });
}

export function openCatsTVWallet(signal?: AbortSignal) {
    return http.post<{ opened: boolean }>("/catstv/connection/open-wallet", {}, { signal });
}

export function isCatsTVAuthenticated(summary: CatsTVConnectionSummary | null | undefined) {
    return Boolean(summary && (summary.state === "connected" || (summary.state === "catalog_failed" && summary.hasCredential)));
}

export function catsTVConnectionLabel(summary: CatsTVConnectionSummary | null | undefined) {
    const state = summary?.state || "disconnected";
    switch (state) {
        case "connecting":
            return summary?.errorReason || `正在连接 ${PRODUCT_NAME}`;
        case "connection_error":
            return summary?.errorReason || `无法连接 ${PRODUCT_NAME} 服务，请检查网络后重试`;
        case "pending":
            return summary?.errorReason || (summary?.userCode ? `请在浏览器中确认 ${summary.userCode}` : "请在浏览器中确认授权");
        case "connected":
            return connectedAccountLabel(summary);
        case "expired":
            return "授权已过期，请重新连接";
        case "cancelled":
            return "已取消本次连接";
        case "rejected":
            return "授权被拒绝";
        case "store_error":
            return "保存连接失败，请重试";
        case "catalog_failed":
            return "模型列表读取失败，请重试";
        case "revoked":
            return "连接已失效，请重新连接";
        default:
            return "未连接";
    }
}

function connectedAccountLabel(summary: CatsTVConnectionSummary | null | undefined) {
    const account = summary?.account;
    const name = account?.email || account?.display_name || account?.username;
    if (name && summary?.balance === "zero") return `已连接 ${name}，余额为 0`;
    if (name) return `已连接 ${name}`;
    if (summary?.balance === "zero") return "已连接，余额为 0";
    return "已连接";
}
