import { expect, test } from "bun:test";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { activate, createMarketView, marketCatalog } from "../../plugin-packages/beeftv-plugin-market/client/index.js";
import registry from "../../plugin-packages/beeftv-plugin-market/registry.json";
import type { PluginCenterSectionProps } from "@/lib/plugins/plugin-types";

test("the bundled view and the activated market both keep community options closed during a shared search", () => {
    let view: React.ComponentType<PluginCenterSectionProps> | undefined;
    activate({ React, contribute: (_slot: string, entry: { render: React.ComponentType<PluginCenterSectionProps> }) => { view = entry.render; } });
    const Stub = () => null;
    const props = { pluginId: "beeftv-plugin-market", Card: Stub, Button: Stub, DetailsModal: Stub, Markdown: Stub, RegistrySelect: Stub } as PluginCenterSectionProps;
    for (const Market of [view!, createMarketView(React)]) {
        const embedded = renderToStaticMarkup(<Market {...props} search={{ value: "ComfyUI", onClear: () => {} }} />);
        expect(embedded).toContain("精选推荐");
        expect(embedded).toContain('aria-expanded="false"');
        expect(embedded).not.toContain("社区插件");
        expect(embedded).not.toContain("安装下载源");
    }
});

test("the market keeps four featured plugins and excludes retired entries from catalog and package search results", () => {
    const expected = ["ComfyUI", "RunningHub", "Eagle 素材库", "媒体转换节点"];
    const names = (items: { name: string }[]) => items.map(item => item.name);
    expect(names(registry.plugins.filter(item => item.recommended))).toEqual(expected);
    const remote = registry.plugins.map(item => ({ ...item, recommended: true, installed: true })).reverse();
    const colab = { id: "beeftv-plugin-colab", name: "Google Colab 云端生图", recommended: true };
    const catalog = marketCatalog([colab, ...remote, ...remote]);
    expect(names(catalog.featured)).toEqual(expected);
    expect(names(catalog.community)).toEqual([colab.name, "一键商品主图", "画布便签"]);
    expect(remote.every(item => item.installed && item.recommended)).toBe(true);

    const results = marketCatalog([
        ...registry.builtins,
        { id: "beeftv-plugin-infistar", installed: true },
        { id: "beeftv-plugin-market", installed: true },
        { id: "editor-shell" },
        { id: "prompt-optimizer" },
        { id: "beeftv-plugin-character-replacement", installed: true },
        { packageName: "@beeftv/plugin-ai-art-critique@1.0.0" },
        { id: "different-id", packageName: "beeftv-plugin-prompt-optimizer" },
        colab,
    ]);
    expect(results).toEqual({ featured: [], community: [colab] });
});
