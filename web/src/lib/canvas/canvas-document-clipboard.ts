import copyToClipboard from "copy-to-clipboard";

// Word cannot resolve our theme variables. Apply portable formatting to a
// detached copy only, never to the element being viewed/edited on the canvas.
function officeHtml(html: string) {
    const root = document.createElement("div");
    root.innerHTML = html;
    for (const wrapper of root.querySelectorAll("[data-document-table]")) wrapper.replaceWith(...wrapper.childNodes);
    for (const table of root.querySelectorAll("table")) {
        table.style.cssText = "border-collapse:collapse;width:100%;margin:8pt 0";
        for (const cell of table.querySelectorAll<HTMLElement>("th,td")) {
            cell.style.cssText = "border:1px solid #b8bec8;padding:5pt 7pt;vertical-align:top";
            if (!cell.hasAttribute("align")) cell.style.textAlign = "left";
            if (cell.tagName === "TH") cell.style.backgroundColor = "#eef1f5";
        }
    }
    return root.innerHTML;
}

/** Pass only rendered, sanitized HTML or markup built from escaped cells. */
export async function copyFormattedDocument(text: string, html: string): Promise<"formatted" | "plain"> {
    let format: "formatted" | "plain" = "plain";
    if (html && navigator.clipboard?.write && typeof ClipboardItem !== "undefined") {
        try {
            await navigator.clipboard.write([new ClipboardItem({
                "text/plain": new Blob([text], { type: "text/plain" }),
                "text/html": new Blob([officeHtml(html)], { type: "text/html" }),
            })]);
            format = "formatted";
        } catch {
            // Some embedded browsers support only plain clipboard writes.
        }
    }
    if (format === "plain" && !await copyToClipboard(text)) throw new Error("复制失败，请检查浏览器剪贴板权限");
    // Programmatic clipboard writes don't emit copy. Let the canvas discard
    // its previous internal node clipboard priority on the next paste.
    window.dispatchEvent(new Event("copy"));
    return format;
}
