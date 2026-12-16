import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";

import { resolveDirectorViewportModeHandler } from "@/components/canvas/director/canvas-director-workbench";
import { DirectorPreviewComposer } from "@/components/canvas/director/director-preview-composer";
import { createDirectorBillboard } from "@/lib/canvas/director/director-scene";

describe("导演台成片预演输入条", () => {
    test("预演提供当前镜头意图输入并把变更写回当前镜头", () => {
        let updated = "";
        const element = DirectorPreviewComposer({ prompt: "初始意图", onPromptChange: (value) => { updated = value; } });
        const markup = renderToStaticMarkup(createElement(DirectorPreviewComposer, { prompt: "", onPromptChange: () => {} }));
        const textarea = element.props.children[0];
        textarea.props.onChange({ target: { value: "特写推镜头" } });
        expect(updated).toBe("特写推镜头");
        expect(markup).toContain('aria-label="当前镜头意图"');
        expect(markup).toContain("选中一个元素或机位，描述当前镜头的动作与叙事意图");
    });

    test("场景调度提供搭景指令和添加参考入口", () => {
        const markup = renderToStaticMarkup(createElement(DirectorPreviewComposer, { intent: "scene", prompt: "", onPromptChange: () => {} }));
        expect(markup).toContain('aria-label="场景描述"');
        expect(markup).toContain('placeholder="描述场景，让 Agent 搭建"');
        expect(markup).toContain('aria-label="添加场景参考图片"');
        expect(markup).toContain('aria-label="让 Agent 搭建场景"');
    });

    test("预演隐藏导演视角与方向球工具，但视口仍保留已选取景模式", () => {
        const handler = () => undefined;
        expect(resolveDirectorViewportModeHandler("scene", handler)).toBe(handler);
        expect(resolveDirectorViewportModeHandler("preview", handler)).toBeUndefined();
    });

    test("中文选词、换行、空输入与重复按键均不会提交搭景", () => {
        let sent = 0;
        for (const prompt of ["  ", "加一张桌子"]) {
            const element = DirectorPreviewComposer({ intent: "scene", prompt, onPromptChange() {}, onSubmit: () => { sent++; } });
            const press = (event = {}) => element.props.children[0].props.onKeyDown({ key: "Enter", nativeEvent: {}, preventDefault() {}, ...event });
            press({ nativeEvent: { isComposing: true } });
            press({ shiftKey: true });
            press({ repeat: true });
            press({ keyCode: 229 });
            expect(sent).toBe(0);
            press();
        }
        expect(sent).toBe(1);
    });

    test("场景指令可以添加参考和提交搭景，预演输入器不显示场景操作", () => {
        let addedRef = 0;
        let submitted = 0;
        const sceneElement = DirectorPreviewComposer({
            intent: "scene",
            prompt: "街道",
            onPromptChange: () => {},
            onAddReference: () => { addedRef += 1; },
            onSubmit: () => { submitted += 1; },
        });
        const actions = sceneElement.props.children[1].props.children;
        actions[0].props.onClick();
        actions[1].props.onClick();
        expect(addedRef).toBe(1);
        expect(submitted).toBe(1);

        const billboard = createDirectorBillboard("参考", "local://ref.png", "resource:ref-1");
        expect(billboard.primitive).toBe("plane");
        expect(billboard.storageKey).toBe("resource:ref-1");

        const sceneMarkup = renderToStaticMarkup(createElement(DirectorPreviewComposer, { intent: "scene", prompt: "", onPromptChange: () => {}, onAddReference: () => {}, onSubmit: () => {} }));
        const previewMarkup = renderToStaticMarkup(createElement(DirectorPreviewComposer, { prompt: "", onPromptChange: () => {} }));
        expect(sceneMarkup).toContain('aria-label="添加场景参考图片"');
        expect(sceneMarkup).toContain('aria-label="让 Agent 搭建场景"');
        expect(sceneMarkup).toContain('aria-label="场景描述"');
        expect(previewMarkup).not.toContain('aria-label="添加场景参考图片"');
    });
});
