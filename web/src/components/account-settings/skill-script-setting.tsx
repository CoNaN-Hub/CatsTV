import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { App, Button, Switch } from "antd";

import { getActiveUserScope } from "@/lib/user-scope";
import { getAssistantSettings, isAssistantSettingsUnavailableError, updateAssistantSettings } from "@/services/api/assistant-settings";

export function SkillScriptSetting() {
    const { message } = App.useApp();
    const client = useQueryClient();
    const queryKey = ["assistant-settings", getActiveUserScope()];
    const settings = useQuery({ queryKey, queryFn: getAssistantSettings, retry: false, refetchOnWindowFocus: false });
    const save = useMutation({
        mutationFn: updateAssistantSettings,
        onSuccess: value => { client.setQueryData(queryKey, value); },
        onError: error => { void message.error(error.message || "技能脚本设置保存失败"); },
    });
    if (isAssistantSettingsUnavailableError(settings.error)) return null;
    return <div className="account-setting-row">
        <div>
            <h3>自动运行技能脚本</h3>
            <p id="skill-script-note">{settings.isError ? "无法读取技能脚本设置" : "开启后，画布助手运行技能中的脚本前不再请求确认。"}</p>
        </div>
        {settings.isError ? <Button onClick={() => void settings.refetch()}>重试</Button> :
            <Switch aria-label="自动运行技能脚本" aria-describedby="skill-script-note" checked={settings.data?.skillScriptAutoRun ?? false}
                loading={settings.isFetching || save.isPending} disabled={!settings.isSuccess || settings.isFetching || save.isPending}
                onChange={checked => save.mutate({ skillScriptAutoRun: checked })} />}
    </div>;
}
