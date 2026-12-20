import { expect, test } from "bun:test";
import { withMediaDefaults, type AssistantGenerationPreferences } from "@/lib/canvas/assistant-generation-preferences";
import { resolveNativeSettings } from "@/lib/canvas/native-model-settings";
import type { NativeModelOptions } from "@/services/api/local-creation";

test("对话只改了 2K，也要把已展示的画幅和推理档位带到 Super Agent", () => {
    const withImageDefaults = (prefs: AssistantGenerationPreferences, spec?: NativeModelOptions) => withMediaDefaults(prefs, "image", spec);
    const image = { model: "local-pippit::图片模型 2.5 Pro", resolution: "2K" };
    const options: NativeModelOptions = {
        ratios: ["16:9", "1:1"], resolutions: ["1K", "2K"], defaults: { ratio: "16:9", resolution: "1K" },
        extra: [{ key: "effort", label: "推理强度", values: ["low", "high"], default: "low" }],
    };
    expect(withImageDefaults({ image }, options).image).toEqual({ ...image, size: "16:9", modelParams: { effort: "low" } });
    const explicit = { image: { ...image, size: "1:1", modelParams: { effort: "high" } } };
    expect(withImageDefaults(explicit, options)).toEqual(explicit);
    expect(withImageDefaults({ image }, undefined)).toEqual({ image });
    const invalid = { image: { ...image, size: "9:16" } };
    expect(withImageDefaults(invalid, options)).toEqual(invalid);
    expect(withImageDefaults({}, options)).toEqual({});
    expect(withImageDefaults({ image: { model: "other::2.5 Pro" } }, options)).toEqual({ image: { model: "other::2.5 Pro" } });
});

test("native defaults follow the exact image/video slot without inventing audio settings or overwriting explicit choices", () => {
    const original = {
        image: { model: "local-lovart::studio/art" },
        video: { model: "local-dreamina::movie", size: "9:16" },
        speech: { model: "local-libtv::voice", voice: "speaker", modelParams: { speed: "1.1" } },
    };
    const options = { ratios: ["16:9", "9:16"], resolutions: ["720p"], durations: [5, 10], defaults: { ratio: "16:9", resolution: "720p", durationSeconds: 5 } };
    const prefs = withMediaDefaults(original, "image", { ratios: ["16:9"], defaults: { ratio: "16:9" } });
    expect(prefs.image).toEqual({ model: "local-lovart::studio/art", size: "16:9" });
    expect(withMediaDefaults(prefs, "video", options)).toEqual({
        ...prefs, video: { ...original.video, resolution: "720p", durationSeconds: 5 },
    });
    expect(withMediaDefaults(original, "speech", options)).toEqual(original);
    const invalid = { ...original, video: { ...original.video, size: "1:1" } };
    expect(withMediaDefaults(invalid, "video", options)).toEqual(invalid);
    const automatic = { ...options, durations: [-1, 10], defaults: { durationSeconds: -1, durationAuto: true } };
    expect(withMediaDefaults(original, "video", automatic).video?.durationSeconds).toBeUndefined();
    expect(original.image).toEqual({ model: "local-lovart::studio/art" });
});

const restricted: NativeModelOptions = {
    ratios: ["adaptive", "16:9"], resolutions: ["720p", "1080p"], durations: [5, 10, 30],
    defaults: { ratio: "adaptive", resolution: "720p", durationSeconds: 10 },
    limits: {
        resolution: { ratio: { adaptive: ["720p"], "16:9": ["720p", "1080p"] } },
        ratio: { resolution: { "720p": ["adaptive", "16:9"], "1080p": ["16:9"] } },
        durationSeconds: { resolution: { "1080p": ["5", "10"] } },
    },
};

test("显式分辨率优先于未选画幅，按约束匹配可用组合，仅提示实际调整的时长", () => {
    const draft = { resolution: "1080", durationSeconds: 30 };
    const result = resolveNativeSettings(draft, restricted);
    expect(result.settings).toMatchObject({ ratio: "16:9", resolution: "1080p", durationSeconds: 10 });
    expect(result.adjustment).toMatch(/时长 30 秒 → 10 秒/);
    expect(result.adjustment).not.toMatch(/画幅|分辨率/);
    expect(draft).toEqual({ resolution: "1080", durationSeconds: 30 });
});

test("同一分辨率和画幅的不同写法采用渠道原值，不提示变更", () => {
    const result = resolveNativeSettings({ ratio: "16:9", resolution: "4K" }, { ratios: ["16x9"], resolutions: ["2160p"] });
    expect(result.settings).toMatchObject({ ratio: "16x9", resolution: "2160p" });
    expect(result.adjustment).toBeUndefined();
});

test("双向限制的画幅和分辨率仍能切换组合，不会被上次选择锁住", () => {
    const first = resolveNativeSettings({ ratio: "16:9", resolution: "1080p" }, restricted);
    expect(first.lists.ratio).toContain("adaptive");
    const next = resolveNativeSettings({ ...first.settings, ratio: "adaptive" }, restricted);
    expect(next.settings).toMatchObject({ ratio: "adaptive", resolution: "720p" });
    expect(next.lists.resolution).toEqual(["720p"]);
    expect(next.adjustment).toContain("分辨率 1080p → 720p");
});

test("渠道没声明默认值时不构造参数，提示词冲突仍按用户原文提示", () => {
    const options = { ratios: ["9:16"], durations: [5, 10], resolutions: ["480p"] };
    const unselected = resolveNativeSettings({}, options);
    expect(unselected.settings.ratio).toBeUndefined();
    expect(unselected.settings.resolution).toBeUndefined();
    expect(unselected.settings.durationSeconds).toBeUndefined();
    const incompatible = resolveNativeSettings({ durationSeconds: 30 }, options, { ratio: "16:9" });
    expect(incompatible.error).toContain("16:9");
    expect(incompatible.adjustment).toContain("时长 30 秒 → 由渠道决定");
});
