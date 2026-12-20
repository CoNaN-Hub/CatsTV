import { expect, test } from "bun:test";
import type { AtelierModel } from "../src/services/tool-generation/bridge";
import { rankVisualModels, routeFor } from "../src/services/tool-generation/visual-routing";

const basic: AtelierModel = { id: "a", label: "A", preferred: true, ratios: [], resolutions: [], durations: [] };
const edit = { ...basic, id: "e", preferred: false, supportsImageReference: true, maxImages: 2, priority: 4 };
const mask = { ...edit, id: "m", priority: undefined, supportsMask: true };
const layer = { ...edit, id: "l", supportsImageLayers: true, maxImages: 1 };
const movie = { ...basic, id: "v", supportsFirstFrame: true, durations: ["10","5"], resolutions: ["1080p", "720p"] };

test("按操作验证参考图上限、蒙版、分层及首帧，排除仅文生图和文生视频", () => {
    expect(rankVisualModels([basic,edit,mask],"expand",1).map(x => x.id)).toEqual(["m","e"]);
    expect(rankVisualModels([basic,mask,layer,edit],"layers",1)).toEqual([layer]);
    expect(rankVisualModels([basic,layer,edit],"edit",2)).toEqual([edit]);
    expect(rankVisualModels([basic,movie],"animate",1)).toEqual([movie]);
    expect(rankVisualModels([basic],"animate",1)).toEqual([]);
});

test("扩图选最接近目标的档位，遵守尺寸联动并保留可用的高画质配置", () => {
    const model = { ...mask, ratios: ["3:4","16:9","1:1"], resolutions: ["1K","2K","4K"], highestQuality: "high",
        limits: { resolution: { ratio: { "16:9": ["1K","4K"] } } } };
    expect(routeFor(model,"expand",1812,1000)).toMatchObject({ label: "A", ratio: "16:9", resolution: "4K", nativeMask:true, quality:"high" });
    expect(routeFor(model,"redraw",1500,2096)).toMatchObject({ratio:"3:4",resolution:"2K"});
    expect(routeFor(movie,"animate",1024,572)).toMatchObject({duration:5,resolution:"1080p"});
    expect(routeFor(edit,"edit",500,380).ratio).toBeUndefined();
});

test("首选完全匹配的画幅，非标准原图可跟随自适应参数", () => {
    const custom = {...edit, ratios:["adaptive","16:9","1:1"], resolutions:["1K","2K"]};
    expect(routeFor(custom,"expand",1024,768)).toMatchObject({ratio:"adaptive",resolution:"2K"});
    expect(routeFor(custom,"expand",2048,1152)).toMatchObject({ratio:"16:9"});
    expect(routeFor(custom,"animate",1456,816)).toMatchObject({ratio:"16:9"});
});

test("动图允许带参考图的图片接口和同名视频接口，参数按实际类型隔离", () => {
    const picture = { ...edit, motionKind: "image" as const, ratios: ["1:1", "16:9"], resolutions: ["1K", "2K"], durations: ["10"] };
    const video = { ...movie, motionKind: "video" as const, id: picture.id };
    const textOnly = { ...basic, motionKind: "image" as const };
    const options = rankVisualModels([textOnly, picture, video, { ...picture, maxImages: 0 }], "animate");
    expect(options).toHaveLength(2);
    expect(options).toContain(picture);
    expect(options).toContain(video);
    const still = routeFor(picture, "animate", 1456, 816);
    expect(still).toMatchObject({ motionKind: "image", ratio: "16:9", resolution: "2K" });
    expect(still.duration).toBeUndefined();
    expect(routeFor(video, "animate", 1456, 816)).toMatchObject({ motionKind: "video", duration: 5, resolution: "1080p" });
});
