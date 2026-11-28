import { App } from "antd";
import { useState } from "react";

import { useBeefTVConnection } from "@/components/layout/beeftv-connection-provider";

export function formatBeefTVBalance(balance?: string, balanceCny?: string) {
    if (balanceCny && /^\d+(?:\.\d{2})?$/.test(balanceCny)) {
        return `¥ ${Number(balanceCny).toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    }
    return balance === "zero" ? "¥ 0.00" : "—";
}

export function useBeefTVAccountActions() {
    const { modal } = App.useApp();
    const { busy, connection, connect, disconnect } = useBeefTVConnection();
    const [changingAccount, setChangingAccount] = useState(false);
    const actionBusy = busy || changingAccount;

    async function switchAccount() {
        if (actionBusy) return;
        setChangingAccount(true);
        try {
            await disconnect();
            await connect();
        } finally {
            setChangingAccount(false);
        }
    }

    function logout() {
        if (actionBusy) return;
        const account = connection?.account;
        const identity = account?.email || account?.display_name || account?.username || "BeefTV 账户";
        modal.confirm({
            title: "确认退出登录？",
            content: `退出当前账号（${identity}）后将断开 BeefTV 官方算力连接，本地画布与素材仍保留在本机。`,
            okText: "退出登录",
            cancelText: "取消",
            okButtonProps: { danger: true },
            onOk: disconnect,
        });
    }

    return { actionBusy, switchAccount, logout };
}
