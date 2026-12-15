import { describe, expect, test } from "bun:test";
import { installedPlugins } from "@/pages/plugins/installed-plugins";
import type { BackendPlugin } from "@/services/api/plugins";

function plugin(id: string, source: string, kind: "protocol" | "application" = "application", status = "enabled") {
    return {
        manifest: { id, name: id, description: "", contributes: {} },
        source, status, management: { kind },
    } as BackendPlugin;
}

describe("installed plugin catalog", () => {
    const system = [
        plugin("editor-shell", "official"),
        plugin("catstv-plugin-market", "official", "application", "disabled"),
        plugin("catstv-plugin-ll2", "bundled", "protocol"),
        plugin("catstv-plugin-ysdui", "system", "protocol"),
        plugin("catstv-plugin-infistar", "official", "protocol", "disabled"),
        plugin("new-partner", "official", "protocol"),
    ];
    const user = [
        plugin("CommunityApp", "package"),
        plugin("my-provider", "uploaded", "protocol", "disabled"),
        plugin("my-workflow", "local", "application", "disabled"),
    ];
    const all = [...system, ...user];

    test("only counts user extensions, including disabled packages and local directories", () => {
        expect(installedPlugins(system, "", true)).toEqual([]);
        expect(installedPlugins(all, "", true)).toEqual(user);
        expect(installedPlugins(all, "infistar", true)).toEqual([]);
    });

    test("searches names and categories without exposing hidden protocols", () => {
        expect(installedPlugins(all, "  community ", true)).toEqual([user[0]!]);
        expect(installedPlugins(all, "接口插件", true)).toEqual([user[1]!]);
        expect(installedPlugins(all, "模型渠道", false)).toEqual([]);
        expect(installedPlugins(all, "应用插件", false)).toEqual([user[0]!, user[2]!]);
    });
});
