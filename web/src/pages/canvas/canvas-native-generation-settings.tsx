import { useState } from "react";
import { Popover } from "antd";
import { Settings2, RefreshCw } from "lucide-react";
import { commonLabels, valueLabel, type CommonKey } from "@/lib/canvas/native-model-settings";
import type { ModelField } from "@/services/api/local-creation";
import { useNativeModelSettings, type NativeModelControls, type NativeOptionsProps } from "./use-native-model-settings";
import "./canvas-native-node-controls.css";

const dreaminaLabels = { ratio: "即梦画幅", resolution: "即梦分辨率", durationSeconds: "即梦视频时长" };

function CommonSelect({ control, name }: { control: NativeModelControls; name: CommonKey }) {
    const { provider, options, current, lists, flags, update } = control;
    const values = lists[name];
    if (!values.length) return null;
    const selected = current[name];
    const automatic = name === "durationSeconds" && options?.defaults?.durationAuto;
    const initial = options?.defaults?.[name];
    const fromPrompt = name === "ratio" && flags?.ratio;
    const label = commonLabels[name];
    const exact = name === "ratio" && control.settings.modelParams?.size;
    const placeholder = exact ? "随尺寸 " + (valueLabel(exact).split(" · ")[1] ?? exact) :
        automatic ? "自动时长" : provider === "google-flow" ? "沿用网页设置" :
        provider === "codex" ? "不限定" : "未指定";
    return <label>{label}
        <select aria-label={provider === "dreamina" ? dreaminaLabels[name] : label}
            value={selected} onChange={event => update(name, event.target.value || undefined)}>
            {(!initial || fromPrompt || !selected) && <option value="">{fromPrompt ? "清除提示词画幅" : placeholder}</option>}
            {selected && !values.includes(selected) && <option disabled value={selected}>{selected}（不支持）</option>}
            {values.map(value => <option key={value} value={value}>{name === "durationSeconds" ? value + " 秒" : valueLabel(value)}</option>)}
        </select>
    </label>;
}

function ExtraControl({ control, field }: { control: NativeModelControls; field: ModelField }) {
    const [cleared, setCleared] = useState(false);
    const { key, range, label, values } = field;
    const value = control.current[key];
    const update = (v: string) => control.update(key, v || undefined);
    if (range) {
        const bounds = `${range.min} – ${range.max}`;
        return <label className="canvas-native-field">
            <span>{label}</span>
            <input type="number" aria-label={label} min={range.min} max={range.max} step={range.step || "any"}
                placeholder={key === "seed" ? "随机" : bounds}
                value={control.settings.modelParams?.[key] ?? (cleared ? "" : field.default ?? "")}
                onBlur={() => setCleared(false)}
                onChange={event => {
                    setCleared(event.target.value === "");
                    update(event.target.value);
                }} />
            <small>{key === "seed" && range.min === -1 ? "-1 随机，最大 " + range.max : bounds}</small>
        </label>;
    }
    return <label className={values.some(v => /^\d+[×x*]\d+$/i.test(v)) ? "canvas-native-wide" : undefined}>
        {label}
        <select aria-label={label} value={value} onChange={event => update(event.target.value)}>
            {(!field.default || !value) && <option value="">{field.labels?.[""] || "未指定"}</option>}
            {value && !values.includes(value) && <option disabled value={value}>{value}（不支持）</option>}
            {values.map(v => <option key={v} value={v}>{valueLabel(v, field)}</option>)}
        </select>
    </label>;
}

export function NativeModelForm({ control }: { control: NativeModelControls }) {
    const { dynamic, provider, kind, settings, options, voiceInput, fields, lists, flags, refresh, update } = control;
    const hasOptions = fields.length || Object.values(lists).some(list => list.length);
    const promptKeys = [
        flags?.ratio && "画幅",
        ...fields.filter(field => flags?.modelParams?.[field.key]).map(field => field.label),
    ].filter(Boolean);
    return <>
        {control.loading && <p className="canvas-native-settings-note" role="status">正在读取模型规格…</p>}
        {control.unavailable && <p className="canvas-native-settings-note" role="alert">暂时读不到该模型的规格。<button type="button" onClick={refresh}>重新读取</button></p>}
        {!options && !control.loading && !control.unavailable && <p className="canvas-native-settings-note">
            {dynamic ? "选择具体模型后可以设置参数。" : kind === "audio" ? "音频规格由网页控制，可在提示词中说明风格和时长。" : "网页未开放这些选项，可在提示词里说明构图和比例。"}
        </p>}
        {options && !hasOptions && !voiceInput && <p className="canvas-native-settings-note">该模型未返回可调参数。</p>}
        {promptKeys.length > 0 && <p className="canvas-native-settings-note">{promptKeys.join("、")}来自提示词，修改时会同步更新提示词。</p>}
        {control.adjustment && <p className="canvas-native-settings-note" role="status">{control.adjustment}</p>}
        {lists.ratio.length > 0 && fields.some(field => field.key === "size") && <p className="canvas-native-settings-note">画幅和像素尺寸选一项即可，以最后选择为准。</p>}
        {(["ratio", "resolution", "durationSeconds"] as const).map(key => <CommonSelect key={key} control={control} name={key} />)}
        {voiceInput && <label className="canvas-native-wide">音色 ID<input aria-label="LibTV 音色 ID" maxLength={128} value={settings.voice ?? ""}
            onChange={e => update("voice", e.target.value)} /></label>}
        {fields.map(field => <ExtraControl key={field.key} control={control} field={field} />)}
        {provider === "google-flow" && kind === "image" && <label>思考等级<select aria-label="思考等级" value={settings.thinking ?? ""}
            onChange={e => update("thinking", e.target.value || undefined)}>
            <option value="">沿用网页设置</option><option value="low">低</option><option value="medium">中</option><option value="high">高</option>
        </select></label>}
        {provider === "codex" && kind === "image" && <p className="canvas-native-settings-note">画幅和分辨率会写入 Codex 的创作指令，实际像素以成图为准。</p>}
        {provider === "google-flow" && kind !== "audio" && <p className="canvas-native-settings-note">提交时在 Flow 网页核对选项，不支持的组合会停止提交。</p>}
        {dynamic && options && <button className="canvas-native-refresh" type="button" onClick={refresh} disabled={control.refreshing}>
            <RefreshCw size={13} aria-hidden/>{control.refreshing ? "正在更新…" : "刷新规格"}
        </button>}
    </>;
}

export function NativeSettingsButton({ control, locked = false }: { control: NativeModelControls; locked?: boolean }) {
    if (control.kind === "text" || (locked && !control.summary)) return null;
    const { caption, error } = control;
    const trigger = <button type="button" disabled={locked} aria-label={`高级设置：${caption}`}
        title={locked ? `本次提交 · ${caption}` : `高级设置 · ${caption}`}
        className="canvas-node-composer-settings-trigger canvas-node-composer-model-parameters">
        <Settings2 size={14} aria-hidden /><span className="truncate">{caption}</span>
    </button>;
    if (locked) return trigger;
    const content = <div className="canvas-native-node-selectors" data-canvas-no-zoom data-canvas-wheel-scroll onPointerDown={event => event.stopPropagation()}>
        <NativeModelForm control={control} />
        {error && <p className="canvas-native-settings-note" role="alert">{error}</p>}
    </div>;
    return <Popover trigger="click" placement="topRight" destroyOnHidden content={content}>
        {trigger}
    </Popover>;
}

export function CanvasNativeGenerationSettings(props: NativeOptionsProps) {
    const control = useNativeModelSettings(props);
    return <NativeSettingsButton control={control} />;
}
