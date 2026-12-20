import { LocalToolInstall } from "@/components/local-tool-install";
import { Button, Popover } from "antd";
import { Cpu } from "lucide-react";

import { localModelNames, toolLocalModels, type ToolLocalModelStatus } from "./tool-local-models";

type ModelDetailsProps = { toolId: string; status?: ToolLocalModelStatus };

export function ToolLocalModelDetails({ toolId, status }: ModelDetailsProps) {
    const models = toolLocalModels(toolId);
    return <dl className="tools-model-details">
        {models.map(({ id, action }) => <div key={id}>
            <dt>{localModelNames[id]}{status?.[id] === undefined ? null :
                <span data-ready={status[id]}>{status[id] ? "当前可用" : "当前不可用"}</span>}
            </dt>
            <dd>{action}</dd>
            <dd><LocalToolInstall id={id === "isnet" ? "cutout" : id === "realesrgan" ? "upscale" : id} /></dd>
        </div>)}
    </dl>;
}

export function ToolLocalModelButton(props: ModelDetailsProps) {
    if (!toolLocalModels(props.toolId).length) return null;
    return <Popover trigger="click" placement="bottom" title="本地模型" content={<ToolLocalModelDetails {...props} />}>
        <Button type="text" className="tools-model-button" icon={<Cpu size={15} aria-hidden="true" />}>本地模型</Button>
    </Popover>;
}
