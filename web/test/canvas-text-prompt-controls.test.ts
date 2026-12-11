import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "bun:test";
import { CanvasConfigComposer } from "../src/components/canvas/canvas-config-composer";
import { createModelChannel, defaultConfig, normalizeConfigSnapshot } from "../src/stores/use-config-store";

function fixtureConfig() {
    const channel = createModelChannel({
        id: "beeftv",
        name: "BeefTV",
        scope: "system",
        pinned: true,
        credentialRef: "beeftv",
        baseUrl: "https://beeftv.app/v1",
        models: ["wan3.0-video", "gpt-image-1"],
    });
    return normalizeConfigSnapshot({
        config: {
            ...defaultConfig,
            channels: [channel],
            model: "beeftv::wan3.0-video",
            videoModel: "beeftv::wan3.0-video",
            imageModel: "beeftv::gpt-image-1",
        },
    }).config;
}

test("the configuration composer does not expose the node prompt tools", () => {
    const composerHtml = renderToStaticMarkup(
        createElement(CanvasConfigComposer, {
            config: fixtureConfig(),
            generationMode: "video",
            model: "beeftv::wan3.0-video",
            value: "镜头",
            inputs: [],
            onChange: () => {},
            onClose: () => {},
        }),
    );
    expect(composerHtml).not.toContain('aria-label="更多工具"');
    expect(composerHtml).not.toContain('aria-label="预设"');
    expect(composerHtml).not.toContain('aria-label="打开提示词预设"');
});
