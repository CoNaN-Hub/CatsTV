import { checkReferences, pastedFile } from "../src/pages/inspiration/pasted-files";
import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { unzipSync, strFromU8 } from "fflate";
import { collectIdeas, emptyLibrary, featured, githubAddress, installedSkill } from "../src/pages/inspiration/catalog";
import manifest from "../src/pages/inspiration/packs/manifest.json";
import type { Skill } from "../src/services/api/skills";

test("offline packages retain their entry, MIT license, auxiliary files and server identity", async () => {
    for (const item of featured) {
        const meta = manifest[item.pack!];
        const zip = Bun.file(new URL("../src/pages/inspiration/packs/" + item.pack + ".zip", import.meta.url));
        const files = unzipSync(new Uint8Array(await zip.arrayBuffer()));
        expect(strFromU8(files["SKILL.md"])).toContain("name: " + item.pack);
        expect(strFromU8(files["LICENSE.txt"])).toContain("MIT License");
        expect(Object.keys(files)).toHaveLength(meta.files);
        const hash = createHash("sha256");
        for (const name of Object.keys(files).sort()) {
            expect(name).toMatch(/\.(txt|md|json|yaml)$/);
            hash.update(name).update("\0").update(files[name]).update("\0");
        }
        expect(hash.digest("hex")).toBe(meta.hash);
        expect(installedSkill(item, [{ contentHash: meta.hash } as Skill])).toBeDefined();
    }
});

test("subscribing to a curated repository deduplicates the same version without hiding newer releases", () => {
    const item = featured[0];
    const source = { repo: item.repo, items: [item], url: githubAddress(item.repo), checked: 123, commit: item.commit };
    const before = collectIdeas({ ...emptyLibrary, sources: [source] }, []);
    expect(before).toHaveLength(collectIdeas(emptyLibrary, []).length);
    const updated = { ...source, commit: "b".repeat(40) };
    const after = collectIdeas({ ...emptyLibrary, sources: [updated, source] }, []);
    expect(after).toHaveLength(before.length + 1);
    expect(after[0].commit).toBe(item.commit);
    expect(after.at(-1)?.commit).toBe(updated.commit);
    const pinned = { sourceType: "github", sourceCommit: updated.commit, sourceUrl: source.url, sourceSubdir: item.path } as Skill;
    expect(installedSkill(after[0], [pinned])).toBeUndefined();
    expect(installedSkill(after.at(-1)!, [pinned])).toBe(pinned);
});

test("source input stores only public repository and tree URLs", () => {
    expect(githubAddress("org/repo.git")).toBe("https://github.com/org/repo");
    expect(githubAddress("https://github.com/org/repo/tree/main/skills")).toEndWith("/main/skills");
    for (const value of ["https://elsewhere.org/repo", "owner/repo?key=123", "owner/../repo", "https://user@github.com/org/repo"]) {
        expect(() => githubAddress(value)).toThrow();
    }
});

test("pasted references preserve nested paths and contents and reject unsafe names", async () => {
    const body = "参考 [构图](references/composition.md) 和 `references/剪辑.md`";
    const refs = [
        { path: "references/composition.md", body: "See [examples](examples.md)" },
        { path: "references/剪辑.md", body: "镜头一" },
    ];
    expect(checkReferences(body, refs).missing).toEqual(["references/examples.md"]);
    refs.push({ path: "references/examples.md", body: "示例" });
    expect(checkReferences(body, refs)).toEqual({ missing: [], error: "" });
    for (const path of ["../file.md", "/a.md", "skill.md", "references/COMPOSITION.md"]) {
        expect(checkReferences(body, [...refs, { path, body }]).error).toBeTruthy();
    }
    const files = unzipSync(new Uint8Array(await (await pastedFile(body, refs)).arrayBuffer()));
    expect(strFromU8(files["SKILL.md"])).toBe(body);
    for (const ref of refs) expect(strFromU8(files[ref.path])).toBe(ref.body);
    expect(await (await pastedFile(body, [])).text()).toBe(body);
});

test("reconstruction rejects partial results and never replaces original references", async () => {
    const { readRebuild } = await import("../src/pages/inspiration/rebuild");
    const original = { path: "references/a.md", body: "原始内容" };
    const next = { path: "references/b.md", body: "补齐内容" };
    const source = { name: "示例", body: "# 示例\n参考 references/a.md 和 references/b.md", refs: [original], paths: [next.path] };
    const read = (...refs: typeof next[]) => readRebuild(JSON.stringify({ body: "# 改写", refs }), source);
    expect(read(next).refs).toEqual([original, next]);
    expect(read(next).body).toBe(source.body);
    expect(() => read()).toThrow();
    expect(() => read(original)).toThrow();
    expect(() => read({ ...next, body: "参考 references/missing.md" })).toThrow();
    const full = { ...source, body: "", refs: [], paths: [] };
    for (const refs of [[original, original], [{ ...original, path: "references/../a.md" }], [{ ...original, body: "" }]]) {
        expect(() => readRebuild(JSON.stringify({ body: "# 示例\n参考 " + refs[0].path, refs }), full)).toThrow();
    }
});
