import { Plug } from "lucide-react";
import type { PluginCardProps } from "@/lib/plugins/plugin-types";

export function PluginCard({ name, description, sourceLabel, status, onOpen, openLabel, icon, actions, children, "data-testid": testId }: PluginCardProps) {
    return (
        <section className="product-collection-card plugin-card library-card-surface" data-testid={testId}>
            <div className="plugin-card-top">
                <span className="plugin-card-icon" aria-hidden>{icon ?? <Plug />}</span>
                <div className="plugin-card-actions">{actions}</div>
            </div>
            <button type="button" className="plugin-card-main" aria-label={openLabel || `查看${name}详情`} onClick={onOpen}>
                <div className="plugin-card-heading">
                    <div className="min-w-0 flex-1">
                        <div className="plugin-card-title-row"><h3>{name}</h3></div>
                        <div className="plugin-card-labels"><span className="plugin-source-label">{sourceLabel}</span></div>
                    </div>
                </div>
                <p className="plugin-card-description">{description}</p>
            </button>
            <span role="status" className="plugin-enabled-label">{status}</span>
            {children}
        </section>
    );
}
