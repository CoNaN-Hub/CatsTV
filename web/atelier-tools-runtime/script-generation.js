const gatewayPath = "/beeftv-tool-text/";

export async function loadScriptModels(request) {
    const models = await request("models", { mode: "text" });
    return [...models].sort((a, b) => Number(Boolean(b.preferred)) - Number(Boolean(a.preferred))).map((model) => ({
        id: model.id,
        label: model.label,
        name: model.label,
        modelName: model.label,
        provider: model.label,
        enabled: true,
        beeftv: true,
        type: "Chat",
        // Preserve the qualified id across the writer's OpenAI-compatible fetch
        // without presenting internal channel ids as model display names.
        url: `${location.origin}${gatewayPath}${encodeURIComponent(model.id)}/v1`,
        key: "workspace-model",
    }));
}

export function installScriptGeneration(request) {
    const networkFetch = globalThis.fetch.bind(globalThis);
    globalThis.fetch = async (input, init) => {
        const url = new URL(input instanceof Request ? input.url : input, location.href);
        if (url.origin !== location.origin || !url.pathname.startsWith(gatewayPath)) return networkFetch(input, init);
        const signal = init?.signal;
        signal?.throwIfAborted();
        try {
            const body = JSON.parse(init?.body || "{}");
            const model = decodeURIComponent(url.pathname.slice(gatewayPath.length).split("/")[0]);
            if (!model) return new Response("请选择剧本模型。", { status: 400 });
            const history = (Array.isArray(body.messages) ? body.messages : []).filter((message) =>
                ["system", "user", "assistant"].includes(message?.role) && typeof message.content === "string");
            const current = history.pop();
            if (current?.role !== "user" || !current.content.trim()) return new Response("缺少剧本指令。", { status: 400 });
            const task = await request("generate-submit", {
                mode: "text", model, prompt: current.content, textHistory: history,
                clientOperationId: crypto.randomUUID(),
            });
            const cancel = () => { void request("generate-cancel", { taskId: task.id }).catch(() => {}); };
            signal?.addEventListener("abort", cancel, { once: true });
            if (signal?.aborted) cancel();
            try {
                signal?.throwIfAborted();
                const result = await request("generate-result", { taskId: task.id });
                signal?.throwIfAborted();
                if (typeof result.text !== "string" || !result.text.trim()) return new Response("文本模型没有返回剧本内容。", { status: 502 });
                if (!body.stream) return Response.json({ choices: [{ message: { content: result.text }, finish_reason: "stop" }] });
                const data = (delta, finish_reason = null) => `data: ${JSON.stringify({ choices: [{ delta, finish_reason }] })}\n\n`;
                return new Response(data({ content: result.text }) + data({}, "stop") + "data: [DONE]\n\n", {
                    headers: { "Content-Type": "text/event-stream; charset=utf-8" },
                });
            } finally { signal?.removeEventListener("abort", cancel); }
        } catch (error) {
            if (signal?.aborted) throw signal.reason;
            return new Response(error instanceof Error ? error.message : "剧本生成失败。", { status: 502 });
        }
    };
}

export function scriptFiles(outputs) {
    return outputs.flatMap(({ title, text, prompt }) => {
        const content = text || prompt;
        const name = String(title || "剧本").replace(/[\\/:*?"<>|]/g, "_").slice(0, 120);
        return typeof content === "string" && content.trim()
            ? [new File([content], `${name}.md`, { type: "text/markdown" })] : [];
    });
}
