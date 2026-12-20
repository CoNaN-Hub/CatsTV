export function atelierEndpoint(action: "jianying-draft") {
    const runtime = import.meta.env.VITE_ATELIER_RUNTIME_URL;
    const url = new URL("/atelier-tools/" + action, runtime || window.location.origin);
    if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) || !/^https?:$/.test(url.protocol) || url.username || url.password) throw Error("本机未连接剪映草稿导出工具。");
    return url;
}
