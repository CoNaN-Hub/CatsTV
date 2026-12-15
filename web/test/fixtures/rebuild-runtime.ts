export function useRebuildModel() {
    return {
        preferred: "mock", models: ["mock"], options: [{ value: "mock", label: "测试模型" }],
        generate: (model: string, prompt: string, image?: string) =>
            fetch("/mock-rebuild", { method: "POST", body: JSON.stringify({ model, prompt, image }) }).then(r => r.text()),
    };
}
