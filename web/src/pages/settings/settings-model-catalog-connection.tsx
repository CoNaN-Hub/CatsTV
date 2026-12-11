import { App, Button, Input, Popconfirm, Select } from "antd";
import { Trash2 } from "lucide-react";
import { useId, useRef, useState } from "react";

import { localWorkspaceConfig } from "@/lib/user-session";
import { mutateModelConfig } from "@/services/model-config-repository";
import { useConfigStore, type AiConfig, type ModelChannel } from "@/stores/use-config-store";
import { applyModelCatalogConnectionEdit, canEditCatalogConnection, catalogDisplayAddress, modelCatalogKeyPresets, type CatalogConnectionEdit } from "./settings-model-catalog-config";

export function SettingsModelCatalogConnection({ config }: { config: AiConfig }) {
    const [target, setTarget] = useState<string>();
    const [busy, setBusy] = useState<CatalogConnectionEdit["kind"]>();
    const channels = config.channels.filter(canEditCatalogConnection);
    const channel = channels.find(item => item.id === target);
    const targetLabelId = useId();
    return <section aria-label="全局模型连接" className="settings-model-catalog-connection">
        <div className="settings-model-catalog-connection-row">
            <label htmlFor={targetLabelId}>应用渠道</label>
            <Select id={targetLabelId} className="settings-model-catalog-target" value={channel?.id} onChange={setTarget}
                disabled={Boolean(busy) || !channels.length} placeholder={channels.length ? "选择个人渠道" : "请在 API 接入添加个人渠道"}
                options={channels.map(item => ({ value: item.id, label: item.publicAlias || item.name }))} />
        </div>
        <CatalogConnectionFields key={channel?.id || "empty"} config={config} channel={channel} busy={busy} setBusy={setBusy} />
    </section>;
}

function CatalogConnectionFields({ config, channel, busy, setBusy }: {
    config: AiConfig;
    channel?: ModelChannel;
    busy?: CatalogConnectionEdit["kind"];
    setBusy: (value: CatalogConnectionEdit["kind"] | undefined) => void;
}) {
    const { message } = App.useApp();
    const [address, setAddress] = useState<string>();
    const [key, setKey] = useState<string>();
    const [label, setLabel] = useState("");
    const [presetId, setPresetId] = useState("");
    const inFlight = useRef(false);
    const addressId = useId();
    const keyId = useId();
    const presets = channel ? modelCatalogKeyPresets(config, channel) : [];
    const preset = presets.find(item => item.id === presetId);
    const disabled = !channel || Boolean(busy);

    async function save(edit: CatalogConnectionEdit) {
        if (!channel || inFlight.current) return;
        inFlight.current = true;
        setBusy(edit.kind);
        try {
            const saved = await mutateModelConfig(base => {
                const change = applyModelCatalogConnectionEdit(base, channel, edit);
                return { config: change.config, result: change.presetId };
            });
            useConfigStore.getState().replaceConfig(localWorkspaceConfig(saved.config));
            if (edit.kind === "address") {
                setAddress(undefined);
                message.success("已更新此渠道的全局地址");
            } else if (edit.kind === "add-preset") {
                setKey(undefined);
                setLabel("");
                setPresetId(saved.result || "");
                message.success("Key 预设已保存");
            } else if (edit.kind === "remove-preset") {
                setPresetId("");
                setKey(undefined);
                message.success("Key 预设已删除");
            } else {
                setKey(undefined);
                message.success("此渠道的默认 Key 已保存");
            }
        } catch (error) {
            message.error(error instanceof Error ? error.message : "连接配置保存失败");
        } finally {
            inFlight.current = false;
            setBusy(undefined);
        }
    }

    const savedAddress = catalogDisplayAddress(channel?.baseUrl || "");
    const currentKey = preset || channel;
    return <>
        <div className="settings-model-catalog-connection-row">
            <label htmlFor={addressId}>全局地址</label>
            <div className="settings-model-catalog-connection-fields">
                <Input.Password id={addressId} className="settings-model-catalog-address" autoComplete="off" value={address ?? savedAddress}
                    placeholder="输入渠道服务地址" onChange={event => setAddress(event.target.value)} disabled={disabled} />
                <Button loading={busy === "address"} disabled={disabled || !address?.trim() || address.trim() === savedAddress}
                    onClick={() => void save({ kind: "address", value: address || "" })}>应用到全局</Button>
            </div>
        </div>
        <div className="settings-model-catalog-connection-row">
            <label htmlFor={keyId}>全局默认 Key</label>
            <div className="settings-model-catalog-connection-fields">
                <Input.Password id={keyId} className="settings-model-catalog-key" autoComplete="new-password" value={key ?? currentKey?.apiKey ?? ""}
                    placeholder={currentKey?.hasApiKey ? "已保存" : "输入 API Key"} onChange={event => setKey(event.target.value)} disabled={disabled} />
                <Select className="settings-model-catalog-preset" aria-label="Key 预设" value={preset?.id || ""} onChange={value => { setKey(undefined); setPresetId(value); }} disabled={disabled}
                    options={[{ label: "默认 Key", value: "" }, ...presets.map(item => ({ value: item.id, label: item.name }))]} />
                <Input className="settings-model-catalog-key-label" aria-label="自定义标签" placeholder="自定义标签" value={label} maxLength={64}
                    onChange={event => setLabel(event.target.value)} disabled={disabled} />
                <Button autoInsertSpace={false} loading={busy === "add-preset"} disabled={disabled || !label.trim() || !key?.trim()}
                    onClick={() => void save({ kind: "add-preset", label, value: key || "" })}>添加</Button>
                <Button type="primary" loading={busy === "key"} disabled={disabled || (!key?.trim() && !preset)}
                    onClick={() => void save({ kind: "key", value: key, presetId: preset?.id })}>保存 Key</Button>
                {preset && <Popconfirm title="删除此 Key 预设？" description="已应用到渠道的默认 Key 会保留。"
                    okText="删除" cancelText="取消" onConfirm={() => save({ kind: "remove-preset", presetId: preset.id })}>
                    <Button aria-label="删除当前 Key 预设" title="删除当前 Key 预设" icon={<Trash2 size={14} aria-hidden />} disabled={disabled} />
                </Popconfirm>}
            </div>
        </div>
    </>;
}
