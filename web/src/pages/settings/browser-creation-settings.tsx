import { PRODUCT_NAME } from "@/lib/product-brand";
import { Button } from "antd";
import { useState } from "react";
import { useLocalCreationStatus } from "@/hooks/use-local-creation-status";
import { beginBrowserCreationPairing, checkBrowserCreationTab, disconnectBrowserCreation, type BrowserCreationProvider } from "@/services/api/local-creation";

const extensionID = "jneelpiabdaijhpfgokjodlkbblilgjc";
type ChromePairingRuntime = {
    lastError?: { message?: string };
    sendMessage: (id: string, message: { type: string; code: string }, reply: (result?: { ok?: boolean }) => void) => void;
};

export function BrowserCreationSettings({ provider }: { provider: BrowserCreationProvider }) {
    const status = useLocalCreationStatus(provider);
    const [busy, setBusy] = useState(false);
    const [detail, setDetail] = useState("");
    async function check(channel: BrowserCreationProvider | "flow-music") {
        setBusy(true);
        setDetail("正在打开 Google 网页并检查创作入口…");
        try {
            await checkBrowserCreationTab(channel);
            await status.refetch();
            setDetail("已打开网页，创作入口可用。");
        } catch (error) {
            setDetail(error instanceof Error ? error.message : "暂时无法打开网页。");
        } finally {
            setBusy(false);
        }
    }
    async function connect() {
        const runtime = (globalThis as typeof globalThis & { chrome?: { runtime?: ChromePairingRuntime } }).chrome?.runtime;
        if (!runtime?.sendMessage || !["localhost", "127.0.0.1"].includes(window.location.hostname)) {
            setDetail(`请在已安装 ${PRODUCT_NAME} 浏览器桥接的 Chrome 或 Edge 中打开 ${PRODUCT_NAME} 本地页面。`);
            return;
        }
        setBusy(true);
        try {
            const { code } = await beginBrowserCreationPairing();
            await new Promise<void>((resolve, reject) => {
                runtime.sendMessage(extensionID, { type: "catstv-browser-bridge-pair", code }, reply => {
                    if (!runtime.lastError && reply?.ok) resolve();
                    else reject(new Error("浏览器桥接扩展未加载，请在 Chrome 或 Edge 中启用后重试。"));
                });
            });
            setDetail("请在浏览器扩展中确认连接。提交时会自动打开 Google 网页。");
        } catch (error) {
            setDetail(error instanceof Error ? error.message : "暂时无法连接浏览器扩展。");
        } finally { setBusy(false); }
    }
    async function disconnect() {
        setBusy(true);
        try {
            await disconnectBrowserCreation();
            await status.refetch();
            setDetail("已取消连接。");
        } catch (error) {
            setDetail(error instanceof Error ? error.message : "无法取消连接。");
        } finally { setBusy(false); }
    }
    return <section className="canvas-provider-row" aria-label="浏览器桥接">
        <div><h4>浏览器桥接</h4>
            <p role="status">{detail || status.data?.detail || (status.isFetching ? "正在检测浏览器连接…" : "等待扩展连接。")}</p>
        </div>
        <div className="canvas-provider-row-action canvas-provider-buttons">
            <Button loading={busy} onClick={() => void connect()}>连接浏览器</Button>
            <Button disabled={busy} onClick={() => void check(provider)}>打开并检查</Button>
            {provider === "google-flow" && <Button disabled={busy} onClick={() => void check("flow-music")}>检查 Flow Music</Button>}
            {status.data?.connected && <Button disabled={busy} onClick={() => void disconnect()}>断开连接</Button>}
        </div>
    </section>;
}
