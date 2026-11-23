import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { LayoutGrid, Workflow } from "lucide-react";

import { WorkspaceErrorState, WorkspaceLoadingState } from "@/components/layout/workspace-state";
import { getActiveUserScope } from "@/lib/user-scope";
import { cn } from "@/lib/utils";
import { listCanvasWorkflows } from "@/services/api/canvas-workflows";
import { useUserStore } from "@/stores/use-user-store";
import { AssetsSearchInput } from "./assets-controls";

export function AssetsTemplates({ compact = false }: { compact?: boolean }) {
    const [keyword, setKeyword] = useState("");
    const hydrated = useUserStore((state) => state.hydrated);
    const query = useQuery({
        queryKey: ["canvas-workflows", getActiveUserScope()],
        queryFn: ({ signal }) => listCanvasWorkflows({ signal }),
        enabled: hydrated,
    });
    const workflows = query.data?.workflows ?? [];
    const search = keyword.trim().toLowerCase();
    const results = workflows.filter((workflow) => !search || [workflow.name, workflow.description].some((value) => value.toLowerCase().includes(search)));

    return (
        <>
            <div className={compact ? "workspace-assets-toolbar" : "assets-templates-toolbar"}>
                <AssetsSearchInput label="搜索模板" value={keyword} onChange={setKeyword} />
            </div>
            <div className={cn("assets-templates-results", compact && "workspace-assets-scroll")}>
                {query.isError && !query.data ? (
                    <WorkspaceErrorState compact title="模板读取失败" description="请稍后重试。" actionLabel="重试" onRetry={() => void query.refetch()} />
                ) : query.isPending ? (
                    <WorkspaceLoadingState label="正在读取模板" rows={1} />
                ) : results.length ? (
                    <ul className="assets-templates-list" aria-label="已保存的画布模板">
                        {results.map((workflow) => (
                            <li key={workflow.id} className="assets-template-item">
                                <Workflow aria-hidden />
                                <div>
                                    <h2>{workflow.name}</h2>
                                    {workflow.description ? <p>{workflow.description}</p> : null}
                                </div>
                            </li>
                        ))}
                    </ul>
                ) : (
                    <div className="assets-templates-empty" role="status">
                        <LayoutGrid aria-hidden />
                        <p>{workflows.length ? "没有匹配的模板" : "还没有模板"}</p>
                        <p>{workflows.length ? "换一个关键词再试。" : "在画布选中节点后，点「保存为工作流」即可保存模板。"}</p>
                    </div>
                )}
            </div>
        </>
    );
}
