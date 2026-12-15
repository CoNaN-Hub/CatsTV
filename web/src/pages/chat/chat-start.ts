import { createClientId } from "@/lib/client-id";
import type { AssistantInputDraft } from "@/services/assistant-attachments";

// Only the navigation immediately following Send can submit a saved draft.
// Reload, Back and a copied chat link must never replay a message.
let pending: { id: string; canvasId: string; draft: AssistantInputDraft } | undefined;

export function prepareChatStart(canvasId: string, draft: AssistantInputDraft) {
    const id = createClientId();
    pending = { id, canvasId, draft };
    return id;
}

export function takeChatStart(id: unknown, canvasId: string, draft: AssistantInputDraft) {
    if (!pending || pending.id !== id || pending.canvasId !== canvasId) return false;
    const expected = pending.draft;
    pending = undefined;
    return draft.text === expected.text && JSON.stringify(draft.attachments) === JSON.stringify(expected.attachments)
        && JSON.stringify(draft.skills) === JSON.stringify(expected.skills);
}
