import { Button, Popover } from "antd";
import { Cpu } from "lucide-react";

import { localModelNames, toolLocalModels, type ToolLocalModelStatus } from "./tool-local-models";

export function ToolLocalModelButton({ toolId, status }: { toolId: string; status?: ToolLocalModelStatus }) {
    const models = toolLocalModels(toolId);
    if (!models.length) return null;

    return <Popover trigger="click" placement="bottom" title="本地模型" content={
        <dl className="tools-model-details">
            {models.map(({ id, action }) => <div key={id}>
                <dt>{localModelNames[id]}{status?.[id] === undefined ? null :
                    <span data-ready={status[id]}>{status[id] ? "当前可用" : "当前不可用"}</span>}
                </dt>
                <dd>{action}</dd>
            </div>)}
        </dl>
    }>
        <Button type="text" className="tools-model-button" icon={<Cpu size={15} aria-hidden="true" />}>本地模型</Button>
    </Popover>;
}
