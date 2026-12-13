import type { BackendPlugin } from "@/services/api/plugins";

// 内置合作渠道可以在启动后动态补装。以服务端标记的来源区分，不维护渠道名清单。
export function installedPlugins(plugins: BackendPlugin[], query: string, showProtocols: boolean) {
    const search = query.trim().toLocaleLowerCase();
    return plugins.filter(({ manifest, management, source }) => {
        if (["bundled", "official", "system"].includes(source) || management.builtInInterface) return false;
        if (!showProtocols && management.kind !== "application") return false;
        if (!search) return true;
        const { id, name, author, description, contributes } = manifest;
        return [
            id, name, author, description,
            management.kind === "protocol" ? "接口插件 模型渠道" : "应用插件",
            contributes.canvasNodes?.length ? "画布节点" : "",
            contributes.workflows?.length ? "工作流" : "",
        ].join(" ").toLocaleLowerCase().includes(search);
    });
}
