import { expect, test } from "bun:test";
import { direct, wantsPrevis } from "../src/components/canvas/previs/agent";

test("ordinary requests and questions stay with the canvas assistant", () => {
    expect(wantsPrevis("播放", false)).toBe(false);
    expect(wantsPrevis("如何制作白模预演？", true)).toBe(false);
    expect(wantsPrevis("不要生成白模预演", false)).toBe(false);
    expect(wantsPrevis("检查穿帮", true)).toBe(true);
    expect(wantsPrevis("导出分镜脚本", true)).toBe(true);
});

test("a question in dialogue does not turn the script into a help request", () => {
    const script = "白模预演：咖啡馆\n夏禾：我来还书。\n林舟：书签呢？";
    expect(wantsPrevis(script, false)).toBe(true);
    expect(direct(script, false)?.op).toBe("generate");
    expect(direct("白模预演：本地规则排演：" + script, true)?.op).toBe("local");
});

test("specific shot commands preserve scope and do not regenerate the scene", () => {
    expect(direct("第二镜推近", true)).toEqual({ op: "camera", shots: [2], zoom: "in" });
    expect(direct("第 3 镜解锁", true)).toEqual({ op: "lock", shots: [3], unlock: true });
    expect(direct("第 3 镜锁定", true)?.unlock).toBe(false);
    expect(direct("第二镜推近，再让演员转身", true)).toBeUndefined();
});

test("opening the studio alone never dispatches a generation", () => {
    for (const existing of [true, false]) {
        expect(direct("打开白模预演工作台", existing)?.op).toBe("reply");
        expect(direct("新建一个 AI 白模预演节点", existing)?.op).toBe("reply");
    }
});
