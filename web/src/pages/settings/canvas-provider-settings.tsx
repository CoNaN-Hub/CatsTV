import { desktopChatOptions, setAssistantSelection } from "@/hooks/use-desktop-chat-models";
import { useConfigStore } from "@/stores/use-config-store";
import { PRODUCT_NAME } from "@/lib/product-brand";
import { Button, Input, Select, Switch } from "antd";
import { useQueryClient } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { useLocalCreationStatus, localCreationStatusKey } from "@/hooks/use-local-creation-status";
import { localCreationModelLabel, openAIBillingURL, webCreationProviders, type CanvasProviderSection, type CanvasWebProvider } from "@/lib/creation-channels";
import { OpenProviderPage } from "@/pages/canvas/canvas-web-provider-handoff";
import { beginPippitAuthorization, refreshPippitStatus, beginCodexAuthorization, checkCodexAuthorization, beginDreaminaAuthorization, checkDreaminaAuthorization, beginMediaProviderAuthorization, type CodexChallenge, type DreaminaChallenge } from "@/services/api/local-creation";
import { getTransportFailureKind } from "@/services/api/request";
import { usdBalance, useCanvasProviderDisplay } from "@/stores/use-canvas-provider-display";
import { BrowserCreationSettings } from "./browser-creation-settings";
import "./canvas-provider-settings.css";

export function CanvasProviderSettings({ provider, manageChannels }: {
    provider: CanvasProviderSection;
    manageChannels: () => void;
}) {
    if (provider === "openai") return <OpenAIBillingSettings />;
    return <div className="canvas-provider-settings">
        {provider === "dreamina" ? <DreaminaSettings />
            : provider === "pippit" ? <PippitSettings />
            : provider === "lovart" || provider === "libtv" ? <MediaProviderConnection key={provider} provider={provider} />
            : provider === "codex" || provider === "antigravity" ? <DesktopChatSettings provider={provider} />
            : <GoogleWebSettings provider={provider} manageChannels={manageChannels} />}
    </div>;
}

function PippitSettings() {
    const { data: status, isFetching, isError } = useLocalCreationStatus("pippit", true, true);
    const [authorizing, setAuthorizing] = useState(false);
    const [error, setError] = useState("");
    const client = useQueryClient();
    const refresh = async () => {
        setError("");
        const queryKey = localCreationStatusKey("pippit");
        try {
            await client.cancelQueries({ queryKey });
            await client.fetchQuery({ queryKey, queryFn: ({ signal }) => refreshPippitStatus(signal), staleTime: 0 });
            await client.invalidateQueries({ queryKey: ["model-options", "pippit"] });
        } catch {
            setError("未能更新小云雀模型，请检查网络后刷新。");
        }
    };
    const login = async () => {
        setError("");
        setAuthorizing(true);
        try {
            await beginPippitAuthorization();
            await refresh();
        } catch (err) {
            setError(err instanceof Error ? err.message : "小云雀登录未完成，请重新授权。");
        } finally {
            setAuthorizing(false);
        }
    };
    const models = (title: string, list?: string[]) => <ProviderRow title={title}
        detail={list?.length ? list.map(id => localCreationModelLabel(id, status)).join(" · ") : "未读取到模型，请刷新状态。"}>
        {list?.length ? `${list.length} 个模型` : null}
    </ProviderRow>;
    return <>
        <ProviderRow title="小云雀账号" detail={<span role="status">{authorizing ? "请在浏览器完成登录，完成后会自动更新。" :
            isError ? "无法刷新小云雀连接状态，请重试。" : status?.detail || (isFetching ? "正在检测…" : "使用本机 CLI 登录")}</span>}>
            {isError ? "检测失败" : status?.connected ? "已连接" : authorizing ? "等待授权" : isFetching ? "检测中" : status?.available ? "待授权" : "未安装"}
        </ProviderRow>
        {status && !status.available && <ProviderRow title="安装小云雀 CLI" detail={<>
            在终端运行以下命令，安装后刷新状态。<br /><code>npx @pippit-dev/cli@latest install</code>
        </>} />}
        {status?.connected && <>
            <ProviderRow title="积分余额" detail="图片和视频生成使用小云雀账号的积分。">
                {status.credits == null ? "暂未获取" : `${status.credits.toLocaleString("zh-CN")} 积分`}
            </ProviderRow>
            {models("图片模型", status.imageModels)}
            {models("视频模型", status.videoModels)}
        </>}
        {error && <p role="alert">{error}</p>}
        <div className="canvas-provider-buttons">
            <Button loading={isFetching} disabled={authorizing} onClick={() => void refresh()}>刷新状态</Button>
            {status?.available && !status.connected && <Button type="primary" loading={authorizing} onClick={() => void login()}>授权登录</Button>}
        </div>
    </>;
}

