import "@fontsource-variable/inter";
import "@fontsource-variable/jetbrains-mono";
import { startCheckedWorkspace } from "@/services/diagnostics/startup-preflight";

// Copy preferences once per origin, preserving both rollback data and newer choices.
try {
    const marker = "catstv:migrated-preferences:v1";
    if (!localStorage.getItem(marker)) {
        for (const key of Object.keys(localStorage)) {
            if (!/^beeftv[-.:]/i.test(key) || /token|secret|credential|api[-_]?key/i.test(key)) continue;
            const next = key.replace(/^beeftv/i, "catstv");
            const value = localStorage.getItem(key);
            if (value !== null && localStorage.getItem(next) === null) localStorage.setItem(next, value);
        }
        localStorage.setItem(marker, "1");
    }
} catch {
    // Restricted storage must not block startup.
}

void startCheckedWorkspace(() => import("./bootstrap-workspace").then((module) => module.startApplication()));
