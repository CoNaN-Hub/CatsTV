import { expect, test } from "bun:test";
import { isCatsTVEndpoint } from "../src/lib/catstv-video-contracts";
import { catsTVConnectionLabel } from "../src/services/api/catstv-connection";
import { channelRequest } from "../src/services/api/custom-channel-relay";

test("both brands retain strict managed endpoint recognition and relay credentials", () => {
    const baseUrl = "https://beeftv.app";
    expect(isCatsTVEndpoint(baseUrl + "/v1")).toBe(true);
    const request = channelRequest({baseUrl, apiKey: "", apiFormat: "openai", credentialRef: "catstv"}, baseUrl + "/v1/models");
    expect(request.url).toContain("/ai/custom");
    expect(JSON.stringify(request)).not.toContain("Bearer ");
    for (const invalidUrl of ["https://legacy-enterprise.example.com", "http://beeftv.app", "https://beeftv.app:444", "https://beeftv.app.evil.test", "https://user@beeftv.app", "https://evil.test/beeftv.app"]) {
        expect(isCatsTVEndpoint(invalidUrl)).toBe(false);
    }
});

test("connected identity prefers email over display name and username", () => {
    expect(catsTVConnectionLabel({state: "connected", account: {id: "1", email: "creator@example.com", display_name: "Creator", username: "legacy"}})).toBe("已连接 creator@example.com");
});