function MediaProviderConnection({ provider }: { provider: "lovart" | "libtv" }) {
    const name = provider === "lovart" ? "Lovart" : "LibTV";
    const { data: status, refetch, isFetching, isError } = useLocalCreationStatus(provider, true, true);
    const needsClient = provider === "lovart" && status?.available === false;
    const [busy, setBusy] = useState(false);
    const [authorizationUrl, setAuthorizationUrl] = useState("");
    const [error, setError] = useState("");
    const names = (models?: string[]) => models?.map(model => localCreationModelLabel(model, status)).join(" · ");
    const authorize = async () => {
        setBusy(true);
        setError("");
        try {
            const result = await beginMediaProviderAuthorization(provider);
            setAuthorizationUrl(result.authorizationUrl);
        } catch (failure) {
            setError(failure instanceof Error ? failure.message : `暂时无法打开 ${name} 授权，请稍后重试。`);
        } finally {
            setBusy(false);
        }
    };
    return <>
        <ProviderRow title={`${name} 账户`} detail={<span role="status">{isError
            ? `无法刷新 ${name} 的连接状态${status ? "，当前显示上次检测结果。" : "，请重试。"}`
            : status?.detail || (isFetching ? "正在检测…" : `等待连接 ${name}`)}</span>}>
            {isError ? "检测失败" : status?.connected ? "已连接" : isFetching ? "检测中" : needsClient ? "待配置" : "未连接"}
        </ProviderRow>
        {!status?.connected && (provider === "libtv" || status?.available) && <ProviderRow title="登录授权" detail={status?.usesOfficialPluginClient
            ? `Lovart 的授权页可能显示 Codex 插件名称。${PRODUCT_NAME} 会直接接收授权，并使用你的 Lovart 账号。`
            : `在 ${name} 官方页面授权 ${PRODUCT_NAME}。授权后回到这里，连接状态会自动更新。`}>
            {authorizationUrl ? <><OpenProviderPage url={authorizationUrl}>打开 {name} 授权页</OpenProviderPage>
                <Button loading={busy} onClick={() => void authorize()}>重新获取链接</Button></>
                : <Button type="primary" loading={busy} onClick={() => void authorize()}>登录并授权 {name}</Button>}
        </ProviderRow>}
        {error && <p role="alert">{error}</p>}
        {Boolean(status?.imageModels?.length) && <ProviderRow title={status?.connected && !isError ? "可用图片模型" : "已识别图片模型"} detail={names(status?.imageModels)} />}
        {Boolean(status?.videoModels?.length) && <ProviderRow title={status?.connected && !isError ? "可用视频模型" : "已识别视频模型"} detail={names(status?.videoModels)} />}
        <div className="canvas-provider-buttons"><Button loading={isFetching} onClick={() => void refetch()}>刷新状态</Button></div>
    </>;
}

function ProviderRow({ title, detail, children }: { title: string; detail?: ReactNode; children?: ReactNode }) {
    return <div className="canvas-provider-row">
        <div><h4>{title}</h4>{detail && <p>{detail}</p>}</div>
        {children && <div className="canvas-provider-row-action">{children}</div>}
    </div>;
}

