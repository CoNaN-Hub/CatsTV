import { useEffect, useRef, useState } from "react";
import { Alert, Button, Input, Select } from "antd";
import { Pencil, Sparkles } from "lucide-react";
import { useInterfaceLanguage } from "@/stores/use-interface-language";
import { CAPABILITY_LABELS } from "@/lib/model-service-presets";
import type { ModelProtocolDefinition } from "@/lib/model-protocols";
import { availableToolModels, useEffectiveToolConfig } from "@/services/tool-generation/model-policy";
import { runBackendGenerationTask } from "@/services/api/generation-task";
import { modelOptionLabel, type ModelCapability, type ModelChannel } from "@/stores/use-config-store";
import { assistantPrompt, parseAssistantReply, proposeConnection, type ConnectionProposal } from "@/lib/service-assistant";

type Props = {
    draft: ModelChannel;
    providerUrl?: string;
    protocols: ModelProtocolDefinition[];
    loading: boolean;
    onApply: (proposal: ConnectionProposal) => void;
    onManual: () => void;
};

export function ServiceAssistantPanel({ draft, providerUrl, protocols, loading, onApply, onManual }: Props) {
    const english = useInterfaceLanguage(state => state.language === "en-US");
    const config = useEffectiveToolConfig();
    const models = availableToolModels(config, "text");
    const [engine, setEngine] = useState("");
    const [document, setDocument] = useState("");
    const [model, setModel] = useState("");
    const [capability, setCapability] = useState<ModelCapability>();
    const [error, setError] = useState("");
    const [busy, setBusy] = useState(false);
    const pending = useRef<AbortController | null>(null);
    useEffect(() => () => pending.current?.abort(), []);

    async function fill() {
        if (busy || loading) return;
        setError("");
        const input = { document: document.trim(), model: model.trim(), capability };
        const controller = new AbortController();
        pending.current = controller;
        setBusy(true);
        try {
            let hints;
            if (engine) {
                if (!models.includes(engine)) throw new Error("对话模型不可用，请重新选择。");
                const prompt = assistantPrompt(input, protocols);
                const result = await runBackendGenerationTask({
                    mode: "text", prompt,
                    config: { ...config, model: engine, textModel: engine, systemPrompt: "" },
                    signal: controller.signal,
                }).catch(() => { throw new Error("对话模型暂时无法解析，请改用本地识别或手动配置。"); });
                if (controller.signal.aborted) return;
                hints = parseAssistantReply(result.text || "", input);
            }
            const proposal = proposeConnection(input, draft, protocols, hints);
            if (providerUrl && new URL(proposal.baseUrl).origin !== new URL(providerUrl).origin) {
                throw new Error("示例与所选服务商的地址不同。要接入其他地址，请选择第三方模型服务。");
            }
            onApply(proposal);
        } catch (err) {
            if (!controller.signal.aborted) setError(err instanceof Error ? err.message : "请检查接口信息后重试。");
        } finally {
            if (!controller.signal.aborted) setBusy(false);
        }
    }

    return <div className="service-assistant">
        <div className="service-assistant-source">
            <label htmlFor="assistant-source">接口说明或请求示例</label>
            {models.length > 0 && <Select aria-label="识别方式" size="small" value={engine} onChange={setEngine} disabled={busy}
                options={[{ value: "", label: "本地识别" }, ...models.map(value => ({ value, label: modelOptionLabel(config, value) }))]} />}
        </div>
        <Input.TextArea id="assistant-source" aria-label="接口说明或请求示例" autoComplete="off" spellCheck={false}
            value={document} rows={5} maxLength={16000} disabled={busy} onChange={e => setDocument(e.target.value)}
            placeholder={providerUrl ? "已带入服务地址。可粘贴请求示例，或直接在下方填写模型 ID 并选择类型。" : '粘贴服务地址或 cURL 示例，如\nPOST https://api.example.com/v1/chat/completions\n{ "model": "my-model" }'} />
        <p>{engine ? "接口说明和模型 ID 将发送给所选对话模型，可能产生费用。" : "在本机识别，无需配置对话模型。"}请在下一步单独填写密钥。</p>
        <div className="service-assistant-model">
            <div><label htmlFor="assistant-model">模型 ID</label>
                <Input id="assistant-model" placeholder="可从示例中提取" autoComplete="off" value={model} maxLength={200} disabled={busy} onChange={e => setModel(e.target.value)} />
            </div>
            <div><label htmlFor="assistant-kind">模型类型</label>
                <Select id="assistant-kind" aria-label="模型类型" placeholder="自动识别" allowClear value={capability} disabled={busy}
                    options={Object.entries(CAPABILITY_LABELS).map(([value, label]) => ({ value, label }))} onChange={setCapability} />
            </div>
        </div>
        {error && <Alert type="error" title={error} showIcon />}
        <div className="service-assistant-actions">
            <Button type="text" icon={<Pencil size={14} />} onClick={onManual}>{english ? "Manual setup" : "手动配置"}</Button>
            <Button type="primary" icon={<Sparkles size={15} />} loading={busy} disabled={loading || (!document.trim() && !model.trim())} onClick={() => void fill()}>识别并填写</Button>
        </div>
    </div>;
}
