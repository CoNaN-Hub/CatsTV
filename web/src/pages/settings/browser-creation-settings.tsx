import { Button } from "antd";
import { BrowserBridgeHint, extensionLocationError } from "@/components/browser-bridge-hint";
import { useCallback, useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { localCreationStatusKey, useLocalCreationStatus } from "@/hooks/use-local-creation-status";
import { getDesktopAppBinding } from "@/services/desktop-runtime";
import { beginBrowserCreationPairing, checkBrowserCreationTab, disconnectBrowserCreation, type BrowserCreationProvider } from "@/services/api/local-creation";

const extensionID = "jneelpiabdaijhpfgokjodlkbblilgjc";
type ChromePairingRuntime = {
    lastError?: { message?: string };
    sendMessage: (id: string, message: { type: string; code: string }, reply: (result?: { ok?: boolean }) => void) => void;
};

async function requestPairing() {
    const open = getDesktopAppBinding()?.OpenBrowserPairing;
    const runtime = (globalThis as typeof globalThis & { chrome?: { runtime?: ChromePairingRuntime } }).chrome?.runtime;
    const install = "请在 Chrome 或 Edge 安装并启用 Cat’s TV 浏览器扩展，再重新绑定。";
    if (!open && (!runtime?.sendMessage || !["localhost", "127.0.0.1"].includes(location.hostname))) throw new Error(install);
    const { code } = await beginBrowserCreationPairing();
    if (open) return open(code);
    await new Promise<void>((resolve, reject) => {
        const timeout = window.setTimeout(() => reject(new Error(install)), 8000);
        runtime!.sendMessage(extensionID, { type: "catstv-browser-bridge-pair", code }, reply => {
            window.clearTimeout(timeout);
            if (!runtime!.lastError && reply?.ok) resolve();
            else reject(new Error(install));
        });
    });
}

export function BrowserCreationSettings({ provider }: { provider: BrowserCreationProvider }) {
    const status = useLocalCreationStatus(provider);
    const client = useQueryClient();
    const [busy, setBusy] = useState(false);
    const [waiting, setWaiting] = useState(false);
    const [detail, setDetail] = useState("");
    const connected = Boolean(status.data?.connected || status.data?.projectSessions);
    const refresh = status.refetch;
    const offline = status.data?.browserOffline === true;
    const upgrade = status.data?.browserUpgradeRequired === true;
    const oldFlow = provider === "google-flow" && connected && !status.data?.flowImageEdit;
    useEffect(() => {
        if (!connected) setDetail("");
    }, [connected]);
    const check = useCallback(async (channel: BrowserCreationProvider | "flow-music") => {
        setBusy(true);
        setDetail("正在检查 Google 网页登录状态…");
        try {
            await checkBrowserCreationTab(channel);
            await refresh();
            setDetail("网页检查通过，可以开始创作。");
        } catch (error) {
            setDetail(error instanceof Error ? error.message : "请在浏览器中登录 Google 后重新检查。");
        } finally { setBusy(false); }
    }, [refresh]);
    useEffect(() => {
        if (!waiting) return;
        if (connected) {
            setWaiting(false);
            setDetail("浏览器已绑定。请在本地客户端选择模型。");
            return;
        }
        const timer = window.setTimeout(() => {
            setWaiting(false);
            setDetail("绑定已超时，请重新发起。");
        }, 300000);
        return () => window.clearTimeout(timer);
    }, [waiting, connected]);

    async function connect() {
        setBusy(true);
        setDetail("正在发起绑定…");
        try {
            await requestPairing();
            setDetail("请在 5 分钟内打开浏览器工具栏的 Cat’s TV 浏览器桥接，点「确认连接 Cat’s TV」。");
            setWaiting(true);
        } catch (error) {
            setDetail(error instanceof Error ? error.message : "无法连接浏览器，请重试。");
        } finally { setBusy(false); }
    }

    async function disconnect() {
        setBusy(true);
        try {
            await disconnectBrowserCreation();
            await Promise.all((["gemini-web", "google-flow"] as const).map(id =>
                client.invalidateQueries({ queryKey: localCreationStatusKey(id) })));
            setDetail("已断开 Gemini 网页、Google Flow 和 Flow Music 的共享连接。");
        } catch (error) {
            setDetail(error instanceof Error ? error.message : "无法取消连接。");
        } finally { setBusy(false); }
    }

    return <section className="canvas-provider-row browser-connection" aria-label="绑定浏览器">
        <div><h4>{connected ? "已连接浏览器" : "绑定浏览器"}</h4>
            <p role="status">{detail || (status.isError ? "暂时无法读取浏览器状态，请重试。" :
                offline || upgrade || (connected && !status.data?.connected) ? status.data?.detail :
                connected ? "Gemini 网页、Google Flow 和 Flow Music 共用此连接。" :
                "首次使用请在 Chrome 或 Edge 启用 Cat’s TV 扩展。绑定一次即可连接 Gemini 网页、Google Flow 和 Flow Music，无需 API Key。")}</p>
            {oldFlow && <p><BrowserBridgeHint issue="reload" /></p>}
            <p>首次检查 Flow 可能创建空项目，不会提交生成任务。</p>
            {!oldFlow && <details className="bridge-help">
                <summary>{connected || offline || upgrade ? "更新或定位扩展" : "还没安装扩展？"}</summary>
                <p>仅网页接入需要扩展。Mac 版请先把应用移入「应用程序」，再点「定位扩展」。</p>
                <p>在浏览器打开 chrome://extensions 或 edge://extensions，开启开发者模式，点「加载已解压的扩展」，选择客户端定位的 catstv-browser-bridge 文件夹。重新加载只会读取原目录。已连接时无需重复绑定。</p>
                {getDesktopAppBinding()?.RevealBrowserExtension && <Button onClick={async () => {
                    try { await getDesktopAppBinding()?.RevealBrowserExtension?.(); }
                    catch { setDetail(extensionLocationError); }
                }}>定位扩展</Button>}
            </details>}
        </div>
        <div className="canvas-provider-row-action canvas-provider-buttons">
            <Button type="primary" loading={busy} disabled={status.isPending} onClick={() => {
                if (upgrade || status.isError) void refresh();
                else if (connected) void check(provider);
                else { setWaiting(false); void connect(); }
            }}>{upgrade || status.isError ? "刷新状态" : connected ? provider === "gemini-web" ? "检查 Gemini" : "检查网页" : waiting ? "重新绑定" : "一键绑定"}</Button>
            {connected && provider === "gemini-web" && <Button disabled={busy} onClick={() => void check("google-flow")}>检查 Flow</Button>}
            {connected && <Button disabled={busy} onClick={() => void check("flow-music")}>检查 Flow Music</Button>}
            {connected && <Button disabled={busy} onClick={() => void disconnect()}>断开共享连接</Button>}
        </div>
    </section>;
}
