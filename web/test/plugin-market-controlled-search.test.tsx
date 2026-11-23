import { expect, test } from "bun:test";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { activate } from "../../plugin-packages/beeftv-plugin-market/client/index.js";
import type { PluginCenterSectionProps } from "@/lib/plugins/plugin-types";

test("the embedded market uses the shared search and standalone market keeps its own controls", () => {
    let view: React.ComponentType<PluginCenterSectionProps> | undefined;
    activate({ React, contribute: (_slot: string, entry: { render: React.ComponentType<PluginCenterSectionProps> }) => { view = entry.render; } });
    const Market = view!;
    const Stub = () => null;
    const props = { pluginId: "beeftv-plugin-market", Card: Stub, Button: Stub, DetailsModal: Stub, Markdown: Stub, RegistrySelect: Stub } as PluginCenterSectionProps;
    const embedded = renderToStaticMarkup(<Market {...props} search={{ value: "ComfyUI", onClear: () => {} }} />);
    expect(embedded).toMatch(/aria-pressed="true"[^>]*data-testid="market-tab-npm"/);
    expect(embedded).not.toContain('aria-label="搜索社区插件"');
    expect(renderToStaticMarkup(<Market {...props} />)).toMatch(/aria-pressed="true"[^>]*data-testid="market-tab-curated"/);
});
