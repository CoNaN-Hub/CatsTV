// Display values only. Storage keys, file formats and external integrations have stable IDs.
export const PRODUCT_NAME = "Cat‘s TV";
export const PRODUCT_SLUG = "cats-tv";

// Older catalog responses can refer to the previous host. Keep URLs, package IDs and paths intact.
export function formatCatalogCopy(text: string, field: "description" | "author" = "description"): string {
    if (field === "author") return /^beeftv(?: contributors)?$/i.test(text.trim()) ? "上游项目团队" : text;
    return text.replace(/(?<![\w./@-])(?:BeefTV|BEEFTV)(?![\w./:-])/g, PRODUCT_NAME);
}
