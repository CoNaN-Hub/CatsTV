import { expect, test } from "bun:test";
import * as routes from "@/lib/workspace-routes";

test("a legacy skill publication link keeps its plan, source and fragment through the catalog", () => {
    const target = routes.legacyApplicationsLocation("skills", "?tab=publish&planId=plan-4&skillId=skill-3", "#review");
    expect(target.pathname).toBe("/tools");
    expect(Object.fromEntries(new URLSearchParams(target.search))).toEqual({
        tab: "skills",
        skillTab: "publish",
        planId: "plan-4",
        skillId: "skill-3",
    });
    expect(target.hash).toBe("#review");
});

test("a legacy plugins link opens the actual plugin market with the existing search query", () => {
    const target = routes.legacyApplicationsLocation("plugins", "?q=media&tab=local", "");
    expect(target.pathname).toBe("/tools");
    expect(Object.fromEntries(new URLSearchParams(target.search))).toEqual({ tab: "plugins", q: "media" });
});


test("old application bookmarks open the corresponding section of the tool workspace", () => {
    expect(routes.legacyApplicationsLocation("applications", "?tab=skills&skillTab=mine&localSkillId=7", "#skill")).toEqual({
        pathname: "/tools", search: "?tab=skills&skillTab=mine&localSkillId=7", hash: "#skill",
    });
    expect(routes.legacyApplicationsLocation("applications", "?tab=featured&q=海报", "").search).toBe("?tab=inspiration&q=%E6%B5%B7%E6%8A%A5");
});
