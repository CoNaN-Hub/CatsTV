import { canvasResourceMentionToken, type CanvasResourceReference } from "@/lib/canvas/canvas-resource-references";
import type { AssistantClarification, AssistantTurn } from "@/services/api/agent-assistant";

const ANSWER_PREFIX = "【澄清答复】";
const CLARIFICATION_BLOCK = /<clarify_questions\s*>[\s\S]*?(?:<\/clarify_questions\s*>|$)/gi;

export type ClarificationAnswer = {
    question: string;
    answer?: string;
    skipped?: true;
    nodeIds?: string[];
};
type ClarificationResponse = { sourceTurnId: string; answers: ClarificationAnswer[] };

function record(value: unknown): Record<string, unknown> | undefined {
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function cleanText(value: unknown) {
    return typeof value === "string" ? value.trim() : "";
}

function clarificationQuestions(value: unknown): AssistantClarification["questions"] {
    const questions = record(value)?.questions;
    if (!Array.isArray(questions)) return [];
    return questions.flatMap(item => {
        const entry = record(item);
        const question = cleanText(entry?.question);
        if (!entry || !question) return [];
        const options = (Array.isArray(entry.options) ? entry.options : []).flatMap(option => {
            const item = record(option);
            const label = cleanText(item?.label);
            return label ? [{ label, desc: cleanText(item?.desc) }] : [];
        }).slice(0, 3);
        const allowCustom = entry.allowCustom === true;
        return options.length || allowCustom ? [{ question, options, allowCustom }] : [];
    }).slice(0, 3);
}

export function assistantClarification(turn: Pick<AssistantTurn, "clarification">) {
    return clarificationQuestions(turn.clarification);
}

export function stripClarificationMarker(reply: string) {
    const visible = reply.replace(CLARIFICATION_BLOCK, "").trimEnd();
    const partial = visible.lastIndexOf("<");
    return partial >= 0 && "<clarify_questions>".startsWith(visible.slice(partial).toLowerCase())
        ? visible.slice(0, partial).trimEnd() : visible;
}

export function clarificationNodeIds(text: string, references: CanvasResourceReference[]) {
    return [...new Set(references.filter(ref => ref.nodeId && text.includes(canvasResourceMentionToken(ref))).map(ref => ref.nodeId))];
}

export function encodeClarificationResponse(response: ClarificationResponse) {
    return ANSWER_PREFIX + JSON.stringify(response);
}

export function decodeClarificationResponse(text: string): ClarificationResponse | undefined {
    if (!text.startsWith(ANSWER_PREFIX)) return;
    try {
        const payload = record(JSON.parse(text.slice(ANSWER_PREFIX.length)));
        const sourceTurnId = cleanText(payload?.sourceTurnId);
        if (!sourceTurnId || !Array.isArray(payload?.answers)) return;
        const answers = payload.answers.flatMap<ClarificationAnswer>(value => {
            const item = record(value);
            const question = cleanText(item?.question);
            if (!question) return [];
            return item?.skipped === true
                ? [{ question, skipped: true as const }]
                : [{ question, answer: cleanText(item?.answer) }];
        });
        return { sourceTurnId, answers };
    } catch {
        return;
    }
}

export function clarificationEcho(text: string, nodeTitle: (id: string) => string | undefined) {
    if (!text.startsWith(ANSWER_PREFIX)) return undefined;
    const response = decodeClarificationResponse(text);
    return response?.answers.map(item => ({
        question: item.question,
        answer: item.skipped ? "已跳过" : item.answer?.replace(/@\[(node|asset|skill):([^\]\n]+)\]/g, (_, kind: string, id: string) =>
            kind === "node" ? `@${nodeTitle(id) || "画布节点"}` : kind === "asset" ? "@参考素材" : "@技能") || "已附参考素材",
    })) ?? [];
}
