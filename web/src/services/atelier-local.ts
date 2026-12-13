export function atelierEndpoint(action: "image-edit" | "jianying-draft") {
    const runtime = import.meta.env.VITE_ATELIER_RUNTIME_URL;
    const url = new URL("/atelier-tools/" + action, runtime || window.location.origin);
    if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) || !/^https?:$/.test(url.protocol) || url.username || url.password) throw Error("请配置本机 Atelier 工具运行环境");
    return url;
}
