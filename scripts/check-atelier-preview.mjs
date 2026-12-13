// Check the local preview bundle without importing executable code from it.
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { atelierGroups } from "../web/src/pages/tools/atelier/catalog.ts";

function checkBundle(root) {
    const exists = (file) => {
        const stat = statSync(join(root, file), { throwIfNoEntry: false });
        return stat?.isFile() && stat.size > 0;
    };
    for (const file of ["index.html", "mount.js", "tools.js", "frame.css", "workbench-header.js", "workbench-header.css"]) {
        if (!exists(file)) throw new Error(`工具包缺少 ${file}`);
    }
    const source = readFileSync(join(root, "tools.js"), "utf8");
    const match = source.match(/^\s*export\s+const\s+tools\s*=\s*(\{[\s\S]*\})\s*;?\s*$/);
    if (!match) throw new Error("无法解析 tools.js 中的工具清单");
    const manifest = JSON.parse(match[1]);
    const entries = atelierGroups.flatMap(group => group.tools);
    const errors = [];
    for (const { id, title } of entries) {
        const item = manifest[id];
        if (item?.id !== id || item.label !== title || !item.module || !Array.isArray(item.styles)) {
            errors.push(`「${title}」的配置缺失或无效 (${id})`);
            continue;
        }
        for (const file of [item.module, ...item.styles]) {
            if (!exists(join("runtime/assets", file))) errors.push(`「${title}」缺少 ${file}`);
        }
    }
    if (errors.length) throw new Error(errors.join("\n"));
    console.log(`已核对 ${entries.length} 个工具的配置、脚本和样式。`);
}

try {
    checkBundle(process.argv[2]);
} catch (error) {
    console.error(`本机工具包检查失败（${process.argv[2]}）\n${error.message}`);
    process.exitCode = 1;
}
