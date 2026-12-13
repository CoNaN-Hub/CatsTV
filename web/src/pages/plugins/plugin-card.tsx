import { Cloud, ImagePlus, Library, Plug, Workflow } from "lucide-react";
import type { PluginCardProps } from "@/lib/plugins/plugin-types";

const pluginIcons = new Map([
    ["beeftv-plugin-comfyui", Workflow],
    ["beeftv-plugin-runninghub", Cloud],
    ["beeftv-plugin-eagle-asset-connector", Library],
    ["beeftv-plugin-media-conversion", ImagePlus],
]);

export function PluginCard({ pluginId, name, description, sourceLabel, status, onOpen, openLabel, icon, actions, children, "data-testid": testId }: PluginCardProps & { pluginId?: string }) {
    const Icon = pluginIcons.get(pluginId ?? "") ?? Plug;
    return (
        <article className="plugin-card" data-testid={testId}>
            <div className="plugin-card-top">
                <span className="plugin-card-icon" aria-hidden>{icon ?? <Icon strokeWidth={1.7} />}</span>
                <div className="plugin-card-actions">{actions}</div>
            </div>
            <button type="button" className="plugin-card-main" aria-label={openLabel || `查看${name}详情`} aria-description={sourceLabel} onClick={onOpen}>
                <strong>{name}</strong>
                <span className="plugin-card-description">{description}</span>
            </button>
            {status && <span role="status" className="plugin-enabled-label">{status}</span>}
            {children}
        </article>
    );
}
