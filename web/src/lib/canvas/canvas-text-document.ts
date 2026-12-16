import DOMPurify from "dompurify";
import { Marked } from "marked";
import { canvasRichTextHTML, escapeHtml, isSafeCanvasRichTextLink } from "./canvas-rich-text";
import { copyFormattedDocument } from "./canvas-document-clipboard";

type TextDocument = { content?: string; richText?: Record<string, unknown> };

const parser = new Marked({
    gfm: true,
    breaks: true,
    renderer: {
        html: ({ text }) => /^<br\s*\/?>$/i.test(text) ? "<br>" : escapeHtml(text),
        image: ({ text }) => escapeHtml(text),
        checkbox: ({ checked }) => checked ? "☑ " : "☐ ",
        link({ href, tokens }) {
            const label = this.parser.parseInline(tokens);
            if (!isSafeCanvasRichTextLink(href)) return label;
            return '<a target="_blank" rel="noopener noreferrer" href="' + escapeHtml(href) + '">' + label + "</a>";
        },
    },
});

// Avoid parsing short labels, normal prose, prompts, and unstructured notes.
// They keep their exact whitespace in both the editor and the node.
const markdownSyntax = /(?:^ {0,3}(?:#{1,6}\s|[-+*]\s|\d+[.)]\s|>|[-*_]{3,}\s*$|={3,}\s*$|~~~|\|?[ \t]*:?-+:?[ \t]*\|)|\*\*|__|~~|\x60|\]\(|(?:^|[^\p{L}\d])[_*][^*_\n]+?[_*])/mu;
const cache = new WeakMap<TextDocument, string>();

/** Used by the detached sizing probe, the live card, the editor and copy. */
export function canvasDocumentHTML(doc?: TextDocument) {
    if (!doc) return "";
    const cached = cache.get(doc);
    if (cached !== undefined) return cached;
    let html = canvasRichTextHTML(doc.richText);
    if (!html && doc.content && markdownSyntax.test(doc.content) && DOMPurify.isSupported) {
        try {
            const fragment = DOMPurify.sanitize(parser.parse(doc.content, { async: false }), {
                ALLOWED_TAGS: ["p", "br", "hr", "strong", "em", "del", "ul", "ol", "li", "blockquote", "code", "pre", "a",
                    "h1", "h2", "h3", "h4", "h5", "h6", "table", "thead", "tbody", "tr", "th", "td"],
                ALLOWED_ATTR: ["href", "target", "rel", "start", "align"],
                RETURN_DOM_FRAGMENT: true,
            });
            for (const table of fragment.querySelectorAll("table")) {
                const scroll = document.createElement("div");
                scroll.dataset.documentTable = "";
                scroll.dataset.canvasWheelScroll = "";
                table.replaceWith(scroll);
                scroll.append(table);
            }
            const root = document.createElement("div");
            root.append(fragment);
            html = root.innerHTML;
        } catch {
            // Fall back to the source string if an unusually deep document cannot be parsed.
        }
    }
    cache.set(doc, html);
    return html;
}

/** The text flavour preserves line breaks and pastes table cells into a spreadsheet. */
function readableText(html: string) {
    const root = document.createElement("div");
    root.innerHTML = html;
    for (const br of root.querySelectorAll("br")) br.replaceWith("\n");
    for (const list of root.querySelectorAll("ol, ul")) {
        let n = Number(list.getAttribute("start") ?? 1);
        for (const item of list.querySelectorAll(":scope > li")) {
            const target = item.firstElementChild?.tagName === "P" ? item.firstElementChild : item;
            target.prepend(list.tagName === "OL" ? String(n++) + ". " : "• ");
            item.append("\n");
        }
    }
    for (const table of root.querySelectorAll("table")) {
        table.replaceWith(Array.from(table.rows, row => Array.from(row.cells, cell => cell.textContent).join("\t")).join("\n") + "\n");
    }
    for (const block of root.querySelectorAll("p, h1, h2, h3, h4, h5, h6, pre, blockquote")) block.append("\n");
    return root.textContent.replace(/\n{3,}/g, "\n\n").trim();
}

export function copyCanvasDocument(doc: TextDocument) {
    const html = canvasDocumentHTML(doc);
    return copyFormattedDocument(html ? readableText(html) : doc.content ?? "", html);
}
