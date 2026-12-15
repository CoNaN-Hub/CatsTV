export const mediaSlots = ["image", "video", "music", "soundEffect", "speech"] as const;
export type MediaSlot = typeof mediaSlots[number];
export const mediaLabels = { image: "图片", video: "视频", music: "背景音乐", soundEffect: "音效", speech: "配音" };
export function mediaKind(slot: MediaSlot) {
    return slot === "image" || slot === "video" ? slot : "audio";
}

// Old conversations used one audio choice. Move it only to its most likely use.
export function legacyAudioSlot(model: string) {
    if (model.startsWith("local-google-flow::")) return "music";
    const name = model.split("::").at(-1) || model;
    if (/music|lyria|配乐|音乐/i.test(name)) return "music";
    if (/sound[-_ ]?effect|sfx|音效/i.test(name)) return "soundEffect";
    return "speech";
}

export function supportsAudioSlot(slot: MediaSlot, provider: string, model: string, tools?: string[]) {
    if (provider === "google-flow") return slot === "music";
    return tools?.length ? tools.includes(slot) : legacyAudioSlot(model) === slot;
}

// Read the agent's per-deliverable label, never match words inside spoken lines.
export function audioSlotForTitle(title: string) {
    const label = title.trim().replace(/^[【［\[]/, "");
    if (/^(背景音乐|配乐|音乐|BGM)/i.test(label)) return "music";
    if (/^(音效|环境音|拟音|SFX)/i.test(label)) return "soundEffect";
    if (/^(配音|旁白|台词|对白|人声)/.test(label)) return "speech";
}
