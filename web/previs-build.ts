import { execFileSync } from "node:child_process";
import { cpSync, existsSync, readdirSync, unlinkSync } from "node:fs";
import { resolve } from "node:path";
import type { Plugin } from "vite";

// A static same-origin frame keeps Vue, WebGL and Three out of the canvas bundle.
// Use a separate lockfile because the editor and host target different Vite versions.
export function previsStudio(webDir: string): Plugin {
    const cwd = resolve(webDir, "previs/TrumanMap");
    return {
        name: "catstv-previs-studio",
        config() {
            const bun = Boolean(process.versions.bun);
            const options = { cwd, stdio: "inherit" } as const;
            if (!existsSync(resolve(cwd, "node_modules/vite/bin/vite.js"))) {
                if (bun) execFileSync(process.execPath, ["install", "--ignore-scripts"], options);
                else execFileSync(process.platform === "win32" ? "npm.cmd" : "npm", ["ci", "--no-audit", "--no-fund", "--ignore-scripts"], { ...options, shell: process.platform === "win32" });
            }
            // Only publish this adapter, its chunks and the third-party notices.
            execFileSync(process.execPath, [...(bun ? ["--bun"] : []), "node_modules/vite/bin/vite.js", "build", "--mode", "catstv"], options);
            const dest = resolve(webDir, "public/previs-studio");
            for (const file of ["assets", "studio.html", "notices.txt"]) {
                cpSync(resolve(cwd, "dist/embedded", file), resolve(dest, file), { recursive: true });
            }
            // Remove stale hashed chunks only after the new entry is ready.
            // Otherwise each editor update adds a second copy of Three to the app.
            const emitted = new Set(readdirSync(resolve(cwd, "dist/embedded/assets")));
            for (const file of readdirSync(resolve(dest, "assets"))) {
                if (!emitted.has(file) && /-[\w-]{8}\.(js|css)$/.test(file)) unlinkSync(resolve(dest, "assets", file));
            }
            cpSync(resolve(cwd, "LICENSE"), resolve(dest, "LICENSE.txt"));
        },
    };
}