function GoogleWebSettings({ provider, manageChannels }: { provider: CanvasWebProvider; manageChannels: () => void }) {
    const site = webCreationProviders[provider];
    const flow = provider === "google-flow";
    return <>
        <BrowserCreationSettings key={provider} provider={provider} />
        <ProviderRow title="Google 网页账号" detail={flow ? "在 Google Flow 使用当前 Google 账号的项目与积分。" : "在 Gemini 网页使用当前 Google 账号。"}>
            <OpenProviderPage url={site.url}>打开 {site.name}</OpenProviderPage>
        </ProviderRow>
        {flow && <ProviderRow title="Flow Music" detail="音频由 Flow Music 生成。在扩展中点击「允许自动打开 Flow Music」，登录过的浏览器可在提交时自动打开。">
            <OpenProviderPage url="https://www.flowmusic.app/">打开 Flow Music</OpenProviderPage>
        </ProviderRow>}
        <ProviderRow title="Gemini Developer API（可选）" detail={flow ? "在 Google Gemini 渠道选用 Omni Flash 视频或 Lyria 音乐。用量按开发者项目计入。" : "在 Google Gemini 渠道选择对话、图片、Omni Flash 视频或 Lyria 音乐模型。用量按开发者项目计入。"}>
            <Button onClick={manageChannels}>管理 API 接入</Button>
        </ProviderRow>
    </>;
}

const codexAccounts: Readonly<Record<string, string>> = {
    chatgpt: "ChatGPT", apikey: "API Key", agentidentity: "Agent Identity", personalaccesstoken: "访问令牌",
};

function DesktopChatSettings({ provider }: { provider: "codex" | "antigravity" }) {
    const query = useLocalCreationStatus(provider, true, true);
    const status = query.data;
    const codex = provider === "codex";
    const selected = useConfigStore(state => state.config.assistantModel);
    const models = desktopChatOptions(provider, status);
    const product = codex ? "Codex" : "Antigravity";
    const account = status?.accountType === "google" ? "Google" : codexAccounts[status?.accountType || ""] || "本机账号";
    const failure = getTransportFailureKind(query.error) === "timeout" ? "检测本机账号超时，请重试。" : "无法读取渠道状态，请重试。";
    return <>
        <ProviderRow title={`${product} 账号`} detail={status?.connected ? `${account} · 使用本机登录` : `使用本机 ${product} 的登录状态。`}>
            {query.isFetching ? "检测中" : status?.connected ? "已登录" : query.isError ? "检测失败" : status?.available ? "待登录" : "未连接"}
        </ProviderRow>
        <ProviderRow title="连接状态" detail={<span role="status">{query.isFetching ? "正在检测…" : query.isError ? failure : status?.detail}</span>}>
            <Button loading={query.isFetching} onClick={() => void query.refetch()}>检测连接</Button>
        </ProviderRow>
        {!codex && !status?.connected && <ProviderRow title="安装与登录" detail="在本机 Antigravity CLI 完成登录，再回来检测。">
            <OpenProviderPage url="https://antigravity.google/docs/cli/">打开官方指南</OpenProviderPage>
        </ProviderRow>}
        <ProviderRow title="对话模型" detail={status?.models?.length ? status.models.join(" · ") : "连接后显示账户可用的模型。"}>
            {status?.connected && status.models?.length ? `${status.models.length} 个模型` : undefined}
        </ProviderRow>
        {models.length > 0 && <ProviderRow title="Chat 与 Super Agent" detail="选择后，两个入口都会使用这个本机模型，无需另填 API Key。">
            <Select aria-label={product + " 助手模型"} style={{ width: 238, maxWidth: "100%" }}
                placeholder="选择助手模型" options={models} showSearch={{ optionFilterProp: "label" }}
                value={models.find(option => option.value === selected)?.value}
                disabled={query.isError} onChange={setAssistantSelection} />
        </ProviderRow>}
        {codex && <ProviderRow title="图像生成" detail={status?.imageModels?.length ? status.imageModels.join(" · ") : "在画布的图像节点中选择可用的 Codex 渠道。"} />}
        {codex && status?.available && (status.connected ? <details className="canvas-provider-billing">
            <summary>备用登录方式</summary>
            <CodexSignIn />
        </details> : <CodexSignIn />)}
    </>;
}

