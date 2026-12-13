import { expect, test } from "bun:test";
import { createServicePresetChannel } from "../src/lib/model-service-presets";
import type { ModelProtocolDefinition } from "../src/lib/model-protocols";
import { assistantPrompt, parseAssistantReply, proposeConnection } from "../src/lib/service-assistant";

const compatible = createServicePresetChannel("compatible", "custom");
const protocols: ModelProtocolDefinition[] = [
    ["chat-completion", "text", "/chat/completions"],
    ["openai-response", "text", "/responses"],
    ["azure-openai", "text", "/openai/deployments/{model}/chat/completions"],
    ["gemini-openai-compat", "text", "/openai/chat/completions"],
    ["gemini-generate-content", "text", "/v1beta/models/{model}:generateContent"],
    ["gemini-image", "image", "/v1beta/models/{model}:generateContent"],
    ["gemini-veo", "video", "/v1beta/models/{model}:predictLongRunning"],
    ["volcengine-ark-video", "video", "/api/v3/contents/generations/tasks"],
    ["volcengine-ark-agent-plan-video", "video", "/api/plan/v3/contents/generations/tasks"],
    ["ollama-chat", "text", "/api/chat"],
].map(([value, capability, path]) => ({
    value, label: value, capability: capability as ModelProtocolDefinition["capability"],
    create: "POST " + path, media: "", contentType: "application/json", authType: value === "ollama-chat" ? "none" : "bearer",
}));

test("the local helper resolves installed endpoints without confusing common suffixes", () => {
    for (const [url, baseUrl, protocol] of [
        ["https://api.openai.com/v1/chat/completions", "https://api.openai.com/v1", "chat-completion"],
        ["https://generativelanguage.googleapis.com/v1beta/openai/chat/completions", "https://generativelanguage.googleapis.com/v1beta", "gemini-openai-compat"],
        ["https://ark.cn-beijing.volces.com/api/plan/v3/contents/generations/tasks", "https://ark.cn-beijing.volces.com/api/plan/v3", "volcengine-ark-agent-plan-video"],
        ["http://localhost:11434/api/chat", "http://localhost:11434#", "ollama-chat"],
    ]) {
        const proposal = proposeConnection({ document: url, model: "example" }, compatible, protocols);
        expect(proposal.baseUrl).toBe(baseUrl);
        expect(proposal.profile?.protocol).toBe(protocol);
        if (protocol === "ollama-chat") expect(proposal.profile?.authType).toBe("none");
    }
});

test("native Gemini extracts inline IDs, drops query credentials and leaves ambiguous model types for review", () => {
    const input = { document: "https://generativelanguage.googleapis.com/v1beta/models/example:predictLongRunning?key=private", model: "" };
    const proposal = proposeConnection(input, compatible, protocols);
    expect(proposal).toMatchObject({ baseUrl: "https://generativelanguage.googleapis.com", apiFormat: "gemini",
        profile: { model: "example", capability: "video", protocol: "gemini-veo" } });
    expect(JSON.stringify(proposal)).not.toContain("private");
    const mixed = { document: input.document.replace("predictLongRunning", "generateContent"), model: "" };
    expect(() => proposeConnection(mixed, compatible, protocols)).toThrow("模型类型");
    expect(proposeConnection({ ...mixed, capability: "image" }, compatible, protocols).profile?.protocol).toBe("gemini-image");
});

test("an explicit preset works offline and unsupported or conflicting input cannot silently change protocols", () => {
    const openai = createServicePresetChannel("openai", "openai-example");
    expect(proposeConnection({ document: "", model: "example", capability: "text" }, openai, protocols).profile?.protocol).toBe("openai-response");
    for (const document of ["https://example.org/docs", "https://one.example.org https://two.example.org",
        "https://example.org/v1/audio/transcriptions", "https://name:pass@example.org"]) {
        expect(() => proposeConnection({ document, model: "example", capability: "text" }, compatible, protocols)).toThrow();
    }
    expect(() => proposeConnection({ document: "https://example.org/v1/responses", model: "example", capability: "image" }, compatible, protocols)).toThrow("不一致");
});

test("model-assisted setup checks secrets before creating a prompt and rejects invented endpoints", () => {
    for (const document of ["curl -H'X-Custom: test'", "curl --user=test:password", "Authorization: Bearer demo",
        "https://host.example/v1?key=secret", "API_KEY=demo", "curl --header=key:value"]) {
        expect(() => assistantPrompt({ document, model: "" }, protocols)).toThrow();
    }
    expect(() => assistantPrompt({ document: "", model: "https://example.org/?key=secret" }, protocols)).toThrow();
    const source = { document: "Use https://example.org/v1 with foo", model: "" };
    expect(() => parseAssistantReply('{"url":"https://other.example/v1"}', source)).toThrow("文档中没有");
    const hints = parseAssistantReply('{"url":"https://example.org/v1","model":"foo","capability":"text","apiKey":"ignore"}', source);
    expect(proposeConnection(source, compatible, protocols, hints)).toMatchObject({ baseUrl: "https://example.org/v1", profile: { model: "foo", capability: "text" } });
    expect(hints).not.toHaveProperty("apiKey");
});
