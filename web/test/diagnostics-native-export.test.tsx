import { afterEach, expect, test } from "bun:test";
import { downloadDiagnosticBundle } from "@/services/diagnostics/diagnostics-api";

const originalWindow = globalThis.window;
afterEach(() => { globalThis.window = originalWindow; });

test("native diagnostic ZIP bytes reach the chosen-file binding and cancellation is preserved", async () => {
    const calls: Array<[string, string]> = [];
    Object.assign(globalThis, { window: { location: { protocol: "wails:" }, go: { main: { DesktopApp: { SaveOwnedArtifact: async (name: string, bytes: string) => { calls.push([name, bytes]); return false; } } } } } });
    const data = new Uint8Array([80, 75, 3, 4, 0, 255]);
    const result = await downloadDiagnosticBundle({ blob: new Blob([data], { type: "application/zip" }), fileName: "catstv-diagnostics.zip", bundleId: "DIAG_TEST" });
    expect(result).toBe("cancelled");
    expect(calls.length).toBe(1);
    expect(calls[0][0]).toBe("catstv-diagnostics.zip");
    expect(new Uint8Array(Buffer.from(calls[0][1], "base64"))).toEqual(data);
});

test("SaveDiagnosticBundle forwards savedPath to callback and suppresses callback when cancelled", async () => {
    let nextReturn = "C:\\Users\\creator\\Downloads\\catstv-diagnostics.zip";
    Object.assign(globalThis, {
        window: {
            location: { protocol: "wails:" },
            go: {
                main: {
                    DesktopApp: {
                        SaveDiagnosticBundle: async () => nextReturn,
                    },
                },
            },
        },
    });
    const receivedPaths: string[] = [];
    const blob = new Blob([new Uint8Array([80, 75, 3, 4])], { type: "application/zip" });
    const saved = await downloadDiagnosticBundle(
        { blob, fileName: "catstv-diagnostics.zip", bundleId: "DIAG_SAVED" },
        (path) => receivedPaths.push(path),
    );
    expect(saved).toBe("saved");
    expect(receivedPaths).toEqual(["C:\\Users\\creator\\Downloads\\catstv-diagnostics.zip"]);

    nextReturn = "";
    const cancelled = await downloadDiagnosticBundle(
        { blob, fileName: "catstv-diagnostics.zip", bundleId: "DIAG_CANCELLED" },
        (path) => receivedPaths.push(path),
    );
    expect(cancelled).toBe("cancelled");
    expect(receivedPaths).toEqual(["C:\\Users\\creator\\Downloads\\catstv-diagnostics.zip"]);
});