function CodexSignIn() {
    const queryClient = useQueryClient();
    const [challenge, setChallenge] = useState<CodexChallenge>();
    const [busy, setBusy] = useState(false);
    const [message, setMessage] = useState("");
    const update = async (action: "begin" | "check") => {
        setBusy(true);
        setMessage("");
        try {
            if (action === "begin") setChallenge(await beginCodexAuthorization());
            else {
                const { status } = await checkCodexAuthorization();
                if (!status) setMessage("正在等待 ChatGPT 网页授权。");
                else {
                    await queryClient.cancelQueries({ queryKey: localCreationStatusKey("codex") });
                    queryClient.setQueryData(localCreationStatusKey("codex"), status);
                    setChallenge(undefined);
                    setMessage("Codex 授权已完成。");
                }
            }
        } catch (error) { setMessage(error instanceof Error ? error.message : "暂时无法完成 Codex 授权。"); }
        finally { setBusy(false); }
    };
    return <>
        <ProviderRow title="Codex 登录" detail="可在终端运行 codex login，或使用设备代码登录。">
            <Button loading={busy && !challenge} onClick={() => void update("begin")}>使用设备代码</Button>
        </ProviderRow>
        {challenge && <section className="canvas-provider-authorization" aria-label="Codex 授权">
            <p>在 ChatGPT 网页输入设备代码 <strong>{challenge.userCode}</strong>。</p>
            <div className="canvas-provider-buttons">
                <OpenProviderPage url={challenge.verificationUrl}>打开 ChatGPT 授权页</OpenProviderPage>
                <Button loading={busy} onClick={() => void update("check")}>检查授权</Button>
            </div>
        </section>}
        {message && <p role="status">{message}</p>}
    </>;
}

function DreaminaSettings() {
    const query = useLocalCreationStatus("dreamina", true, true);
    const status = query.data;
    const [challenge, setChallenge] = useState<DreaminaChallenge>();
    const [authBusy, setAuthBusy] = useState<"begin" | "check">();
    const [authMessage, setAuthMessage] = useState("");
    const queryClient = useQueryClient();
    const dreaminaVisible = useCanvasProviderDisplay(state => state.dreaminaVisible);
    const setDreaminaVisible = useCanvasProviderDisplay(state => state.setDreaminaVisible);
    async function authorize() {
        setAuthBusy("begin");
        setAuthMessage("");
        try { setChallenge(await beginDreaminaAuthorization()); }
        catch (error) { setAuthMessage(error instanceof Error ? error.message : "无法开始授权，请重试。"); }
        finally { setAuthBusy(undefined); }
    }
    async function confirmAuthorization() {
        setAuthBusy("check");
        setAuthMessage("");
        try {
            const next = await checkDreaminaAuthorization();
            await queryClient.cancelQueries({ queryKey: localCreationStatusKey("dreamina") });
            queryClient.setQueryData(localCreationStatusKey("dreamina"), next);
            if (next.connected) setChallenge(undefined);
            else setAuthMessage("正在等待即梦网页授权。完成后再检查。");
        } catch (error) { setAuthMessage(error instanceof Error ? error.message : "无法查询授权，请重试。"); }
        finally { setAuthBusy(undefined); }
    }
    const connected = status?.connected;
    const statusText = query.isFetching ? "检测中…" : query.isError ? "无法读取渠道状态，请重试。" : status?.detail;
    const stateText = query.isFetching ? "检测中" : connected ? "已连接" : status?.available ? "待登录" : "未连接";
    return <>
        <ProviderRow title="显示顶栏即梦积分" detail="在画布右上角查看积分，点击可刷新。">
            <Switch aria-label="显示顶栏即梦积分" checked={dreaminaVisible} onChange={setDreaminaVisible} />
        </ProviderRow>
        <ProviderRow title="连接状态" detail={<span role="status">{!query.isFetching && !query.isError && status?.available && !connected ? "点击授权登录，在即梦网页完成授权后返回检查。" : statusText}</span>}>{stateText}</ProviderRow>
        <ProviderRow title="账号权益" detail="检测结果来自本机即梦 CLI。">
            {connected ? status.vip === true ? "VIP" : status.vip === false ? "普通账号" : "已登录 · 权益未返回" : "等待连接"}
        </ProviderRow>
        <ProviderRow title="积分余额" detail="以即梦返回的余额为准。">{status?.credits !== undefined ? status.credits.toLocaleString("zh-CN") : "—"}</ProviderRow>
        <div className="canvas-provider-buttons">
            <Button loading={query.isFetching} onClick={() => void query.refetch()}>刷新状态</Button>
            {status?.available && !connected && <Button type="primary" loading={authBusy === "begin"} onClick={() => void authorize()}>授权登录</Button>}
        </div>
        {challenge && !connected && <section className="canvas-provider-authorization" aria-label="即梦授权">
            <p>在即梦网页输入授权码 <strong>{challenge.userCode}</strong>，完成后回这里检查。</p>
            <div className="canvas-provider-buttons">
                <OpenProviderPage url={challenge.verificationUrl}>打开即梦授权页</OpenProviderPage>
                <Button loading={authBusy === "check"} onClick={() => void confirmAuthorization()}>检查授权</Button>
            </div>
        </section>}
        {authMessage && <p role="status">{authMessage}</p>}
    </>;
}

