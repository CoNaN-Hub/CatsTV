import { useState } from "react";
import { Check, ChevronDown } from "lucide-react";
import { Button, Menu, MenuItem, MenuTrigger, Popover, Separator } from "react-aria-components";
import "./assistant-effort-menu.css";

const labels: Record<string, string> = {
    none: "关闭", minimal: "极低", low: "低", medium: "中", high: "高",
    xhigh: "超高", max: "最高", ultra: "Ultra", persistent: "持续",
};

export function effortLabel(level: string) {
    return Object.hasOwn(labels, level) ? labels[level] : level;
}

export function AssistantEffortMenu({ levels, value, modelDefault, onChange }: {
    levels: string[];
    value: string;
    modelDefault?: string;
    onChange: (level?: string) => void;
}) {
    // Keep this overlay inside the model dialog so choosing a level doesn't dismiss both menus.
    const [container, setContainer] = useState<HTMLDivElement | null>(null);
    const follow = "跟随 Codex";
    return <div className="channel-model-thinking" ref={setContainer}>
        <span>思维强度</span>
        <MenuTrigger>
            <Button className="assistant-effort-trigger" aria-label="思维强度">
                <span>{value ? effortLabel(value) : follow}</span><ChevronDown size={14} aria-hidden />
            </Button>
            <Popover placement="top end" offset={5} className="assistant-effort-popover" data-canvas-keyboard-scope data-canvas-no-zoom
                UNSTABLE_portalContainer={container ?? undefined}>
                <Menu className="assistant-effort-options" aria-label="思维强度" selectionMode="single" disallowEmptySelection
                    selectedKeys={[value || "_inherit"]} onSelectionChange={keys => {
                        if (keys !== "all") onChange(levels.find(level => keys.has(level)));
                    }}>
                    <MenuItem id="_inherit" textValue={follow}>
                        <span>{follow}</span>{!value && <Check size={14} aria-hidden />}
                    </MenuItem>
                    <Separator />
                    {levels.map(level => <MenuItem id={level} key={level} textValue={effortLabel(level)}>
                        <span>{effortLabel(level)}</span>
                        {level === modelDefault && <small>模型默认</small>}
                        {level === value && <Check size={14} aria-hidden />}
                    </MenuItem>)}
                </Menu>
            </Popover>
        </MenuTrigger>
    </div>;
}
