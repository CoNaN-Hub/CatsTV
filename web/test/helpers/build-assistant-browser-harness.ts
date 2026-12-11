export function buildAssistantBrowserHarness(entrypoint: string) {
    return Bun.build({
        entrypoints: [entrypoint],
        target: "browser",
        define: {
            "import.meta.env.DEV": "false",
            "import.meta.env.PROD": "true",
            "import.meta.env.MODE": '"production"',
            "import.meta.env.VITE_CANVAS_LOCAL_MODE": '"true"',
            "import.meta.env.VITE_CANVAS_BACKEND_URL": '"/api"',
            "process.env.NODE_ENV": '"production"',
        },
        plugins: [{
            name: "assistant-test-source",
            setup(builder) {
                // Vite expands the model logo's import.meta.glob. These tests exercise assistant behavior.
                builder.onResolve({ filter: /^@\/components\/model-logo$/ }, () => ({ path: "model-logo", namespace: "test-icons" }));
                builder.onLoad({ filter: /.*/, namespace: "test-icons" }, () => ({ contents: "export function ModelLogo() { return null; }", loader: "js" }));
                builder.onResolve({ filter: /^@\// }, args => ({ path: Bun.resolveSync("../../src/" + args.path.slice(2), import.meta.dir) }));
            },
        }],
    });
}