function OpenAIBillingSettings() {
    const balance = useCanvasProviderDisplay(state => state.openAIBalance);
    const show = useCanvasProviderDisplay(state => state.openAIVisible);
    const setShow = useCanvasProviderDisplay(state => state.setOpenAIVisible);
    const setBalance = useCanvasProviderDisplay(state => state.setOpenAIBalance);
    const [org, setOrg] = useState(balance?.org || "");
    const [amount, setAmount] = useState(balance ? String(balance.amount) : "");
    const validAmount = /^-?\d+(\.\d{1,2})?$/.test(amount.trim()) && Number.isFinite(Number(amount));
    return <div className="canvas-provider-settings">
        <ProviderRow title="显示顶栏 OpenAI 余额" detail="从画布顶栏打开账单设置，查看最近记录。">
            <Switch aria-label="显示顶栏 OpenAI 余额" checked={show} onChange={setShow} />
        </ProviderRow>
        <ProviderRow title="使用已登录的浏览器" detail="余额和账单以 OpenAI API 平台对应组织显示为准。">
            <OpenProviderPage url={openAIBillingURL}>打开官方账单</OpenProviderPage>
        </ProviderRow>
        <ProviderRow title="最近记录的 API 余额" detail={balance ? `手动记录于 ${new Date(balance.checkedAt).toLocaleString("zh-CN")}` : "从官方账单查看余额后，可在下方记录。"}>
            {balance ? usdBalance.format(balance.amount) : "—"}
        </ProviderRow>
        <details className="canvas-provider-billing">
            <summary>手动记录余额</summary>
            <form className="canvas-provider-billing-form" onSubmit={event => {
                event.preventDefault();
                if (validAmount) setBalance(Number(amount), org.trim());
            }}>
                <label>账单所属组织<Input placeholder="org-…（选填）" value={org} maxLength={100} onChange={event => setOrg(event.target.value)} /></label>
                <label>余额（美元）<Input inputMode="decimal" placeholder="例如 25.50" value={amount} maxLength={20} onChange={event => setAmount(event.target.value)} /></label>
                <Button htmlType="submit" disabled={!validAmount}>记录余额</Button>
            </form>
        </details>
    </div>;
}
