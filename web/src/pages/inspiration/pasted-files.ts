export type TextReference = { path: string; body: string };

function validPath(path: string) {
    return !/[\\:*?"<>|]/.test(path) && !path.split("/").some(part =>
        !part || part === "." || part === ".." || part !== part.trim() || part.toLowerCase() === "skill.md");
}

export function checkReferences(body: string, refs: TextReference[]) {
    const paths = new Set<string>();
    for (const ref of refs) {
        const path = ref.path.trim();
        if (!validPath(path) || !/\.(md|markdown|txt|json|yaml|yml|csv)$/i.test(path)) {
            return { error: "请填写相对路径，支持 Markdown、TXT、JSON、YAML 和 CSV。", missing: [] };
        }
        if (paths.has(path.toLowerCase())) return { error: "文件名重复，请检查 " + path, missing: [] };
        paths.add(path.toLowerCase());
    }
    const missing = new Set<string>();
    const supplied = new Set(refs.map(ref => ref.path.trim()));
    for (const file of [{ path: "SKILL.md", body }, ...refs]) {
        const dir = file.path.trim().split("/").slice(0, -1);
        const pattern = /(?:^|[\s(`"'（【「；，、：*])(?:\.\/)?((?:(?:references|assets|scripts)\/[\p{L}\p{N}_./-]+\.[a-z0-9]+)|(?:\.\.\/)*[\p{L}\p{N}_./-]+\.(?:md|markdown|txt|json|yaml|yml|csv))\b/gimu;
        for (const match of file.body.matchAll(pattern)) {
            const raw = match[1];
            const parts = [...dir];
            for (const part of raw.split("/")) {
                if (part === ".." && parts.length) parts.pop();
                else parts.push(part);
            }
            const relative = parts.join("/");
            if (supplied.has(raw) || supplied.has(relative) || relative === "SKILL.md") continue;
            const path = /^(references|assets|scripts)\//i.test(raw) ? raw : relative;
            if (validPath(path)) missing.add(path);
        }
    }
    return { error: "", missing: [...missing] };
}

export async function pastedFile(body: string, refs: TextReference[]) {
    if (!refs.length) return new File([body], "SKILL.md", { type: "text/markdown" });
    const { strToU8, zipSync } = await import("fflate");
    const files = Object.fromEntries(refs.map(ref => [ref.path.trim(), strToU8(ref.body)]));
    const bytes = zipSync({ "SKILL.md": strToU8(body), ...files });
    return new File([new Uint8Array(bytes)], "skill.zip", { type: "application/zip" });
}
