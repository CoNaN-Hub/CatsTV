import { Select } from "antd";
import { useEffect, useState } from "react";
import { getLocalWaitLimit, setLocalWaitLimit } from "@/services/api/local-creation";

export function ModelWaitSetting() {
    const [minutes, setMinutes] = useState<number>();
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState("");
    useEffect(() => {
        const controller = new AbortController();
        void getLocalWaitLimit(controller.signal).then(value => setMinutes(value.minutes))
            .catch(() => { if (!controller.signal.aborted) setError("暂时无法读取本机设置"); });
        return () => controller.abort();
    }, []);
    async function change(value: number) {
        setSaving(true);
        setError("");
        try { setMinutes((await setLocalWaitLimit(value)).minutes); }
        catch { setError("保存失败，仍沿用原设置"); }
        finally { setSaving(false); }
    }
    return <div className="account-setting-row">
        <div><h3>本机模型等待上限</h3>
            <p>对新的本机对话请求、Skill 重建和本机渠道任务生效。停止等待后，远端任务可能仍在运行。</p>
            {error && <p role="alert">{error}</p>}
        </div>
        <Select aria-label="本机模型等待上限" style={{ minWidth: 128 }} value={minutes} placeholder="读取设置"
            disabled={minutes === undefined || saving} loading={saving} onChange={change}
            options={[0, 5, 15, 30, 60, 120, 360, 1440].map(value => ({ value, label: value ? value + " 分钟" : "不限时" }))} />
    </div>;
}
