import type { NativeTurnStage } from "../chat/chat-native-drafts";

// Old turns can contain the host's original hand-off instructions. Supersede
// only submission copy, leaving the original transcript and fenced prompts intact.
const handoff = /(?:尚未|还未|还没(?:有)?|并未|没有|未实际|未直接)(?:向.{0,12})?(?:提交|发起|开始生成|执行生成)|(?:目前|当前|仍|节点状态为)?待生成|等待(?:你|用户)?确认生成|(?:生成卡|生成面板|生成按钮).{0,32}(?:确认|提交|点击|生成)|(?:点击|点一下|按下|点选|手动确认|确认后).{0,14}(?:生成|出图|提交)|确认一次即可|未提交生成|(?:仍需|需要|请你|请先|请在).{0,10}确认(?:生成|提交)/u;

export function currentMediaCopy(text: string, stage?: NativeTurnStage) {
    if (!stage || stage.state === "waiting" || !text) return text;
    return text.split(/(\x60{3}[\s\S]*?(?:\x60{3}|$)|~{3}[\s\S]*?(?:~{3}|$))/gu).map((block, i) => {
        if (i % 2) return block;
        return block.split("\n").map(line => line.split(/(?<=[。！？!])/u).map(sentence => {
            if (!handoff.test(sentence)) return sentence;
            const parts = sentence.split(/[，；]/u);
            const first = parts.findIndex(part => handoff.test(part));
            if (first <= 0) return "";
            return parts.slice(0, first).join("，") + "。";
        }).join("")).join("\n");
    }).join("").replace(/<user_action>\s*<\/user_action>/giu, "").trim();
}
